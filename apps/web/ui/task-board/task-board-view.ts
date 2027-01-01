// What the Task board and the task dialog show, decided without the DOM or the page's state: the tasks split into board and drafts, the
// status pills, the phase groups and each row's words, the comments that belong to no task, and the detail of one task.
// TaskBoard.svelte and TaskDialog.svelte read these.

import type { Comment } from '@agent-planner/core/types/comments.ts';
import { formatClock, subplanLabel, workerLabel, workerTitle } from '../lib/format.ts';
import type { ListedDoc, Task } from '../lib/types.ts';
import { type GatePillView, gatePills, verifyChip } from './verify-view.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import { planHref } from '../lib/links.ts';

/** A task's comments are addressed `state:tasks:<id>` (the server validates it). */
export const taskTarget = (id: string): string => `state:tasks:${id}`;
/** Ties a task's comment button to its composer. */
export const taskKey = (id: string): string => `task:${id}`;

/** The words the page uses for statuses and the order of its phases (`STATUS_LABEL` and `PHASE_ORDER` in ui/lib/state.svelte.ts). */
export interface BoardLabels {
	status: Readonly<Record<string, string>>;
	phaseOrder: readonly string[];
}

/** A status as the page words it: its label, else the status itself, else "Unknown". Only the labels' own keys count (`constructor` is not one). */
export function statusText(labels: BoardLabels, status: string | undefined): string {
	const label = status !== undefined && Object.hasOwn(labels.status, status) ? labels.status[status] : undefined;
	return label || status || 'Unknown';
}

/** The tasks the board lists (everything but drafts) and the drafts above them, each in the order the snapshot gave. */
export function splitTasks(tasks: readonly Task[]): { board: Task[]; drafts: Task[] } {
	return { board: tasks.filter((task) => task.status !== 'draft'), drafts: tasks.filter((task) => task.status === 'draft') };
}

// --- status pills ------------------------------------------------------------------

/** The statuses that still have work in the board's header, in this order: done is not "left", and ready counts as pending. */
export const TASK_PILL_ORDER: readonly string[] = ['running', 'waiting-user', 'blocked', 'pending'];

export interface TaskPill {
	status: string;
	count: number;
	text: string;
	title: string;
}

/** Where a click on a pill last landed: the task it showed (0 based) out of `total` tasks of that status. */
export interface JumpMark {
	cursor: number;
	total: number;
}

/** One pill per status that still has tasks; once a pill was clicked its title says which task it showed (until the count changes). */
export function taskPills(board: readonly Task[], labels: BoardLabels, jumped: Readonly<Record<string, JumpMark | undefined>> = {}): TaskPill[] {
	const pills: TaskPill[] = [];
	for (const status of TASK_PILL_ORDER) {
		const count = board.filter((task) => (improvementLook(task)?.status ?? task.status) === status).length;
		if (count === 0) continue;
		const label = statusText(labels, status);
		const mark = Object.hasOwn(jumped, status) ? jumped[status] : undefined;
		const title = mark?.total === count ? `${mark.cursor + 1} of ${count} ${label}: click for the next` : `${plural(count, `${label} task`)}: click to jump to one (click again for the next)`;
		pills.push({ status, count, text: `${label} ${count}`, title });
	}
	return pills;
}

/** The next task of a status a click jumps to: after the last jump (or the first), wrapping round; null when there is none. */
export function nextJump(previous: number | undefined, total: number): number | null {
	return total === 0 ? null : ((previous ?? -1) + 1) % total;
}

// --- the board ---------------------------------------------------------------------

export interface TaskRowView {
	task: Task;
	id: string;
	status: string;
	pillText: string;
	title: string;
	ariaLabel: string;
	note: string;
	owner: string;
	worker: { text: string; title: string } | null;
	subplan: { href: string; title: string; text: string } | null;
	updated: string;
	/** A verify task's chip, or null. */
	verifyChip: string | null;
	/** The comment button's place and key. */
	target: string;
	key: string;
	quote: string;
}

/** A task whose improvement ticket the user rejected (or its proposer withdrew) and that is not done. */
export const rejectedImprovement = (task: Pick<Task, 'status' | 'improvementState'>): boolean => task.status !== 'done' && (task.improvementState === 'rejected' || task.improvementState === 'withdrawn');

/**
 * How an improvement task shows, from its ticket: rejected (draft look) once the user rejected it, approved (pending look) while it waits for
 * the main session to start it. Its stored status stays `waiting-user` in both cases, but the user has nothing left to decide.
 */
export function improvementLook(task: Pick<Task, 'status' | 'improvementState'>): { status: string; text: string } | null {
	if (rejectedImprovement(task)) return { status: 'draft', text: 'Rejected' };
	if (task.improvementState === 'approved' && task.status === 'waiting-user') return { status: 'pending', text: 'Approved' };
	return null;
}

export function taskRow(task: Task, labels: BoardLabels): TaskRowView {
	return {
		task,
		id: task.id,
		status: improvementLook(task)?.status ?? (task.status || 'pending'),
		pillText: improvementLook(task)?.text ?? statusText(labels, task.status),
		title: task.title || task.id || 'Untitled task',
		ariaLabel: `Open task ${task.title || task.id}`,
		note: task.note ?? '',
		owner: task.owner ?? '',
		worker: task.agent ? { text: workerLabel(task), title: workerTitle(task) } : null,
		subplan: task.subplan ? { href: planHref(task.subplan.id), title: `Open the sub plan "${task.subplan.title}"`, text: subplanLabel(task.subplan) } : null,
		updated: task.updatedAt ? formatClock(task.updatedAt) : '',
		verifyChip: verifyChip(task),
		target: taskTarget(task.id),
		key: taskKey(task.id),
		quote: task.title || String(task.id),
	};
}

export interface PhaseGroup {
	phase: string;
	/** "Phase 5 (2/4 done)" when the board has more than one phase or every task is done, else the phase alone. */
	title: string;
	/** Every task is done: the group shows as one line and opens on a click. */
	folded: boolean;
	/** Every task of the group, open work first. */
	rows: TaskRowView[];
	/** The rows not done: a group with open work shows these, then its done rows behind `doneFold`. */
	openRows: TaskRowView[];
	/** The done rows of a group that still has open work, folded behind one line; empty when the group is folded whole or has none. */
	doneRows: TaskRowView[];
	/** The one line over `doneRows` ("42 done"), or null when there are none. */
	doneFold: string | null;
}

/** The statuses of a task someone works on or that waits for something: they lead the board. */
export const ACTIVE_STATUSES: readonly string[] = ['running', 'waiting-user', 'blocked', 'needs-rerun'];

/** 0 for a running or waiting task, 1 for other open work, 2 for done; read from how the task shows (an approved ticket is pending). */
function taskRank(task: Task): number {
	const status = improvementLook(task)?.status ?? task.status;
	if (status === 'done') return 2;
	return ACTIVE_STATUSES.includes(status ?? '') ? 0 : 1;
}

/**
 * The board's tasks by phase, open work first: groups with a running or waiting task, then groups with other open tasks, then the groups
 * whose tasks are all done (folded); inside each rank known phases in their order, then the rest by name; a task without one is "Unphased".
 * In a group, running and waiting tasks come first, each part by `order`.
 */
export function phaseGroups(board: readonly Task[], labels: BoardLabels): PhaseGroup[] {
	const byPhase = new Map<string, Task[]>();
	for (const task of board) {
		const phase = task.phase || 'Unphased';
		const group = byPhase.get(phase);
		if (group) group.push(task);
		else byPhase.set(phase, [task]);
	}
	const groupRank = (phase: string): number => Math.min(...(byPhase.get(phase) ?? []).map(taskRank));
	const phases = [...byPhase.keys()].sort((a, b) => {
		const rank = groupRank(a) - groupRank(b);
		if (rank !== 0) return rank;
		const ia = labels.phaseOrder.indexOf(a);
		const ib = labels.phaseOrder.indexOf(b);
		if (ia === -1 && ib === -1) return a.localeCompare(b);
		if (ia === -1) return 1;
		if (ib === -1) return -1;
		return ia - ib;
	});
	return phases.map((phase) => {
		const tasks = (byPhase.get(phase) ?? []).slice().sort((a, b) => Math.min(taskRank(a), 1) - Math.min(taskRank(b), 1) || (a.order ?? 0) - (b.order ?? 0));
		const done = tasks.filter((task) => task.status === 'done').length;
		const folded = done === tasks.length;
		const rows = tasks.map((task) => taskRow(task, labels));
		const isDone = (row: TaskRowView): boolean => row.task.status === 'done';
		const doneRows = folded ? [] : rows.filter(isDone);
		return { phase, title: phases.length > 1 || folded ? `${phase} (${done}/${tasks.length} done)` : phase, folded, rows, openRows: folded ? rows : rows.filter((row) => !isDone(row)), doneRows, doneFold: doneRows.length ? `${doneRows.length} done` : null };
	});
}

/** The comments of each board task (by task id), and the ones that belong to none of them (their task was removed, or is a draft). */
export function commentsByTask(comments: readonly Comment[], board: readonly Task[]): { byTask: Map<string, Comment[]>; orphans: Comment[] } {
	const byTask = new Map<string, Comment[]>(board.map((task) => [task.id, []]));
	const orphans: Comment[] = [];
	for (const comment of comments) {
		const own = board.find((task) => taskTarget(task.id) === comment.doc);
		if (own) byTask.get(own.id)?.push(comment);
		else orphans.push(comment);
	}
	return { byTask, orphans };
}

export interface DraftRowView {
	id: string;
	title: string;
	ariaLabel: string;
}

export const draftRow = (task: Task): DraftRowView => ({ id: task.id, title: task.title ?? '', ariaLabel: `Open draft task ${task.title}` });

// --- the dialog ---------------------------------------------------------------------

/** The dialog's heading: the task's title while the task is in the snapshot, else what the comment button quoted, else its target. */
export const dialogTitle = (task: Task | undefined, info: { quote: string; target: string }): string => task?.title || info.quote || info.target;

export interface TaskDetailView {
	status: string;
	statusText: string;
	id: string;
	/** "Phase 5 · MAIN · agent x · updated ...", the head line's small print. */
	facts: string;
	subplan: { href: string; title: string; after: string } | null;
	note: string;
	outcome: string;
	evidence: string;
	gates: string[];
	/** A verify task's last round, one pill per gate. */
	gatePills: GatePillView[];
	/** A dependency (or dependent) that is a task of the plan links to it; any other id is shown as it is. */
	dependsOn: { id: string; label: string | null }[];
	requiredBy: { id: string; label: string }[];
	docs: { href: string; text: string }[];
	paths: string[];
	spec: string;
}

export interface DetailContext {
	planId: string;
	docs: readonly ListedDoc[];
	/** The doc's key in a `#docs/<key>` link (`docKey` in ui/lib/links.ts). */
	docKey: (doc: ListedDoc) => string;
}

/** What the dialog says about one task: its facts, text, gates, links to the tasks it depends on and the ones that depend on it, docs, paths and spec. */
export function taskDetail(task: Task, tasks: readonly Task[], labels: BoardLabels, { planId, docs, docKey }: DetailContext): TaskDetailView {
	const byId = new Map(tasks.map((entry) => [String(entry.id), entry]));
	const facts = [task.phase, task.owner, workerLabel(task), task.updatedAt ? `updated ${formatClock(task.updatedAt)}` : '', task.verified ? 'verified by the coordinator' : '', task.verifiedBy ? `verified by ${task.verifiedBy}` : ''].filter(Boolean);
	const sub = task.subplan;
	return {
		status: improvementLook(task)?.status ?? (task.status || 'pending'),
		statusText: improvementLook(task)?.text ?? statusText(labels, task.status),
		id: String(task.id),
		facts: facts.join(' · '),
		subplan: sub ? { href: planHref(sub.id), title: sub.title, after: ` ${subplanLabel(sub)}${sub.closedBy ? ` (ended with ${sub.closedBy.task})` : sub.keptBy ? ' (kept open on purpose)' : ''}` } : null,
		note: task.note ?? '',
		outcome: task.outcome ?? '',
		evidence: task.evidence ?? '',
		gates: task.gates ?? [],
		gatePills: gatePills(task),
		dependsOn: (task.dependsOn ?? []).map((id) => {
			const target = byId.get(String(id));
			return { id: String(id), label: target ? `${id}: ${target.title || id}` : null };
		}),
		requiredBy: tasks.filter((entry) => (entry.dependsOn ?? []).includes(String(task.id))).map((entry) => ({ id: String(entry.id), label: `${entry.id}: ${entry.title || entry.id}` })),
		// Docs that follow this task (docs.ts add --task): each opens on the Docs tab's detail page.
		docs: docs.filter((doc) => doc.target === 'task' && doc.task === `${planId}:${task.id}`).map((doc) => ({ href: `#docs/${encodeURIComponent(docKey(doc))}`, text: `${doc.title} (${doc.kind})` })),
		paths: task.paths ?? [],
		spec: task.spec ?? '',
	};
}
