// The archive core: moves what storage/archive-policy.ts says is archivable, through the writers that already exist (archive-index.ts for cards,
// board-archive.ts for board tasks). specs/core/archive.md.
//
// - Never deletes. A task keeps its full row in board-archive/YYYY-MM.json, a card keeps its file in done/YYYY-MM/; each lives in the month of its own last
//   change, in one month only.
// - Lossless and idempotent, crash-safe in the style of trace-roll.ts: the new place is written first (a card is hard-linked, a month file is written
//   atomically), the old place is dropped last, and a rerun reads what is actually on disk (not a remembered plan), so a stop at any step leaves every item
//   in at least one place and the next run finishes it; a second run finds nothing to do.
// - The window comes from a group's LAST activity: a project's own folder and its plans (and their sub plans), or one plan or the global folder on its own.

import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { type ArchiveKind, archiveMoves, lastActivityOf, latestActiveWindow, monthOfChange } from './archive-policy.ts';
import type { ManifestTask, PlanManifest, PlanState, StateTask } from '../types/plans.ts';
import type { ArchiveEntry } from '../types/review-items.ts';
import { allCards, appendArchiveEntry, entryOf, monthCardPath, moveCardFile, readArchiveIndex, readCardFile } from './archive-index.ts';
import { type BoardArchiveCandidate, archivedTaskIds, hydrateTask, isArchivedTask, readArchivedTask, removeFromBoardArchive, shortState, shortTask, writeBoardArchive } from './board-archive.ts';
import { readJsonFile, withFileLock, writeFileAtomic } from './fs-safe.ts';
import { GLOBAL_ID, projectDir } from './locations.ts';
import { createPendingStore } from './pending-store.ts';
import { PLAN_ID_RE, extraPlanDir, globalPaths, listPlanIds, readPlanMeta } from './plans.ts';
import { listProjectIds } from './projects.ts';

export type ScopeKind = 'plan' | 'project' | 'global';

/** One folder that holds a board and/or review cards: a plan, a project or the global folder. */
export interface ArchiveScope {
	kind: ScopeKind;
	/** The plan id, the project id or GLOBAL_ID. */
	id: string;
	folder: string;
}

/** The scopes that share one last activity (a project's folder and all its plans) or stand alone. */
export interface ArchiveGroup {
	name: string;
	scopes: ArchiveScope[];
}

export interface ArchiveMoveRecord {
	kind: ArchiveKind;
	scope: string;
	id: string;
	/** The month the item belongs in. */
	month: string;
	/** Where it is now: a month, or '' for the old flat place of a card or the live board of a task. */
	from: string;
	title: string;
}

export interface ArchiveReport {
	/** ISO times, or '' when the group has no activity (nothing moves then). */
	lastActivity: string;
	windowStart: string;
	moves: ArchiveMoveRecord[];
	/** Cards whose index line named another month than the folder that holds them: the line was written again. */
	indexFixed: number;
	/** Cards left where they are because a different file holds the same name in the target month (nothing is replaced). */
	conflicts: string[];
}

const lockOf = (folder: string): string => path.join(folder, '.plan.lock');

/** Every group of the data folder: one per project (its folder, its plans and their sub plans), one per plan outside a project, and the global folder. */
export function archiveGroups(base: string): ArchiveGroup[] {
	const planIds = listPlanIds(base);
	const projectOfPlan = (id: string, depth = 0): string => {
		const meta = readPlanMeta(extraPlanDir(base, id));
		if (meta.project) return meta.project;
		return meta.parent && depth < 5 && PLAN_ID_RE.test(meta.parent) ? projectOfPlan(meta.parent, depth + 1) : '';
	};
	const groups: ArchiveGroup[] = [];
	const inProject = new Set<string>();
	for (const project of listProjectIds(base)) {
		const plans = planIds.filter((id) => projectOfPlan(id) === project);
		for (const id of plans) inProject.add(id);
		groups.push({ name: `project ${project}`, scopes: [{ kind: 'project', id: project, folder: projectDir(base, project) }, ...plans.map((id): ArchiveScope => ({ kind: 'plan', id, folder: extraPlanDir(base, id) }))] });
	}
	for (const id of planIds) if (!inProject.has(id)) groups.push({ name: `plan ${id}`, scopes: [{ kind: 'plan', id, folder: extraPlanDir(base, id) }] });
	const global = globalPaths(base).root;
	if (existsSync(global)) groups.push({ name: 'global', scopes: [{ kind: 'global', id: GLOBAL_ID, folder: global }] });
	return groups;
}

/** The group a plan or project folder belongs to (a folder no group names, a test's own root, is a group of its own). */
export function groupOfFolder(base: string, folder: string, kind: ScopeKind = 'plan'): ArchiveGroup {
	const resolved = path.resolve(folder);
	const found = archiveGroups(base).find((group) => group.scopes.some((scope) => path.resolve(scope.folder) === resolved));
	return found ?? { name: path.basename(resolved), scopes: [{ kind, id: path.basename(resolved), folder: resolved }] };
}

const readManifest = (folder: string): PlanManifest | null => {
	const value = readJsonFile(path.join(folder, 'plan.json'));
	return value && typeof value === 'object' && Array.isArray((value as PlanManifest).tasks) ? (value as PlanManifest) : null;
};
const readPlanState = (folder: string): PlanState | null => {
	const value = readJsonFile(path.join(folder, 'state.json'));
	return value && typeof value === 'object' ? (value as PlanState) : null;
};

const liveCardTimes = (folder: string): string[] => {
	const times: string[] = [];
	for (const dir of ['pending', 'pickup']) {
		let names: string[] = [];
		try {
			names = readdirSync(path.join(folder, dir));
		} catch {
			continue;
		}
		for (const name of names) {
			if (!name.endsWith('.md')) continue;
			const info = statSync(path.join(folder, dir, name), { throwIfNoEntry: false });
			if (info?.isFile()) times.push(new Date(info.mtimeMs).toISOString());
		}
	}
	return times;
};

/** The times that count as activity in one scope: every task's change (any status), live cards, and each archived card's archive time. The archive's own work never counts. */
function scopeTimes(scope: ArchiveScope): string[] {
	const manifest = readManifest(scope.folder);
	const state = readPlanState(scope.folder);
	return [
		...(manifest?.tasks ?? []).map((task) => task.updatedAt),
		...(state?.tasks ?? []).map((row) => row.updatedAt),
		...liveCardTimes(scope.folder),
		...readArchiveIndex(path.join(scope.folder, 'done')).map((entry) => entry.archivedAt),
	].filter((time): time is string => typeof time === 'string' && time !== '');
}

/** The last activity of a group in ms (null when it has none). */
export const groupActivity = (group: ArchiveGroup): number | null => lastActivityOf(group.scopes.flatMap(scopeTimes));

interface BoardPlan {
	candidates: BoardArchiveCandidate[];
	/** Tasks whose plan.json row is already short but whose state.json row is not (a stop between the two writes). */
	stateOnly: string[];
	planDone: boolean;
}

/** What the policy says about a plan's board at this last activity. */
function boardPlanOf(folder: string, lastActivityMs: number | null): BoardPlan {
	const manifest = readManifest(folder);
	const state = readPlanState(folder);
	const rows = new Map((state?.tasks ?? []).map((row) => [row.id, row]));
	const tasks = manifest?.tasks ?? [];
	const changeOf = (task: ManifestTask): string => task.updatedAt ?? rows.get(task.id)?.updatedAt ?? '';
	const eligible = tasks.filter((task) => task.status === 'done' && !isArchivedTask(task) && task.scope !== 'wildcard' && task.kind !== 'verify');
	const byId = new Map(eligible.map((task) => [task.id, task]));
	// In the policy's order (oldest month first), so a report and a run read the same every time.
	const candidates = archiveMoves(eligible.map((task) => ({ kind: 'task', id: task.id, lastChange: changeOf(task), finished: true })), lastActivityMs).flatMap((move): BoardArchiveCandidate[] => {
		const task = byId.get(move.id);
		return task ? [{ id: task.id, month: move.month, task, state: rows.get(task.id) ?? null }] : [];
	});
	const stateOnly = tasks.filter((task) => isArchivedTask(task) && rows.has(task.id) && !isArchivedTask(rows.get(task.id) ?? {})).map((task) => task.id);
	return { candidates, stateOnly, planDone: readPlanMeta(folder).status === 'done' };
}

/**
 * Writes the full rows to board-archive/ first (atomic per month file), then the short rows to plan.json and state.json. The caller holds the plan lock.
 * A stop after the first write and before the second loses nothing: the next run finds the tasks still full and writes the same rows again.
 */
export function applyBoardArchive(folder: string, candidates: readonly BoardArchiveCandidate[], stateOnly: readonly string[] = [], now: Date = new Date()): number {
	return applyBoardArchiveIds(folder, candidates, stateOnly, now).length;
}

/**
 * The same, returning the ids it archived. The caller's candidates may be stale (read before the lock was taken), so the plan is re-read here, under the lock:
 * only a row still done, not yet archived and with the same updatedAt is archived, and the LIVE row (and its live state row) goes to the month file.
 * A state.json that exists but does not parse aborts before any write (nothing is invented over it); a missing one is not created.
 */
export function applyBoardArchiveIds(folder: string, candidates: readonly BoardArchiveCandidate[], stateOnly: readonly string[] = [], now: Date = new Date()): string[] {
	if (!candidates.length && !stateOnly.length) return [];
	const manifest = readManifest(folder);
	if (!manifest) return [];
	const statePath = path.join(folder, 'state.json');
	const state = readPlanState(folder);
	// Silent on purpose: a literal printed here would be harness text (plan.ts archive prints it to a session) and need an eval.
	if (!state && existsSync(statePath)) return [];
	const stateRows = new Map((state?.tasks ?? []).map((row) => [row.id, row]));
	const liveById = new Map(manifest.tasks.map((task) => [task.id, task]));
	const live: BoardArchiveCandidate[] = candidates.flatMap((candidate) => {
		const row = liveById.get(candidate.id);
		if (!row || row.status !== 'done' || isArchivedTask(row) || row.updatedAt !== candidate.task.updatedAt) return [];
		return [{ id: candidate.id, month: candidate.month, task: row, state: stateRows.get(candidate.id) ?? null }];
	});
	const liveStateOnly = stateOnly.filter((id) => {
		const row = liveById.get(id);
		return row !== undefined && isArchivedTask(row) && stateRows.has(id) && !isArchivedTask(stateRows.get(id) ?? {});
	});
	if (!live.length && !liveStateOnly.length) return [];
	if (live.length) writeBoardArchive(folder, live, now);
	const byId = new Map(live.map((candidate) => [candidate.id, candidate]));
	manifest.tasks = manifest.tasks.map((task) => {
		const hit = byId.get(task.id);
		return hit ? shortTask(task, hit.month) : task;
	});
	const shortened = new Map(manifest.tasks.filter((task) => liveStateOnly.includes(task.id)).map((task) => [task.id, String(task.archived)]));
	writeFileAtomic(path.join(folder, 'plan.json'), `${JSON.stringify(manifest, null, 2)}\n`);
	if (state) {
		state.tasks = (state.tasks ?? []).map((row) => {
			const hit = byId.get(row.id);
			if (hit) return shortState(row, hit.month);
			const month = shortened.get(row.id);
			return month ? shortState(row, month) : row;
		});
		writeFileAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`);
	}
	return live.map((candidate) => candidate.id);
}

interface CardWork {
	moves: { id: string; file: string; from: string; month: string; entry: ArchiveEntry | null; title: string }[];
	indexFix: { id: string; month: string; entry: ArchiveEntry }[];
}

/** What the policy says about the archived cards of a scope: the cards older than the window that are not in the folder of their own month. */
function cardWorkOf(folder: string, lastActivityMs: number | null): CardWork {
	const doneDir = path.join(folder, 'done');
	const index = new Map(readArchiveIndex(doneDir).map((entry) => [entry.id, entry]));
	const subjects = allCards(doneDir).map((card) => {
		const entry = index.get(card.id);
		return { card, entry, changed: entry?.archivedAt || new Date(statSync(card.file).ctimeMs).toISOString() };
	});
	const allowed = new Set(archiveMoves(subjects.map(({ card, entry, changed }) => ({ kind: 'card', id: card.id, lastChange: changed, finished: true, cardKind: entry?.kind })), lastActivityMs).map((move) => move.id));
	const work: CardWork = { moves: [], indexFix: [] };
	for (const { card, entry, changed } of subjects) {
		if (!allowed.has(card.id)) continue;
		const month = monthOfChange(changed);
		if (!month) continue;
		if (card.month !== month) work.moves.push({ id: card.id, file: card.file, from: card.month, month, entry: entry ?? null, title: entry?.title ?? '' });
		else if (entry && entry.month !== month) work.indexFix.push({ id: card.id, month, entry });
	}
	return work;
}

/** Applies the card moves of one scope: link, unlink, then the index line (a stop between leaves the card found by its folder, and the next run writes the line). */
function applyCardWork(folder: string, scopeName: string, work: CardWork, report: ArchiveReport): void {
	const doneDir = path.join(folder, 'done');
	for (const move of work.moves) {
		const target = monthCardPath(doneDir, move.month, move.id);
		if (!target) continue;
		const outcome = moveCardFile(move.file, target);
		if (outcome === 'conflict') {
			report.conflicts.push(move.id);
			continue;
		}
		const item = readCardFile(target, move.id);
		if (item) appendArchiveEntry(doneDir, { ...entryOf(item, scopeName, move.entry?.archivedAt || new Date(statSync(target).ctimeMs).toISOString()), month: move.month });
	}
	for (const fix of work.indexFix) {
		appendArchiveEntry(doneDir, { ...fix.entry, month: fix.month });
		report.indexFixed += 1;
	}
}

export interface ArchiveRunOptions {
	now?: Date;
	/** false: report only. */
	apply?: boolean;
	/** false: cards only (the server's automatic run: it never writes plan.json, apps/server/AGENTS.md). */
	board?: boolean;
	/** Only this scope id (a plan or project id). */
	only?: string;
	/** Only the scope with this folder (a project and a plan may share an id, which `only` would match twice). */
	onlyFolder?: string;
	/** How long to wait for a plan's lock, in ms (default: withFileLock's); the SessionStart hook passes what is left of its budget. A timeout throws. */
	lockTimeoutMs?: number;
}

const emptyReport = (): ArchiveReport => ({ lastActivity: '', windowStart: '', moves: [], indexFixed: 0, conflicts: [] });

/**
 * Runs the archive over one group at its last activity. Lossless and idempotent: a second run moves nothing. `apply: false` reports what would move.
 * A task's full row is written before the board changes; a card is linked before it is unlinked; the old place goes last.
 */
export function archiveGroup(group: ArchiveGroup, { now = new Date(), apply = true, board = true, only = '', onlyFolder = '', lockTimeoutMs }: ArchiveRunOptions = {}): ArchiveReport {
	const report = emptyReport();
	const activity = groupActivity(group);
	const window = latestActiveWindow(activity);
	if (!window) return report;
	report.lastActivity = new Date(window.endMs).toISOString();
	report.windowStart = new Date(window.startMs).toISOString();
	for (const scope of group.scopes) {
		if (only && scope.id !== only) continue;
		if (onlyFolder && path.resolve(scope.folder) !== path.resolve(onlyFolder)) continue;
		if (scope.kind === 'plan' || scope.kind === 'project') {
			const plan = boardPlanOf(scope.folder, activity);
			const first = report.moves.length;
			for (const candidate of plan.candidates) report.moves.push({ kind: 'task', scope: scope.id, id: candidate.id, month: candidate.month, from: '', title: candidate.task.title ?? '' });
			if (plan.planDone && scope.kind === 'plan' && plan.candidates.length) {
				const month = plan.candidates.map((candidate) => candidate.month).sort().at(-1) ?? '';
				report.moves.push({ kind: 'plan', scope: scope.id, id: scope.id, month, from: '', title: `done plan, ${plan.candidates.length} task(s)` });
			}
			if (apply && board && (plan.candidates.length || plan.stateOnly.length)) {
				const done = new Set(withFileLock(lockOf(scope.folder), () => applyBoardArchiveIds(scope.folder, plan.candidates, plan.stateOnly, now), lockTimeoutMs === undefined ? {} : { timeoutMs: lockTimeoutMs }));
				// A task reopened since the board was read is no move of this run.
				report.moves = [...report.moves.slice(0, first), ...report.moves.slice(first).filter((move) => (move.kind === 'task' ? done.has(move.id) : done.size > 0))];
			}
		}
		const cards = cardWorkOf(scope.folder, activity);
		for (const move of cards.moves) report.moves.push({ kind: 'card', scope: scope.id, id: move.id, month: move.month, from: move.from, title: move.title });
		if (apply) applyCardWork(scope.folder, scope.id, cards, report);
	}
	return report;
}

/** Runs every group of the data folder (the server's start and its daily run, `archive.ts run`). */
export function archiveAll(base: string, options: ArchiveRunOptions = {}): { group: string; report: ArchiveReport }[] {
	return archiveGroups(base).map((group) => ({ group: group.name, report: archiveGroup(group, options) }));
}

/** The window rule for one plan's or project's board, for `plan.ts archive` (which holds its own plan lock and rewrites the files through `applyBoardArchive`). */
export function boardPlanFor(base: string, folder: string, kind: ScopeKind = 'plan'): BoardPlan & { lastActivity: number | null } {
	const lastActivity = groupActivity(groupOfFolder(base, folder, kind));
	return { ...boardPlanOf(folder, lastActivity), lastActivity };
}

export interface ArchivedListing {
	kind: 'task' | 'card';
	scope: string;
	id: string;
	month: string;
	title: string;
}

/** What the archive holds now: every archived task and card, optionally of one month, oldest month first. */
export function listArchived(base: string, month = ''): ArchivedListing[] {
	const listing: ArchivedListing[] = [];
	for (const group of archiveGroups(base)) {
		for (const scope of group.scopes) {
			const titles = new Map((readManifest(scope.folder)?.tasks ?? []).map((task) => [task.id, task.title]));
			for (const [id, taskMonth] of archivedTaskIds(scope.folder)) listing.push({ kind: 'task', scope: scope.id, id, month: taskMonth, title: titles.get(id) ?? '' });
			const doneDir = path.join(scope.folder, 'done');
			const index = new Map(readArchiveIndex(doneDir).map((entry) => [entry.id, entry]));
			for (const card of allCards(doneDir)) listing.push({ kind: 'card', scope: scope.id, id: card.id, month: card.month || index.get(card.id)?.month || '', title: index.get(card.id)?.title ?? '' });
		}
	}
	return listing.filter((entry) => !month || entry.month === month).sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : a.id < b.id ? -1 : 1));
}

export type RestoreResult = { ok: true; kind: 'task' | 'card'; scope: string; id: string } | { ok: false; error: string };

/** Where an id is archived: a task row in a board archive, or a card in done/. `scopeId` narrows it to one plan or project. */
export function findArchived(base: string, id: string, scopeId = ''): { kind: 'task' | 'card'; scope: ArchiveScope }[] {
	const found: { kind: 'task' | 'card'; scope: ArchiveScope }[] = [];
	for (const group of archiveGroups(base)) {
		for (const scope of group.scopes) {
			if (scopeId && scope.id !== scopeId) continue;
			if (archivedTaskIds(scope.folder).has(id)) found.push({ kind: 'task', scope });
			if (allCards(path.join(scope.folder, 'done')).some((card) => card.id === id)) found.push({ kind: 'card', scope });
		}
	}
	return found;
}

/**
 * Moves an archived item back live. A task gets its full plan.json and state.json rows back (the board is written before the archive entry goes), a card
 * goes back to Pending review the way the page's Move back to review does it (`moveToReview`: its outcome and reason are cleared, the rest is kept).
 * A restored item that is still older than the window is archived again by the next run; give it a change (`plan.ts set`) to keep it live.
 */
export function restoreArchived(base: string, id: string, scopeId = ''): RestoreResult {
	const hits = findArchived(base, id, scopeId);
	const hit = hits[0];
	if (!hit) return { ok: false, error: `${id} is not archived${scopeId ? ` in ${scopeId}` : ''}` };
	if (hits.length > 1) return { ok: false, error: `${id} is archived in more than one place (${hits.map((entry) => `${entry.kind} in ${entry.scope.id}`).join(', ')}): name one with --plan or --project` };
	const { folder } = hit.scope;
	if (hit.kind === 'card') {
		const store = createPendingStore({ root: folder, useDb: false });
		try {
			const moved = store.moveToReview(id);
			return moved.ok ? { ok: true, kind: 'card', scope: hit.scope.id, id } : { ok: false, error: moved.error };
		} finally {
			store.close();
		}
	}
	return withFileLock(lockOf(folder), (): RestoreResult => {
		const manifest = readManifest(folder);
		const task = manifest?.tasks.find((row) => row.id === id);
		if (!manifest || !task) return { ok: false, error: `${id} is archived but the board of ${hit.scope.id} has no row for it` };
		const full = readArchivedTask(folder, id, String(task.archived ?? ''));
		if (!full) return { ok: false, error: `no full row of ${id} was found in board-archive/` };
		manifest.tasks = manifest.tasks.map((row): ManifestTask => (row.id === id ? hydrateTask(folder, row) : row));
		const state = readPlanState(folder);
		if (state) {
			state.tasks = (state.tasks ?? []).map((row): StateTask => {
				if (row.id !== id) return row;
				const { archived: _mark, ...live } = row as StateTask & { archived?: unknown };
				return { ...(full.state ?? {}), ...live } as StateTask;
			});
			writeFileAtomic(path.join(folder, 'state.json'), `${JSON.stringify(state, null, 2)}\n`);
		}
		writeFileAtomic(path.join(folder, 'plan.json'), `${JSON.stringify(manifest, null, 2)}\n`);
		removeFromBoardArchive(folder, [id]);
		return { ok: true, kind: 'task', scope: hit.scope.id, id };
	});
}
