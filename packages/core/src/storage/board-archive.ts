// The board archive: a done task that has been done for a while keeps a short row on the live board (plan.json and state.json: its id, title, phase,
// owner, status, dependencies, time and the links a reader needs) and its heavy fields (outcome, evidence, acceptance gates, owned paths, the state
// note) move to <plan folder>/board-archive/YYYY-MM.json, the month it was done. Counts, dependencies and the Map read the short row as before;
// `plan.ts show <id>` and a reopened task read the full row back. specs/core/data-lifecycle.md, "The board".
//
// - Nothing is deleted: a full row stays in its month file for good (this file only adds and reads), and a row already archived is never overwritten.
// - The short row carries `archived: "YYYY-MM"`, which is what finds the month file.

import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { ManifestTask, StateTask } from '../types/plans.ts';
import { writeFileAtomic } from './fs-safe.ts';
import { isMonth } from './archive-index.ts';

export const BOARD_ARCHIVE_DIR = 'board-archive';

/** The fields a short row keeps: everything a reader of the board (counts, dependencies, the Map, verify, improvement state) needs. */
const KEPT_TASK_FIELDS = ['id', 'status', 'title', 'phase', 'wave', 'owner', 'depends_on', 'repo', 'verified_by_coordinator', 'verified_by', 'agent', 'agent_kind', 'agent_since', 'updatedAt', 'scope', 'applies_to', 'kind', 'verify', 'improvement', 'planFile'] as const;
const KEPT_STATE_FIELDS = ['id', 'order', 'phase', 'title', 'owner', 'status', 'updatedAt', 'agent', 'agent_kind'] as const;

/** One archived task: its full plan.json row and its state.json row, and when it was archived. */
export interface ArchivedTask {
	plan: ManifestTask;
	state: StateTask | null;
	archivedAt: string;
}

export type BoardArchiveFile = { tasks: Record<string, ArchivedTask> };

const monthFile = (dir: string, month: string): string | null => (isMonth(month) ? path.join(dir, BOARD_ARCHIVE_DIR, `${month}.json`) : null);

const pick = <T extends object>(source: T, keys: readonly string[]): T => {
	const out: Record<string, unknown> = {};
	for (const key of keys) if ((source as Record<string, unknown>)[key] !== undefined) out[key] = (source as Record<string, unknown>)[key];
	return out as T;
};

export const isArchivedTask = (task: { archived?: unknown }): boolean => isMonth(task.archived);

/** The short row of a done task, marked with its month. */
export const shortTask = (task: ManifestTask, month: string): ManifestTask => ({ ...pick(task, KEPT_TASK_FIELDS), archived: month }) as ManifestTask;
export const shortState = (row: StateTask, month: string): StateTask => ({ ...pick(row, KEPT_STATE_FIELDS), archived: month }) as StateTask;

export interface BoardArchiveCandidate {
	id: string;
	month: string;
	task: ManifestTask;
	state: StateTask | null;
}

function readMonthFile(file: string): BoardArchiveFile {
	// Only a missing file starts empty; an unreadable or corrupt one aborts, so an archived month is never overwritten by an empty one.
	if (!existsSync(file)) return { tasks: {} };
	{
		const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
		const tasks = parsed && typeof parsed === 'object' ? (parsed as { tasks?: unknown }).tasks : null;
		return { tasks: tasks && typeof tasks === 'object' && !Array.isArray(tasks) ? { ...(tasks as Record<string, ArchivedTask>) } : {} };
	}
}

/** The read path: a corrupt month file reads as empty, but is never written over (see readMonthFile). */
function readMonthFileOrEmpty(file: string): BoardArchiveFile {
	try {
		return readMonthFile(file);
	} catch {
		return { tasks: {} };
	}
}

/** The month files of a plan's board archive, oldest first. */
function monthFilesOf(planDir: string): { month: string; file: string }[] {
	const dir = path.join(planDir, BOARD_ARCHIVE_DIR);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.map((name) => ({ month: name.replace(/\.json$/, ''), file: path.join(dir, name) }))
		.filter((entry) => isMonth(entry.month) && entry.file.endsWith('.json'))
		.sort((a, b) => (a.month < b.month ? -1 : 1));
}

/** Rewrites a month file without the given ids (the file is removed when nothing is left). Only called after the rows are safe in another file. */
function dropFromMonth(file: string, ids: readonly string[]): void {
	const current = readMonthFile(file);
	for (const id of ids) delete current.tasks[id];
	if (Object.keys(current.tasks).length === 0) unlinkSync(file);
	else writeFileAtomic(file, `${JSON.stringify(current, null, 2)}\n`);
}

/**
 * Writes the full rows of `candidates` into their month files (atomic per file) and returns how many tasks were written. A task lives in ONE month file, the
 * month of its last change (the user, 2026-12-09: "task shouldn't belong in 2 archive month, only end month"): a task already in that month's file has its
 * row replaced, and a task that an earlier month's file still holds (it was sent back, done again and archived again later) is removed from that file once
 * the new row is written. Call this BEFORE the live board is rewritten with the short rows, so a stop between loses nothing (a stop after the write and
 * before the removal leaves the row in two files, which `dedupeBoardArchive` settles at the server's start; a reader looks newest month first).
 */
export function writeBoardArchive(planDir: string, candidates: readonly BoardArchiveCandidate[], now: Date = new Date()): number {
	const byMonth = new Map<string, BoardArchiveCandidate[]>();
	for (const candidate of candidates) byMonth.set(candidate.month, [...(byMonth.get(candidate.month) ?? []), candidate]);
	let written = 0;
	for (const [month, list] of byMonth) {
		const file = monthFile(planDir, month);
		if (!file) continue;
		mkdirSync(path.dirname(file), { recursive: true });
		const current = readMonthFile(file);
		for (const candidate of list) {
			current.tasks[candidate.id] = { plan: candidate.task, state: candidate.state, archivedAt: now.toISOString() };
			written += 1;
		}
		writeFileAtomic(file, `${JSON.stringify(current, null, 2)}\n`);
	}
	const monthOfId = new Map(candidates.map((candidate) => [candidate.id, candidate.month]));
	for (const { month, file } of monthFilesOf(planDir)) {
		const stale = Object.keys(readMonthFileOrEmpty(file).tasks).filter((id) => monthOfId.has(id) && monthOfId.get(id) !== month);
		if (stale.length) dropFromMonth(file, stale);
	}
	return written;
}

export interface BoardArchiveDuplicate {
	id: string;
	kept: string;
	removed: string[];
	/** The rows were identical (nothing differed); otherwise the newer one won. */
	identical: boolean;
}

/**
 * The server-start check: a task found in two month files keeps the newest row (by its `archivedAt`, a later month on a tie) and is removed from the
 * others; each case is returned (the caller logs it). Identical rows lose nothing; otherwise the newer row wins by the user's end-month rule.
 */
export function dedupeBoardArchive(planDir: string): BoardArchiveDuplicate[] {
	const seen = new Map<string, { month: string; row: ArchivedTask }[]>();
	for (const { month, file } of monthFilesOf(planDir)) {
		for (const [id, row] of Object.entries(readMonthFileOrEmpty(file).tasks)) seen.set(id, [...(seen.get(id) ?? []), { month, row }]);
	}
	const found: BoardArchiveDuplicate[] = [];
	const drops = new Map<string, string[]>();
	const stamp = (row: ArchivedTask): number => (Number.isFinite(Date.parse(row.archivedAt)) ? Date.parse(row.archivedAt) : 0);
	for (const [id, rows] of seen) {
		if (rows.length < 2) continue;
		const [keep, ...rest] = [...rows].sort((a, b) => stamp(b.row) - stamp(a.row) || (a.month < b.month ? 1 : -1));
		if (!keep) continue;
		const same = (other: ArchivedTask): boolean => JSON.stringify(other.plan) === JSON.stringify(keep.row.plan) && JSON.stringify(other.state) === JSON.stringify(keep.row.state);
		found.push({ id, kept: keep.month, removed: rest.map((entry) => entry.month), identical: rest.every((entry) => same(entry.row)) });
		for (const entry of rest) drops.set(entry.month, [...(drops.get(entry.month) ?? []), id]);
	}
	for (const [month, ids] of drops) {
		const file = monthFile(planDir, month);
		if (file) dropFromMonth(file, ids);
	}
	return found;
}

/** The archived full rows of an id: from the month its short row names, else by looking in every month file. null when it was never archived. */
export function readArchivedTask(planDir: string, id: string, month = ''): ArchivedTask | null {
	const direct = monthFile(planDir, month);
	if (direct) {
		const tasks = readMonthFileOrEmpty(direct).tasks;
		if (Object.hasOwn(tasks, id) && tasks[id]) return tasks[id];
	}
	const dir = path.join(planDir, BOARD_ARCHIVE_DIR);
	if (!existsSync(dir)) return null;
	for (const name of readdirSync(dir).sort().reverse()) {
		const monthName = name.replace(/\.json$/, '');
		if (!isMonth(monthName)) continue;
		const tasks = readMonthFileOrEmpty(path.join(dir, name)).tasks;
		if (Object.hasOwn(tasks, id) && tasks[id]) return tasks[id];
	}
	return null;
}

/** Every archived id of a plan with its month (a count for `plan.ts show`, the summaries and the tests). */
export function archivedTaskIds(planDir: string): Map<string, string> {
	const found = new Map<string, string>();
	const dir = path.join(planDir, BOARD_ARCHIVE_DIR);
	if (!existsSync(dir)) return found;
	for (const name of readdirSync(dir).sort()) {
		const month = name.replace(/\.json$/, '');
		if (!isMonth(month)) continue;
		for (const id of Object.keys(readMonthFileOrEmpty(path.join(dir, name)).tasks)) found.set(id, month);
	}
	return found;
}

/**
 * A short row with its archived fields back: the live row's own values win (a changed title or status stays), the archive fills what the short row dropped,
 * and the `archived` mark goes. Used when a task leaves done or is shown in full.
 */
export function hydrateTask(planDir: string, task: ManifestTask): ManifestTask {
	const month = task.archived;
	if (!isMonth(month)) return task;
	const full = readArchivedTask(planDir, task.id, month);
	if (!full) return task;
	const { archived: _mark, ...live } = task;
	return { ...full.plan, ...live };
}

/** Removes the rows of `ids` from every month file (a file left empty goes). Only after the rows are back on the live board (`restore`): the order keeps a stop lossless. */
export function removeFromBoardArchive(planDir: string, ids: readonly string[]): void {
	for (const { file } of monthFilesOf(planDir)) {
		const held = Object.keys(readMonthFileOrEmpty(file).tasks).filter((id) => ids.includes(id));
		if (held.length) dropFromMonth(file, held);
	}
}
