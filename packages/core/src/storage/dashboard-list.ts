// The machine's list of dashboards: one entry per repo that uses the dashboard, so a dashboard (and `--all` on the read commands) can find the
// others. It is an index only (name, data folder, project root, port, when it was added); counts and state are read fresh from each data folder.
//   AGENT_PLANNER_REGISTRY, else ~/.config/agent-planner/dashboards.json   (not ~/.cache, which may be cleared)
// The CLI is its one writer (init.ts, dashboards.ts add|remove|prune), under a lock, through a temporary file and a rename; the folder is 0700 and
// the file 0600. Readers (the server's scan, `--all`, `dashboards.ts list`) check every entry before using it and skip, with a reason, any that
// fails: the file could have been edited by hand, and an entry names folders the server will read.
// Not called "registry": readRegistry already means .runtime/sessions.json.

import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { DashboardEntry, DashboardList, SkippedDashboard } from '../types/dashboards.ts';
import { isRealDir, readFileCapped, withFileLock, realOrNull } from './fs-safe.ts';
import { jsonObject, objectFields } from './json-fields.ts';
import { gitCheckoutOf } from './locations.ts';

export const DASHBOARD_LIST_VERSION = 1;
export const DASHBOARD_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const DASHBOARD_LIST_MAX_BYTES = 64 * 1024;
export const DASHBOARD_LIST_MAX_ENTRIES = 100;
export const MIN_DASHBOARD_PORT = 1024;
export const MAX_DASHBOARD_PORT = 65535;
const DATA_LAYOUTS = [path.join('.agents', 'dashboard'), path.join('.agents', 'planner')];

/** The list's file: AGENT_PLANNER_REGISTRY, else ~/.config/agent-planner/dashboards.json. */
export function dashboardsFile(env: NodeJS.ProcessEnv = process.env): string {
	return env.AGENT_PLANNER_REGISTRY ? path.resolve(env.AGENT_PLANNER_REGISTRY) : path.join(env.HOME || homedir(), '.config', 'agent-planner', 'dashboards.json');
}

const usesDefaultFile = (env: NodeJS.ProcessEnv): boolean => !env.AGENT_PLANNER_REGISTRY;

/** Whether `folder` is `root` or inside it. */
const isInside = (folder: string, root: string): boolean => {
	const relative = path.relative(root, folder);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** The temporary folders a throwaway data folder lives in, as given and resolved (macOS's /var is /private/var). */
function temporaryRoots(): string[] {
	const roots = new Set([path.resolve(tmpdir())]);
	const real = realOrNull(tmpdir());
	if (real) roots.add(real);
	return [...roots];
}

/** A port a dashboard may be registered on: a whole number from 1024 to 65535. */
export const isDashboardPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= MIN_DASHBOARD_PORT && value <= MAX_DASHBOARD_PORT;

/** The layout `dataDir` follows: its project root (the grandparent), or null when it is neither `.agents/dashboard` nor `.agents/planner`. */
function layoutRoot(dataDir: string): string | null {
	for (const layout of DATA_LAYOUTS) {
		if (dataDir.endsWith(`${path.sep}${layout}`)) return dataDir.slice(0, -(layout.length + 1)) || path.sep;
	}
	return null;
}

/**
 * Why `dataDir` may not be on the list, or null. It must be absolute, normalized and its own real path (no symlink anywhere in it), follow one
 * of the two layouts unless `custom`, hold a real plans/ or .runtime/ folder, and not belong to a linked worktree. With the default list file,
 * a folder under the system's temporary folder is refused: that is a test's throwaway folder, not a repo.
 */
function dataDirProblem(dataDir: string, { custom, env }: { custom: boolean; env: NodeJS.ProcessEnv }): string | null {
	if (!path.isAbsolute(dataDir)) return 'the data folder is not an absolute path';
	if (path.normalize(dataDir) !== dataDir || (dataDir.length > 1 && dataDir.endsWith(path.sep))) return 'the data folder path is not normalized';
	const real = realOrNull(dataDir);
	if (real === null) return 'the data folder is gone';
	if (real !== dataDir) return 'the data folder path goes through a symlink';
	if (!custom && layoutRoot(dataDir) === null) return 'the data folder is neither .agents/dashboard nor .agents/planner (add a custom one with dashboards.ts add --data <dir>)';
	if (!isRealDir(path.join(dataDir, 'plans')) && !isRealDir(path.join(dataDir, '.runtime'))) return 'the data folder holds no plans/ or .runtime/ folder';
	if (usesDefaultFile(env) && temporaryRoots().some((root) => isInside(dataDir, root))) return 'the data folder is under the temporary folder';
	return null;
}

/** Why `projectRoot` may not be on the list, or null: a linked worktree uses its main checkout's data folder, so it never has its own entry. */
function projectRootProblem(projectRoot: string): string | null {
	if (!path.isAbsolute(projectRoot)) return 'the project folder is not an absolute path';
	return gitCheckoutOf(projectRoot)?.linked ? 'the project is a linked git worktree (it uses its main checkout\'s data folder)' : null;
}

/** One stored entry checked field by field: the entry, or why it is skipped. Nothing it names is read before every check passed. */
export function checkEntry(stored: unknown, env: NodeJS.ProcessEnv = process.env): { entry: DashboardEntry } | { reason: string } {
	const fields = objectFields(stored);
	if (!fields) return { reason: 'not an object' };
	const { name, dataDir, projectRoot, port, addedAt } = fields;
	const custom = fields.custom === true;
	if (typeof name !== 'string' || !DASHBOARD_NAME_RE.test(name)) return { reason: 'the name is missing or not 1-40 of a-z 0-9 . _ - (starting with a letter or digit)' };
	if (!isDashboardPort(port)) return { reason: `the port is not a whole number from ${MIN_DASHBOARD_PORT} to ${MAX_DASHBOARD_PORT}` };
	if (typeof addedAt !== 'string' || addedAt.length > 40) return { reason: 'addedAt is missing' };
	if (typeof dataDir !== 'string' || typeof projectRoot !== 'string') return { reason: 'dataDir or projectRoot is missing' };
	const dataProblem = dataDirProblem(dataDir, { custom, env });
	if (dataProblem) return { reason: dataProblem };
	if (!custom && layoutRoot(dataDir) !== projectRoot) return { reason: 'projectRoot is not the data folder\'s grandparent' };
	const rootProblem = projectRootProblem(projectRoot);
	if (rootProblem) return { reason: rootProblem };
	return { entry: { name, dataDir, projectRoot, port, addedAt, ...(custom ? { custom: true as const } : {}) } };
}

/** The stored list as written: its entries unchecked (the writers keep what they do not change), or the reason the file is unreadable. */
function readStored(file: string): { stored: unknown[]; problem: string } {
	const read = readFileCapped(file, DASHBOARD_LIST_MAX_BYTES);
	if (read.status === 'missing') return { stored: [], problem: '' };
	if (read.status === 'too-large') return { stored: [], problem: `the list is larger than ${DASHBOARD_LIST_MAX_BYTES / 1024} KB` };
	if (read.status === 'refused') return { stored: [], problem: `the list is not a regular file (${read.reason})` };
	let parsed: unknown;
	try {
		parsed = JSON.parse(read.text);
	} catch {
		return { stored: [], problem: 'the list is not JSON' };
	}
	const list = jsonObject(parsed)?.dashboards;
	if (!Array.isArray(list)) return { stored: [], problem: 'the list holds no dashboards array' };
	return { stored: list, problem: '' };
}

/** The list with every entry checked: the usable ones (at most 100, names unique), and each skipped one with its reason. */
export function readDashboards(env: NodeJS.ProcessEnv = process.env): DashboardList {
	const file = dashboardsFile(env);
	const { stored, problem } = readStored(file);
	const entries: DashboardEntry[] = [];
	const skipped: SkippedDashboard[] = [];
	stored.forEach((item, index) => {
		const storedName = objectFields(item)?.name;
		const name = typeof storedName === 'string' && DASHBOARD_NAME_RE.test(storedName) ? storedName : '';
		if (index >= DASHBOARD_LIST_MAX_ENTRIES) return void skipped.push({ index, name, reason: `past the first ${DASHBOARD_LIST_MAX_ENTRIES} entries` });
		const checked = checkEntry(item, env);
		if ('reason' in checked) return void skipped.push({ index, name, reason: checked.reason });
		if (entries.some((entry) => entry.name === checked.entry.name)) return void skipped.push({ index, name, reason: 'another entry has the same name' });
		entries.push(checked.entry);
	});
	return { file, entries, skipped, problem };
}

const isSymlink = (file: string): boolean => {
	try {
		return lstatSync(file).isSymbolicLink();
	} catch {
		return false;
	}
};

/** Writes the list 0600 into a 0700 folder, through a temporary file and a rename; refuses a list file that is a symlink. */
function writeStored(file: string, stored: readonly unknown[]): void {
	const folder = path.dirname(file);
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	chmodSync(folder, 0o700);
	if (isSymlink(file)) throw new Error(`refusing to write the dashboard list ${file}: it is a symlink`);
	const temp = path.join(folder, `.${path.basename(file)}.${process.pid}.${Date.now().toString(36)}.tmp`);
	try {
		writeFileSync(temp, `${JSON.stringify({ version: DASHBOARD_LIST_VERSION, dashboards: stored }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
		renameSync(temp, file);
	} catch (err) {
		rmSync(temp, { force: true });
		throw err;
	}
}

/**
 * The one read-modify-write of the list, under its lock. `change` gets the stored entries as written and returns the new list, or null to
 * leave the file alone. An unreadable file is never overwritten: the change throws its reason instead.
 */
export function updateDashboards<T>(change: (stored: unknown[]) => { stored: unknown[]; result: T } | { stored: null; result: T }, env: NodeJS.ProcessEnv = process.env): T {
	const file = dashboardsFile(env);
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	return withFileLock(`${file}.lock`, () => {
		const { stored, problem } = readStored(file);
		if (problem) throw new Error(`${file}: ${problem}; fix or remove it by hand first`);
		const next = change(stored);
		if (next.stored !== null) {
			if (next.stored.length > DASHBOARD_LIST_MAX_ENTRIES) throw new Error(`the list already holds ${DASHBOARD_LIST_MAX_ENTRIES} dashboards: remove or prune some first`);
			writeStored(file, next.stored);
		}
		return next.result;
	});
}

/** A list name made from a folder's name: lowercase, every other character a dash, at most 40 characters; `repo` when nothing is left. */
export function nameFromFolder(folder: string): string {
	const cleaned = path.basename(folder).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 40).replace(/[-.]+$/, '');
	return DASHBOARD_NAME_RE.test(cleaned) ? cleaned : 'repo';
}

/** `base`, else `base-2`, `base-3`, ... : the first name `taken` does not hold. */
function freeName(base: string, taken: ReadonlySet<string>): string {
	if (!taken.has(base)) return base;
	for (let n = 2; n < 1000; n += 1) {
		const suffix = `-${n}`;
		const candidate = `${base.slice(0, 40 - suffix.length)}${suffix}`;
		if (!taken.has(candidate)) return candidate;
	}
	throw new Error(`no free name for ${base}`);
}

/** What `add` was asked to register. */
export interface AddDashboardRequest {
	/** The project folder (`<dir>`, else the current folder). */
	projectDir: string;
	/** `--data <dir>`: a data folder outside the two layouts. */
	dataDir?: string;
	port: number;
	/** `--name <name>`; generated from the folder name otherwise. */
	name?: string;
}

/** What `add` did: the entry as stored, and whether it was new (an entry for the same data folder is updated in place). */
export interface AddedDashboard {
	entry: DashboardEntry;
	created: boolean;
}

/** The data folder `add` registers for `projectDir`: `--data`'s, else the first of the two layouts that exists. Both as real paths. */
function resolveAddPaths(request: AddDashboardRequest): { dataDir: string; projectRoot: string; custom: boolean } {
	const projectRoot = realOrNull(request.projectDir);
	if (!projectRoot) throw new Error(`no such folder: ${request.projectDir}`);
	if (request.dataDir) {
		const dataDir = realOrNull(request.dataDir);
		if (!dataDir) throw new Error(`no such data folder: ${request.dataDir}`);
		return { dataDir, projectRoot, custom: layoutRoot(dataDir) !== projectRoot };
	}
	for (const layout of DATA_LAYOUTS) {
		const candidate = path.join(projectRoot, layout);
		if (isRealDir(candidate)) return { dataDir: candidate, projectRoot, custom: false };
	}
	throw new Error(`${projectRoot} has no .agents/dashboard or .agents/planner folder: run init.ts for it first, or name the data folder with --data <dir>`);
}

/** Adds the repo, or updates its entry (port, and name when one is given) when its data folder is already on the list. Throws the reason it may not. */
export function addDashboard(request: AddDashboardRequest, env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): AddedDashboard {
	if (!isDashboardPort(request.port)) throw new Error(`the port must be a whole number from ${MIN_DASHBOARD_PORT} to ${MAX_DASHBOARD_PORT}`);
	if (request.name !== undefined && !DASHBOARD_NAME_RE.test(request.name)) throw new Error('the name must be 1-40 of a-z 0-9 . _ - and start with a letter or digit');
	const { dataDir, projectRoot, custom } = resolveAddPaths(request);
	const rootProblem = projectRootProblem(projectRoot);
	if (rootProblem) throw new Error(`not added: ${rootProblem}`);
	return updateDashboards((stored) => {
		const sameIndex = stored.findIndex((item) => objectFields(item)?.dataDir === dataDir);
		const same = objectFields(stored[sameIndex]);
		const taken = new Set(stored.flatMap((item, index) => {
			const name = objectFields(item)?.name;
			return index !== sameIndex && typeof name === 'string' ? [name] : [];
		}));
		if (request.name !== undefined && taken.has(request.name)) throw new Error(`the name "${request.name}" is taken by another repo`);
		const keptName = typeof same?.name === 'string' && DASHBOARD_NAME_RE.test(same.name) && !taken.has(same.name) ? same.name : undefined;
		const name = request.name ?? keptName ?? freeName(nameFromFolder(projectRoot), taken);
		const addedAt = typeof same?.addedAt === 'string' ? same.addedAt : now.toISOString();
		const candidate = { name, dataDir, projectRoot, port: request.port, addedAt, ...(custom ? { custom: true } : {}) };
		const checked = checkEntry(candidate, env);
		if ('reason' in checked) throw new Error(`not added: ${checked.reason}`);
		const next = [...stored];
		if (sameIndex === -1) next.push(checked.entry);
		else next[sameIndex] = checked.entry;
		return { stored: next, result: { entry: checked.entry, created: sameIndex === -1 } };
	}, env);
}

/** Removes the entry named `name`. -> whether there was one. */
export function removeDashboard(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
	return updateDashboards((stored) => {
		const next = stored.filter((item) => objectFields(item)?.name !== name);
		return next.length === stored.length ? { stored: null, result: false } : { stored: next, result: true };
	}, env);
}

/** Drops every entry that no longer passes its checks (its data folder is gone, mostly). -> what it dropped, with each reason. */
export function pruneDashboards(env: NodeJS.ProcessEnv = process.env): SkippedDashboard[] {
	return updateDashboards((stored) => {
		const dropped: SkippedDashboard[] = [];
		const seen = new Set<string>();
		const kept = stored.filter((item, index) => {
			const checked = checkEntry(item, env);
			const storedName = objectFields(item)?.name;
			const name = typeof storedName === 'string' ? storedName.slice(0, 40) : '';
			const reason = 'reason' in checked ? checked.reason : seen.has(checked.entry.name) ? 'another entry has the same name' : '';
			if (reason) {
				dropped.push({ index, name, reason });
				return false;
			}
			seen.add(name);
			return true;
		});
		return dropped.length ? { stored: kept, result: dropped } : { stored: null, result: dropped };
	}, env);
}
