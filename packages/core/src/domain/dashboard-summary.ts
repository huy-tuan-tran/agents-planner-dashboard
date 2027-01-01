// What another repo's data folder says about itself, for the plans page's other-repo sections and `--all`: its projects with their plans' numbers
// joined, its plans in no project, and what waits in its global folder. Read only, and only through fixed file names inside the folder the
// (checked) list entry names: project.json, plan-meta.json, state.json, the entries of pending/ and pickup/ (the `created` of a few of them),
// the end of trace.jsonl, and .runtime/sessions.json. Every file goes through the capped reader (no symlink, no FIFO, a size cap) and every folder
// through the no-follow lister, because another repo's plans/ and projects/ can arrive through git. Past a cap the summary says `truncated`.

import path from 'node:path';
import type { DashboardEntry, ItemCounts, RepoPlanSummary, RepoProjectSummary, RepoSummary, SummaryLimits } from '../types/dashboards.ts';
import type { MainSessionEntry, SessionRegistry, SessionState } from '../types/sessions.ts';
import { listDirNoFollow, readFileCapped, readJsonCapped } from '../storage/fs-safe.ts';
import { objectFields } from '../storage/json-fields.ts';
import { ITEM_ID_RE, ITEM_MAX_BYTES } from '../storage/pending-core.ts';
import { PLAN_ID_RE, parsePlanMeta } from '../storage/plans.ts';
import { parseProjectFile } from '../storage/projects.ts';
import { mainSessionLiveness, parseRegistry } from '../storage/sessions.ts';
import { TRACE_FILE } from './trace.ts';

export const SUMMARY_LIMITS: SummaryLimits = { maxPlans: 200, maxItemsPerFolder: 500, maxJsonBytes: 256 * 1024, maxItemsDated: 50, traceTailBytes: 8 * 1024 };

// Control characters (line breaks and tabs included) and the bidirectional overrides, isolates and marks that can reorder what a terminal or a
// page shows around them.
const UNSAFE_TEXT_RE = /[\p{Cc}‎‏؜‪-‮⁦-⁩]+/gu;

/** Another repo's text cleaned to one line: control and bidi characters become spaces, runs of space one, at most `max` characters. */
export function oneLine(text: string, max = 80): string {
	return text.replace(UNSAFE_TEXT_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** A time from another repo's file, written again as an ISO time (never its own text, which could carry escapes), or null. */
function timeOrNull(value: unknown): string | null {
	if (typeof value !== 'string' || value.length > 40) return null;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

const newer = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : Date.parse(b) > Date.parse(a) ? b : a);
const older = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : Date.parse(b) < Date.parse(a) ? b : a);

/** Collects whether any read hit a cap. */
interface Reader {
	limits: SummaryLimits;
	truncated: boolean;
}

function readJson(reader: Reader, file: string): unknown {
	const { value, tooLarge } = readJsonCapped(file, reader.limits.maxJsonBytes);
	if (tooLarge) reader.truncated = true;
	return value;
}

/** The item files (`<id>.md`, regular files only) of a pending/ or pickup/ folder, sorted (ids start with their day, so oldest first). */
function itemFiles(reader: Reader, folder: string): string[] {
	const { entries, truncated } = listDirNoFollow(folder, reader.limits.maxItemsPerFolder);
	if (truncated) reader.truncated = true;
	return entries
		.filter((entry) => entry.kind === 'file' && entry.name.endsWith('.md') && ITEM_ID_RE.test(entry.name.slice(0, -3)))
		.map((entry) => entry.name)
		.sort();
}

/** An item's `created`, read from the head of its file only. */
function createdOf(file: string): string | null {
	const read = readFileCapped(file, Math.min(ITEM_MAX_BYTES, 4096), { part: 'head' });
	if (read.status !== 'read') return null;
	const frontMatter = /^---\n([\s\S]*?)\n---/.exec(read.text)?.[1] ?? '';
	return timeOrNull(/^created:[ \t]*(.+?)[ \t]*$/m.exec(frontMatter)?.[1]);
}

/** What waits in a folder holding pending/ and pickup/. */
function itemCounts(reader: Reader, dir: string): ItemCounts {
	const toReview = itemFiles(reader, path.join(dir, 'pending'));
	const pickup = itemFiles(reader, path.join(dir, 'pickup'));
	let oldest: string | null = null;
	for (const name of toReview.slice(0, reader.limits.maxItemsDated)) oldest = older(oldest, createdOf(path.join(dir, 'pending', name)));
	return { toReview: toReview.length, pickup: pickup.length, oldestToReviewAt: oldest };
}

/** The newest event's time in the last bytes of a folder's trace.jsonl. */
function lastTraceAt(reader: Reader, dir: string): string | null {
	const read = readFileCapped(path.join(dir, TRACE_FILE), reader.limits.traceTailBytes, { part: 'tail' });
	if (read.status !== 'read') return null;
	let newest: string | null = null;
	for (const line of read.text.split('\n')) {
		try {
			newest = newer(newest, timeOrNull(objectFields(JSON.parse(line))?.at));
		} catch {
			// a cut first line or a damaged one
		}
	}
	return newest;
}

/** The task counts of a state.json. */
function taskCounts(parsed: unknown): RepoPlanSummary['tasks'] {
	const listed = objectFields(parsed)?.tasks;
	const counts = { total: 0, done: 0, draft: 0, waitingUser: 0, blocked: 0 };
	for (const task of Array.isArray(listed) ? listed : []) {
		const status = objectFields(task)?.status;
		if (status === 'draft') {
			counts.draft += 1;
			continue;
		}
		counts.total += 1;
		if (status === 'done') counts.done += 1;
		if (status === 'waiting-user') counts.waitingUser += 1;
		if (status === 'blocked') counts.blocked += 1;
	}
	return counts;
}

const sessionStateOf = (entry: MainSessionEntry | undefined): SessionState | 'none' => (entry && typeof entry.sessionId === 'string' ? mainSessionLiveness(entry) : 'none');

/** Task peers that run (launching or opened) on one owner entry. */
const taskPeersOf = (entry: MainSessionEntry | undefined): number => Object.values(entry?.peers ?? {}).filter((peer) => peer.role === 'task-peer' && (peer.state === 'launching' || peer.state === 'opened')).length;

/** The real folders under `dir` whose names are ids, at most `max` (sorted); `truncated` when more were there. */
function idFolders(reader: Reader, dir: string, max: number): string[] {
	// A little room for the folders that are not ids (_deleted), so a full list is not taken for a cut one.
	const { entries, truncated } = listDirNoFollow(dir, max + 20);
	const ids = entries.filter((entry) => entry.kind === 'dir' && PLAN_ID_RE.test(entry.name)).map((entry) => entry.name).sort();
	if (truncated || ids.length > max) reader.truncated = true;
	return ids.slice(0, max);
}

/** Reads one repo's data folder, read only, within `limits`. */
export function summarizeDashboard(entry: Pick<DashboardEntry, 'dataDir'>, limits: SummaryLimits = SUMMARY_LIMITS): RepoSummary {
	const reader: Reader = { limits, truncated: false };
	const base = entry.dataDir;
	const registry: SessionRegistry = parseRegistry(readJson(reader, path.join(base, '.runtime', 'sessions.json')));

	const plans: RepoPlanSummary[] = idFolders(reader, path.join(base, 'plans'), limits.maxPlans).map((id) => {
		const dir = path.join(base, 'plans', id);
		const meta = parsePlanMeta(readJson(reader, path.join(dir, 'plan-meta.json')));
		return {
			id,
			title: oneLine(meta.title) || id,
			status: meta.status,
			parent: meta.parent,
			project: meta.parent ? '' : meta.project,
			tasks: taskCounts(readJson(reader, path.join(dir, 'state.json'))),
			items: itemCounts(reader, dir),
			lastTraceAt: lastTraceAt(reader, dir),
			session: meta.parent ? 'none' : sessionStateOf(registry.plans[id]),
		};
	});
	// A sub plan follows its root plan into the root plan's project.
	const projectOfPlan = (plan: RepoPlanSummary): string => (plan.parent ? (plans.find((root) => root.id === plan.parent)?.project ?? '') : plan.project);

	const projects: RepoProjectSummary[] = [];
	for (const id of idFolders(reader, path.join(base, 'projects'), limits.maxPlans)) {
		const dir = path.join(base, 'projects', id);
		const parsed = readJson(reader, path.join(dir, 'project.json'));
		if (!objectFields(parsed)) continue;
		const file = parseProjectFile(id, parsed);
		const members = plans.filter((plan) => projectOfPlan(plan) === id);
		const roots = members.filter((plan) => !plan.parent);
		const ownTrace = lastTraceAt(reader, dir);
		projects.push({
			id,
			title: oneLine(file.title) || id,
			status: file.status,
			plans: members,
			items: itemCounts(reader, dir),
			lastTraceAt: members.reduce<string | null>((latest, plan) => newer(latest, plan.lastTraceAt), ownTrace),
			main: sessionStateOf(registry.projects[id]),
			taskPeersRunning: taskPeersOf(registry.projects[id]) + roots.reduce((sum, plan) => sum + taskPeersOf(registry.plans[plan.id]), 0),
		});
	}
	const projectIds = new Set(projects.map((project) => project.id));
	return {
		projects,
		loosePlans: plans.filter((plan) => !projectIds.has(projectOfPlan(plan))),
		globalItems: itemCounts(reader, path.join(base, 'global')),
		truncated: reader.truncated,
	};
}

/** Review items waiting on the user across the whole repo: every project's own, every plan's and the global folder's. */
export function reviewItemsWaiting(summary: RepoSummary): number {
	const plans = [...summary.projects.flatMap((project) => project.plans), ...summary.loosePlans];
	return summary.globalItems.toReview + summary.projects.reduce((sum, project) => sum + project.items.toReview, 0) + plans.reduce((sum, plan) => sum + plan.items.toReview, 0);
}

/** One review item of a repo as `pending.ts list --all` prints it: where it is, its folder, and its front matter's kind, title (one line) and time. */
export interface RepoItem {
	/** `plan:<id>`, `project:<id>` or `global`. */
	scope: string;
	status: 'pending' | 'pickup';
	id: string;
	kind: string;
	title: string;
	created: string;
}

/** The front matter fields `listRepoItems` keeps, read from the head of an item file only. */
function itemHead(file: string): { kind: string; title: string; created: string } | null {
	const read = readFileCapped(file, 4096, { part: 'head' });
	if (read.status !== 'read') return null;
	const frontMatter = /^---\n([\s\S]*?)\n---/.exec(read.text)?.[1];
	if (frontMatter === undefined) return null;
	const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(frontMatter)?.[1] ?? '';
	return { kind: oneLine(field('kind'), 20), title: oneLine(field('title'), 120), created: timeOrNull(field('created').trim()) ?? '' };
}

/** Every review item of a repo's plans, projects and global folder, read only and within `limits`. -> the items and whether a cap cut the list. */
export function listRepoItems(entry: Pick<DashboardEntry, 'dataDir'>, limits: SummaryLimits = SUMMARY_LIMITS): { items: RepoItem[]; truncated: boolean } {
	const reader: Reader = { limits, truncated: false };
	const base = entry.dataDir;
	const folders = [
		...idFolders(reader, path.join(base, 'projects'), limits.maxPlans).map((id) => ({ scope: `project:${id}`, dir: path.join(base, 'projects', id) })),
		...idFolders(reader, path.join(base, 'plans'), limits.maxPlans).map((id) => ({ scope: `plan:${id}`, dir: path.join(base, 'plans', id) })),
		{ scope: 'global', dir: path.join(base, 'global') },
	];
	const items: RepoItem[] = [];
	for (const { scope, dir } of folders) {
		for (const status of ['pending', 'pickup'] as const) {
			for (const name of itemFiles(reader, path.join(dir, status))) {
				const head = itemHead(path.join(dir, status, name));
				if (head) items.push({ scope, status, id: name.slice(0, -3), ...head });
			}
		}
	}
	return { items, truncated: reader.truncated };
}
