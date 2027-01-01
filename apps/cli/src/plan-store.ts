// Pure-ish helpers for a plan manifest (<plan dir>/plan.json).
// Shared by plan.ts (the CLI) and its tests. File I/O here is all synchronous and
// explicit -- callers pass paths in, nothing is derived from an HTTP request, and
// none of this is imported by apps/server/server.ts (the dashboard stays read-only over HTTP).

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import type { Finding, ManifestTask, ManifestTaskStatus, PlanManifest, StateLogEntry, StateLogKind, StateMeta, StateTask, StateTaskStatus } from '@agent-planner/core/types/plans.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import path from 'node:path';
import { hydrateTask, removeFromBoardArchive } from '@agent-planner/core/storage/board-archive.ts';
import { appendLogLine } from '@agent-planner/core/storage/log-roll.ts';
import { readyTasks } from '@agent-planner/core/domain/ready-task.ts';

export const STATUS_VALUES: readonly ManifestTaskStatus[] = ['done', 'running', 'needs-rerun', 'ready', 'blocked', 'pending', 'waiting-user', 'draft'];
export const isManifestStatus = (value: unknown): value is ManifestTaskStatus => STATUS_VALUES.some((status) => status === value);

/** The kinds of a state.json log entry (`plan.ts log|note`), the vocabulary specs/core/data-and-inbox.md names. */
export const LOG_KINDS: readonly StateLogKind[] = ['iteration', 'decision', 'event', 'lesson'];
export const isLogKind = (value: unknown): value is StateLogKind => LOG_KINDS.some((kind) => kind === value);

// --- state.json as plan.ts reads and writes it ---------------------------

/** state.json as plan.ts reads it. The main session edits it by hand too, so any part may be missing. */
export interface StateFile {
	meta?: StateMeta;
	tasks?: StateTask[];
	findings?: Finding[];
	log?: StateLogEntry[];
}

// plan.json statuses are richer than state.json's (which the dashboard UI already
// renders): collapse the extra ones onto the nearest state.json status so the
// existing Task board keeps working without changes to apps/server/server.ts or its schema.
const STATE_STATUS_MAP: Readonly<Record<ManifestTaskStatus, StateTaskStatus>> = {
	done: 'done',
	running: 'running',
	'needs-rerun': 'running',
	ready: 'pending',
	blocked: 'blocked',
	pending: 'pending',
	'waiting-user': 'waiting-user',
	draft: 'draft',
};

/** The state.json status of a plan.json status; any other text a file holds (`constructor` included) is 'pending'. */
export function toStateStatus(planStatus: string): StateTaskStatus {
	return isManifestStatus(planStatus) ? STATE_STATUS_MAP[planStatus] : 'pending';
}

// --- plan.json ---------------------------------------------------------

/** plan.json, or null when it holds no object (JSON null, a number, a list): plan.ts treats that exactly like a missing plan.json. */
export function loadPlan(planPath: string): PlanManifest | null {
	const parsed: unknown = JSON.parse(readFileSync(planPath, 'utf8'));
	// plan.json is written by plan.ts, its only writer (validatePlan checks the tasks on every structural edit).
	return jsonObject(parsed) ? (parsed as PlanManifest) : null;
}

export function savePlan(planPath: string, plan: PlanManifest): void {
	// A task that left done (sent back, reopened) is no longer verified, and an archived one gets its full row back from board-archive/.
	for (const task of plan.tasks ?? []) if (task.verified_by !== undefined && task.status !== 'done') delete task.verified_by;
	if (plan.tasks) {
		const dir = path.dirname(planPath);
		const sentBack = plan.tasks.filter((task) => task.archived !== undefined && task.status !== 'done').map((task) => task.id);
		plan.tasks = plan.tasks.map((task) => (task.archived !== undefined && task.status !== 'done' ? hydrateTask(dir, task) : task));
		writeFileAtomic(planPath, `${JSON.stringify(plan, null, 2)}\n`);
		// The full row is live again: the month file's copy goes (two places would make restore refuse). After plan.json holds it, under the caller's plan lock.
		const hydrated = plan.tasks.filter((task) => sentBack.includes(task.id) && task.archived === undefined).map((task) => task.id);
		if (hydrated.length) removeFromBoardArchive(dir, hydrated);
		return;
	}
	writeFileAtomic(planPath, `${JSON.stringify(plan, null, 2)}\n`);
}

export function findTask(plan: PlanManifest, id: string): ManifestTask | undefined {
	return (plan.tasks ?? []).find((task) => task.id === id);
}

export const computeReady = (plan: PlanManifest): ManifestTask[] => readyTasks(plan.tasks ?? []);

/** Task count per status: every status of STATUS_VALUES (0 when none), and any other status a task holds. */
export function summarize(plan: PlanManifest): Partial<Record<string, number>> {
	// Counted in a Map: a status a file holds is only a key, never an Object.prototype member (`constructor` counts as itself).
	const counts = new Map<string, number>(STATUS_VALUES.map((status) => [status, 0]));
	for (const task of plan.tasks ?? []) counts.set(task.status, (counts.get(task.status) ?? 0) + 1);
	return Object.fromEntries(counts);
}

// --- state.json (the dashboard's live view) -----------------------------

/** state.json, or null when it holds no object (JSON null, a number, a list): plan.ts treats that exactly like a missing state.json. */
export function loadState(statePath: string): StateFile | null {
	const parsed: unknown = JSON.parse(readFileSync(statePath, 'utf8'));
	// state.json is written by plan.ts and by the main session following specs/core/data-and-inbox.md; the code that reads a list checks it is there.
	return jsonObject(parsed) ? (parsed as StateFile) : null;
}

export function saveState(statePath: string, state: StateFile): void {
	writeFileAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`);
}

// Mirrors one plan.json task onto state.json's tasks array (coordinator-owned
// file the dashboard server watches). Preserves state.json's own `order` field
// when the row already exists; `set` is the only plan.ts command that calls this.
export function syncStateTask(state: StateFile, task: ManifestTask): StateFile {
	state.tasks = state.tasks ?? [];
	const idx = state.tasks.findIndex((entry) => entry.id === task.id);
	const now = new Date().toISOString();
	const { archived: archivedMark, ...kept } = idx >= 0 ? (state.tasks[idx] ?? { id: task.id, status: 'pending' as const }) : { id: task.id, status: 'pending' as const, archived: undefined };
	// A task that left done is no longer a short archived row (its note comes from the outcome plan.ts just set).
	const existing: Partial<StateTask> = toStateStatus(task.status) === 'done' && archivedMark !== undefined ? { ...kept, archived: archivedMark } : kept;
	const entry: StateTask = {
		...existing,
		id: task.id,
		phase: task.phase,
		title: task.title,
		owner: task.owner,
		status: toStateStatus(task.status),
		note: task.outcome ?? existing.note ?? '',
		agent: task.agent,
		agent_kind: task.agent_kind,
		updatedAt: now,
	};
	if (idx >= 0) state.tasks[idx] = entry;
	else state.tasks.push(entry);
	return state;
}

// --- append-only history (.agents/reviews/plan-state/history.jsonl) ----

export function appendHistory(historyPath: string, record: Record<string, unknown>): void {
	// The first append of a new month moves the file to history/YYYY-MM.jsonl (storage/log-roll.ts).
	appendLogLine(historyPath, JSON.stringify(record));
}

// --- verify log (plans/<id>/verify-log.md, or the file named by plan-meta.json verifyLogFile) ---

export function appendVerifyLogRow(logPath: string, { date, task, iteration, verdict, notes }: { date: string; task: string; iteration: string; verdict: string; notes: string }): void {
	let prefix = '';
	if (existsSync(logPath)) {
		const content = readFileSync(logPath, 'utf8');
		if (content.length > 0 && !content.endsWith('\n')) prefix = '\n';
	} else {
		mkdirSync(path.dirname(logPath), { recursive: true });
	}
	const row = `${prefix}| ${date} | ${task} | ${iteration} | ${verdict} | ${notes} |\n`;
	appendFileSync(logPath, row);
}

// --- plan markdown (task table row + Progress Log line) -----------------

function stripParenStatus(text: string): string {
	return text.replace(/\s*\(status:[^)]*\)\s*$/, '');
}

function appendParenStatus(text: string, status: string): string {
	return `${stripParenStatus(text).trimEnd()} (status: ${status})`;
}

function stripBoldStatus(text: string): string {
	return text.replace(/\s*—\s*\*\*status:[^*]*\*\*\s*$/, '');
}

function appendBoldStatus(text: string, status: string): string {
	return `${stripBoldStatus(text).trimEnd()} — **status: ${status}**`;
}

// Best-effort: the plan's Phase 0 / wave A tables and wave B / C bullet lists use
// different shapes, so each gets its own matcher. Phase 4 and Phase 5 are prose
// paragraphs with no row to update -- the Progress Log line is still appended.
function updateTaskTableRow(lines: readonly string[], taskId: string, status: string): { lines: string[]; updated: boolean } {
	const phase0 = /^0-(\d+)$/.exec(taskId);
	const waveA = /^1-A(\d+)$/.exec(taskId);
	const waveB = /^2-B(\d+)$/.exec(taskId);
	const waveC = /^3-C(\d+)$/.exec(taskId);

	let updated = false;
	const next = lines.map((line) => {
		if (updated) return line;
		if (phase0) {
			const re = new RegExp(`^(\\|\\s*0\\.${phase0[1]}\\s*\\|.*\\|)([^|]*)\\|\\s*$`);
			const m = re.exec(line);
			if (!m) return line;
			updated = true;
			return `${m[1]}${appendParenStatus(m[2] ?? '', status)} |`;
		}
		if (waveA) {
			const re = new RegExp(`^(\\|\\s*A${waveA[1]}\\b[^|]*\\|.*\\|)([^|]*)\\|\\s*$`);
			const m = re.exec(line);
			if (!m) return line;
			updated = true;
			return `${m[1]}${appendParenStatus(m[2] ?? '', status)} |`;
		}
		if (waveB) {
			const re = new RegExp(`^- \\*\\*B${waveB[1]}:\\*\\*.*$`);
			if (!re.test(line)) return line;
			updated = true;
			return appendBoldStatus(line, status);
		}
		if (waveC) {
			const re = new RegExp(`^- \\*\\*C${waveC[1]}:\\*\\*.*$`);
			if (!re.test(line)) return line;
			updated = true;
			return appendBoldStatus(line, status);
		}
		return line;
	});
	return { lines: next, updated };
}

export function appendProgressLogLine(lines: readonly string[], dateStamp: string, logLine: string): string[] {
	const headingIndex = lines.findIndex((line) => line.trim() === `### ${dateStamp}`);
	if (headingIndex === -1) {
		const next = [...lines];
		if (next.length > 0 && next[next.length - 1]?.trim() !== '') next.push('');
		next.push(`### ${dateStamp}`, '', logLine);
		return next;
	}
	let sectionEnd = headingIndex + 1;
	while (sectionEnd < lines.length && !/^#{2,3}\s/.test(lines[sectionEnd] ?? '')) sectionEnd += 1;
	const next = [...lines];
	next.splice(sectionEnd, 0, logLine);
	return next;
}

// Idempotent-ish: re-running `set` for the same task/status replaces the previous
// status marker on the table row instead of stacking another one, but always adds
// a new Progress Log line (the log is meant to be a history, not a single cell).
export function updatePlanMarkdown(planMdPath: string, task: ManifestTask, nowIso: string): { tableUpdated: boolean; logAppended: boolean } {
	if (!existsSync(planMdPath)) return { tableUpdated: false, logAppended: false };
	const original = readFileSync(planMdPath, 'utf8');
	const { lines: afterTable, updated: tableUpdated } = updateTaskTableRow(original.split('\n'), task.id, task.status);
	const dateStamp = nowIso.slice(0, 10);
	const logLine = `- [plan.ts] ${task.id} ${task.title} -> ${task.status}. ${task.outcome ?? ''}`.trimEnd();
	const afterLog = appendProgressLogLine(afterTable, dateStamp, logLine);
	writeFileAtomic(planMdPath, afterLog.join('\n'));
	return { tableUpdated, logAppended: true };
}

// --- dashboard doc (<plans dir>/<id>/docs/plan-status.md) --------------
// Plain markdown, picked up by apps/server/server.ts's existing read-only docs channel
// (files under docs/ matching /^[A-Za-z0-9._-]+\.md$/) -- no new server route.

function escapeCell(value: unknown): string {
	return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Tasks by wave (`Wave <w>`) or else phase, in first-seen order. A task with neither is grouped under undefined. */
function groupTasks(tasks: readonly ManifestTask[]): { label: string | undefined; tasks: ManifestTask[] }[] {
	const groups = new Map<string | undefined, ManifestTask[]>();
	for (const task of tasks) {
		const label = task.wave ? `Wave ${task.wave}` : task.phase;
		const group = groups.get(label);
		if (group) group.push(task);
		else groups.set(label, [task]);
	}
	return [...groups.entries()].map(([label, groupTasksList]) => ({ label, tasks: groupTasksList }));
}

export function renderPlanMarkdown(plan: PlanManifest, planId: string, wildcards: ManifestTask[] = []): string {
	const counts = summarize(plan);
	const readyIds = new Set(computeReady(plan).map((task) => task.id));
	const lines = [
		'# Plan status',
		'',
		`Generated by \`${cliCommand('plan', planId)}\` (refreshed on every \`set\`/\`log\`). Source of truth: plan.json in this plan's own folder. Do not hand-edit this file -- the next write overwrites it.`,
		'',
		`Ready: ${readyIds.size} | Running: ${counts.running} | Needs rerun: ${counts['needs-rerun']} | Blocked: ${counts.blocked} | Done: ${counts.done} / ${(plan.tasks ?? []).length}`,
		'',
	];
	const groups = groupTasks(plan.tasks ?? []);
	// Wildcard tasks (not bound to one plan) that apply to this plan get their own section.
	if (wildcards.length) groups.push({ label: 'Wildcard tasks', tasks: wildcards });
	for (const group of groups) {
		lines.push(`## ${group.label}`, '', '| Task | Title | Owner | Status | Ready | Evidence |', '| --- | --- | --- | --- | --- | --- |');
		for (const task of group.tasks) {
			const readyMark = readyIds.has(task.id) ? 'ready' : '-';
			lines.push(`| ${task.id} | ${escapeCell(task.title)} | ${escapeCell(task.owner)} | ${task.status} | ${readyMark} | \`${escapeCell(task.evidence ?? '-')}\` |`);
		}
		lines.push('');
	}
	return lines.join('\n');
}

export function writePlanStatusDoc(dashboardDir: string, planId: string, plan: PlanManifest, wildcards: ManifestTask[] = []): void {
	const docsDir = path.join(dashboardDir, 'docs');
	mkdirSync(docsDir, { recursive: true });
	writeFileAtomic(path.join(docsDir, 'plan-status.md'), renderPlanMarkdown(plan, planId, wildcards));
}
