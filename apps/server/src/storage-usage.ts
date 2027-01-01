// Storage use for the Projects & storage card (GET /api/storage): how much disk the dashboard's data folder, each attached project and its repos
// take. Read only and never blocking: a request gets the cached measurement (marked fresh, stale or measuring) and, when it is missing or old,
// starts one walk in the background. A walk uses lstat only (a symlink is counted as the link, never followed), stops at an entry cap and a time
// cap (the result then says `truncated`, so a size reads "at least"), and the reply holds no absolute path: parts are named by key, a repo by its
// name, another dashboard by its listed name. The cache lives on the dashboard's context (ctx.storage).
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { REPO_NAME_RE, listProjectIds, plansOfProject, readProject } from '@agent-planner/core/storage/projects.ts';
import type { ProjectRepo, ProjectStatus } from '@agent-planner/core/types/projects.ts';
import type { DashboardContext } from './context.ts';

/** How long a measurement is fresh, and the least gap between two starts (a Refresh click never restarts a walk that just began). */
export const STORAGE_TTL_MS = 5 * 60_000;
export const STORAGE_MIN_GAP_MS = 5_000;

/** Caps of one walk: entries seen and milliseconds; past either the walk stops and its size is a floor. */
export interface WalkCaps {
	maxEntries: number;
	maxMs: number;
}
export const DATA_CAPS: WalkCaps = { maxEntries: 200_000, maxMs: 10_000 };
export const REPO_CAPS: WalkCaps = { maxEntries: 300_000, maxMs: 20_000 };
export const OTHER_DASHBOARD_CAPS: WalkCaps = { maxEntries: 20_000, maxMs: 2_000 };

/** The kinds of data a data folder holds, in the order the card lists a tie. */
export const PART_KEYS = ['attachments', 'docs', 'archive', 'library', 'logs', 'board', 'brainstorm', 'plans', 'global', 'runtime', 'deleted', 'other'] as const;
export type PartKey = (typeof PART_KEYS)[number];

export interface UsagePart {
	key: PartKey;
	bytes: number;
	files: number;
}

/** What one walk found: total bytes of regular files and links, the number of files, whether a cap stopped it, and the bytes by month of mtime. */
export interface WalkResult {
	bytes: number;
	files: number;
	truncated: boolean;
	/** `YYYY-MM` of a file's modification time to the bytes of the files changed that month. */
	byMonth: Map<string, number>;
}

export interface RepoUsage {
	name: string;
	home: boolean;
	state: 'ok' | 'measuring' | 'missing';
	checkoutBytes: number;
	gitBytes: number;
	truncated: boolean;
}

export interface GrowthMonth {
	month: string;
	attachments: number;
	archive: number;
}

export interface ProjectUsage {
	id: string;
	title: string;
	status: ProjectStatus;
	bytes: number;
	files: number;
	truncated: boolean;
	parts: UsagePart[];
	growth: GrowthMonth[];
	repos: RepoUsage[];
}

export interface OtherDashboardUsage {
	name: string;
	bytes: number;
	files: number;
	truncated: boolean;
}

/** GET /api/storage. `measuredAt` is null before the first walk ends; `dashboard` and `projects` are empty until then. */
export interface StorageReply {
	state: 'fresh' | 'stale' | 'measuring';
	measuredAt: string | null;
	/** The dashboard's own name (empty on a server of one data folder). */
	name: string;
	dashboard: { bytes: number; files: number; truncated: boolean; parts: UsagePart[] };
	projects: ProjectUsage[];
	others: OtherDashboardUsage[];
	/** Reserved for the data-lifecycle feature's prune link; false until that feature exists. */
	canPrune: boolean;
}

/** One finished walk of the data folder, before the repos are added. */
interface Snapshot {
	at: number;
	dashboard: StorageReply['dashboard'];
	projects: Omit<ProjectUsage, 'repos'>[];
	others: OtherDashboardUsage[];
}

/** The per-dashboard cache (ctx.storage). */
export interface StorageCache {
	snapshot: Snapshot | null;
	/** Repo sizes by absolute path of the repo (shared by the projects that list it); never leaves the server. */
	repoSizes: Map<string, { checkout: WalkResult; git: WalkResult }>;
	running: Promise<void> | null;
	startedAt: number;
}

export const createStorageCache = (): StorageCache => ({ snapshot: null, repoSizes: new Map(), running: null, startedAt: 0 });

const emptyWalk = (): WalkResult => ({ bytes: 0, files: 0, truncated: false, byMonth: new Map() });

const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7);

function addWalk(into: WalkResult, from: WalkResult): void {
	into.bytes += from.bytes;
	into.files += from.files;
	into.truncated ||= from.truncated;
	for (const [month, bytes] of from.byMonth) into.byMonth.set(month, (into.byMonth.get(month) ?? 0) + bytes);
}

/**
 * The size of `root` and everything under it, by lstat: a symlink counts as its own few bytes and is never entered. A root that is missing or
 * not a folder counts its own size (0 when missing). `skip` names absolute paths left out of the count. The walk stops at the caps.
 */
export async function walkSize(root: string, caps: WalkCaps, skip: ReadonlySet<string> = new Set(), now: () => number = Date.now): Promise<WalkResult> {
	const result = emptyWalk();
	const deadline = now() + caps.maxMs;
	let seen = 0;
	const stack = [root];
	const overCap = (): boolean => seen >= caps.maxEntries || now() > deadline;
	while (stack.length > 0) {
		if (overCap()) {
			result.truncated = true;
			break;
		}
		const dir = stack.pop() as string;
		let names: { name: string; dir: boolean }[];
		try {
			const info = await lstat(dir);
			if (!info.isDirectory()) {
				seen += 1;
				if (info.isFile() || info.isSymbolicLink()) count(result, info.size, info.mtimeMs);
				continue;
			}
			names = (await readdir(dir, { withFileTypes: true })).map((entry) => ({ name: entry.name, dir: entry.isDirectory() }));
		} catch {
			continue;
		}
		for (const entry of names) {
			if (overCap()) {
				result.truncated = true;
				break;
			}
			const full = path.join(dir, entry.name);
			if (skip.has(full)) continue;
			seen += 1;
			if (entry.dir) {
				stack.push(full);
				continue;
			}
			try {
				const info = await lstat(full);
				if (info.isDirectory()) stack.push(full);
				else count(result, info.size, info.mtimeMs);
			} catch {
				// a file that vanished mid-walk counts nothing
			}
		}
	}
	return result;
}

function count(result: WalkResult, size: number, mtimeMs: number): void {
	result.bytes += size;
	result.files += 1;
	const month = monthOf(mtimeMs);
	result.byMonth.set(month, (result.byMonth.get(month) ?? 0) + size);
}

/** Which part a top-level entry of a project's folder is. */
export function projectPartOf(name: string): PartKey {
	if (name === 'attachments') return 'attachments';
	if (name === 'docs') return 'docs';
	if (name === 'done' || name === 'archive') return 'archive';
	if (name === 'brainstorm') return 'brainstorm';
	if (name === 'library' || /^(ctx|dashboard)\.db(-wal|-shm|-journal)?$/.test(name)) return 'library';
	if (/\.(jsonl|log)$/.test(name) || name === 'verify-log.md') return 'logs';
	if (name === 'pending' || name === 'pickup' || /^(plan|state|project)\.json$/.test(name)) return 'board';
	return 'other';
}

const partTotals = (): Map<PartKey, UsagePart> => new Map(PART_KEYS.map((key) => [key, { key, bytes: 0, files: 0 }]));

function addPart(parts: Map<PartKey, UsagePart>, key: PartKey, walk: WalkResult): void {
	const part = parts.get(key) as UsagePart;
	part.bytes += walk.bytes;
	part.files += walk.files;
}

const listParts = (parts: Map<PartKey, UsagePart>): UsagePart[] => [...parts.values()].filter((part) => part.bytes > 0 || part.files > 0);

async function childNames(dir: string): Promise<string[]> {
	try {
		return await readdir(dir);
	} catch {
		return [];
	}
}

/** Growth of a project: the bytes by month of mtime of its attachments and its done and archive folders, the last 12 months with data, oldest first. */
function growthOf(attachments: WalkResult, archive: WalkResult): GrowthMonth[] {
	const months = new Set([...attachments.byMonth.keys(), ...archive.byMonth.keys()]);
	return [...months]
		.sort()
		.slice(-12)
		.map((month) => ({ month, attachments: attachments.byMonth.get(month) ?? 0, archive: archive.byMonth.get(month) ?? 0 }));
}

interface ProjectWork {
	id: string;
	title: string;
	status: ProjectStatus;
	parts: Map<PartKey, UsagePart>;
	attachments: WalkResult;
	archive: WalkResult;
	truncated: boolean;
}

/** Walks the whole data folder once, by its top-level kind, and attributes each project's folder and each plan's folder to its project. */
async function measureDataFolder(base: string, caps: WalkCaps): Promise<{ dashboard: Snapshot['dashboard']; projects: Snapshot['projects'] }> {
	const dashboardParts = partTotals();
	let truncated = false;
	const work = new Map<string, ProjectWork>();
	for (const id of listProjectIds(base)) {
		const file = readProject(base, id);
		work.set(id, { id, title: file?.title ?? id, status: file?.status ?? 'active', parts: partTotals(), attachments: emptyWalk(), archive: emptyWalk(), truncated: false });
	}
	const planOwner = new Map<string, string>();
	for (const id of work.keys()) for (const plan of plansOfProject(base, id)) planOwner.set(plan, id);

	const take = (key: PartKey, walk: WalkResult, project?: ProjectWork): void => {
		addPart(dashboardParts, key, walk);
		truncated ||= walk.truncated;
		if (project) {
			addPart(project.parts, key, walk);
			project.truncated ||= walk.truncated;
			if (key === 'attachments') addWalk(project.attachments, walk);
			if (key === 'archive') addWalk(project.archive, walk);
		}
	};

	const projectsRoot = path.join(base, 'projects');
	for (const name of await childNames(projectsRoot)) {
		const project = work.get(name);
		if (name === '_deleted') take('deleted', await walkSize(path.join(projectsRoot, name), caps));
		else if (!project) take('other', await walkSize(path.join(projectsRoot, name), caps));
		else for (const child of await childNames(path.join(projectsRoot, name))) take(projectPartOf(child), await walkSize(path.join(projectsRoot, name, child), caps), project);
	}
	const plansRoot = path.join(base, 'plans');
	for (const name of await childNames(plansRoot)) take('plans', await walkSize(path.join(plansRoot, name), caps), work.get(planOwner.get(name) ?? ''));
	take('global', await walkSize(path.join(base, 'global'), caps));
	take('runtime', await walkSize(path.join(base, '.runtime'), caps));
	for (const name of await childNames(base)) {
		if (['projects', 'plans', 'global', '.runtime'].includes(name)) continue;
		take(name === 'library' ? 'library' : 'other', await walkSize(path.join(base, name), caps));
	}
	const parts = listParts(dashboardParts);
	return {
		dashboard: { bytes: parts.reduce((sum, part) => sum + part.bytes, 0), files: parts.reduce((sum, part) => sum + part.files, 0), truncated, parts },
		projects: [...work.values()].map((project) => {
			const projectParts = listParts(project.parts);
			return {
				id: project.id,
				title: project.title,
				status: project.status,
				bytes: projectParts.reduce((sum, part) => sum + part.bytes, 0),
				files: projectParts.reduce((sum, part) => sum + part.files, 0),
				truncated: project.truncated,
				parts: projectParts,
				growth: growthOf(project.attachments, project.archive),
			};
		}),
	};
}

/** A project's repos: its list, or this dashboard's home repo alone (the dashboard's own, never the server's working folder). */
function reposOf(ctx: DashboardContext, projectId: string): ProjectRepo[] {
	const listed = readProject(ctx.dataDir, projectId)?.repos;
	if (listed) return listed;
	const name = path.basename(ctx.repoRoot).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
	return [{ name: REPO_NAME_RE.test(name) ? name : 'home', path: ctx.repoRoot, home: true }];
}

/** One repo: its checkout (the data folder, when it sits inside, is left out: it is counted above) and its .git, in one pass over the top level. */
async function measureRepo(repoPath: string, dataDir: string, caps: WalkCaps): Promise<{ checkout: WalkResult; git: WalkResult }> {
	const checkout = emptyWalk();
	const git = emptyWalk();
	const skip = new Set([path.resolve(dataDir)]);
	for (const name of await childNames(repoPath)) {
		const full = path.join(repoPath, name);
		addWalk(name === '.git' ? git : checkout, await walkSize(full, caps, skip));
	}
	return { checkout, git };
}

async function measureOthers(self: string, caps: WalkCaps): Promise<OtherDashboardUsage[]> {
	const found: OtherDashboardUsage[] = [];
	for (const entry of readDashboards().entries) {
		if (entry.name === self) continue;
		const walk = await walkSize(entry.dataDir, caps);
		found.push({ name: entry.name, bytes: walk.bytes, files: walk.files, truncated: walk.truncated });
	}
	return found.sort((a, b) => b.bytes - a.bytes);
}

/** One full measurement: the data folder and the other dashboards first (the card can draw as soon as they are in), then each repo, each shared one once. */
async function run(ctx: DashboardContext, withOthers: boolean, caps: { data: WalkCaps; repo: WalkCaps; other: WalkCaps }): Promise<void> {
	const cache = ctx.storage;
	const { dashboard, projects } = await measureDataFolder(ctx.dataDir, caps.data);
	const others = withOthers ? await measureOthers(ctx.name, caps.other) : [];
	cache.snapshot = { at: Date.now(), dashboard, projects, others };
	const seen = new Set<string>();
	for (const project of projects) {
		for (const repo of reposOf(ctx, project.id)) {
			if (seen.has(repo.path)) continue;
			seen.add(repo.path);
			cache.repoSizes.set(repo.path, await measureRepo(repo.path, ctx.dataDir, caps.repo));
		}
	}
	for (const known of [...cache.repoSizes.keys()]) if (!seen.has(known)) cache.repoSizes.delete(known);
}

/** What a test may change: the caps. */
export interface StorageOptions {
	withOthers: boolean;
	now?: number;
	caps?: { data: WalkCaps; repo: WalkCaps; other: WalkCaps };
}

/** Starts a measurement in the background unless one runs; returns the promise of the running one. */
export function startMeasuring(ctx: DashboardContext, options: StorageOptions): Promise<void> {
	const cache = ctx.storage;
	if (cache.running) return cache.running;
	cache.startedAt = options.now ?? Date.now();
	cache.running = run(ctx, options.withOthers, options.caps ?? { data: DATA_CAPS, repo: REPO_CAPS, other: OTHER_DASHBOARD_CAPS })
		.catch(() => undefined)
		.finally(() => {
			cache.running = null;
		});
	return cache.running;
}

function repoRows(ctx: DashboardContext, projectId: string, measuring: boolean): RepoUsage[] {
	return reposOf(ctx, projectId).map((repo) => {
		const size = ctx.storage.repoSizes.get(repo.path);
		const home = repo.home === true;
		if (!size) return { name: repo.name, home, state: measuring ? 'measuring' : 'missing', checkoutBytes: 0, gitBytes: 0, truncated: false };
		return { name: repo.name, home, state: 'ok', checkoutBytes: size.checkout.bytes, gitBytes: size.git.bytes, truncated: size.checkout.truncated || size.git.truncated };
	});
}

/**
 * The reply of GET /api/storage: the cached measurement at once. A missing or old one starts a background walk (`refresh` asks for one even
 * when the cache is fresh, still no sooner than STORAGE_MIN_GAP_MS after the last start); the reply says `measuring` while a walk runs over current numbers, and `stale` while it runs over numbers older than the TTL.
 */
export function storageReply(ctx: DashboardContext, { refresh, withOthers, now = Date.now(), caps }: { refresh: boolean; withOthers: boolean; now?: number; caps?: StorageOptions['caps'] }): StorageReply {
	const cache = ctx.storage;
	const age = cache.snapshot ? now - cache.snapshot.at : Infinity;
	if (!cache.running && (age > STORAGE_TTL_MS || (refresh && now - cache.startedAt >= STORAGE_MIN_GAP_MS))) void startMeasuring(ctx, { withOthers, now, caps });
	const measuring = cache.running !== null;
	const snapshot = cache.snapshot;
	// `stale`: the numbers shown are older than the TTL (a walk is already replacing them); `measuring`: a walk runs over current numbers, or none ended yet.
	const state: StorageReply['state'] = age > STORAGE_TTL_MS && snapshot ? 'stale' : measuring ? 'measuring' : 'fresh';
	if (!snapshot) return { state: 'measuring', measuredAt: null, name: ctx.name, dashboard: { bytes: 0, files: 0, truncated: false, parts: [] }, projects: [], others: [], canPrune: false };
	return {
		state,
		measuredAt: new Date(snapshot.at).toISOString(),
		name: ctx.name,
		dashboard: snapshot.dashboard,
		projects: snapshot.projects.map((project) => ({ ...project, repos: repoRows(ctx, project.id, measuring) })),
		others: snapshot.others,
		canPrune: false,
	};
}
