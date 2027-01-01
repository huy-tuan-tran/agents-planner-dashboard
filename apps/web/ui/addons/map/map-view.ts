// The project page's Map tab as plain decisions, with no DOM: one lane per plan (a sub plan right after its root plan) and one for the
// project's own tasks, each lane's tasks as chips grouped by phase. ProjectMapTab.svelte renders what this returns.

import type { PlanStatus } from '@agent-planner/core/types/plans.ts';
import type { ProjectMapPlan, ProjectMapTask, Task } from '../../lib/types.ts';
import { taskHash } from '../../tabs/tab-route.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import { planHref } from '../../lib/links.ts';

/** What colors a chip: a status pill's own look (style.css `.pill[data-status]`), plus draft. */
export type ChipLook = 'done' | 'running' | 'waiting-user' | 'needs-rerun' | 'ready' | 'pending' | 'blocked' | 'draft' | 'rejected';

const LOOKS: readonly ChipLook[] = ['done', 'running', 'waiting-user', 'needs-rerun', 'ready', 'pending', 'blocked', 'draft'];

/** The legend: each look with the words the board uses. */
export const LEGEND: readonly { look: ChipLook; label: string }[] = [
	{ look: 'done', label: 'Done' },
	{ look: 'running', label: 'Running' },
	{ look: 'waiting-user', label: 'Waiting on you' },
	{ look: 'needs-rerun', label: 'Needs rerun' },
	{ look: 'ready', label: 'Ready' },
	{ look: 'pending', label: 'Pending' },
	{ look: 'blocked', label: 'Blocked' },
	{ look: 'draft', label: 'Draft' },
	{ look: 'rejected', label: 'Rejected' },
];

/** The marks a chip carries: a verify task (V) and an improvement task (I), with what they say on hover. */
export const MARKS = { verify: { text: 'V', label: 'verify task' }, improvement: { text: 'I', label: 'improvement task' } } as const;

type MapTaskLike = Pick<ProjectMapTask, 'id' | 'status' | 'kind' | 'manifestStatus' | 'improvementState'> & { title?: string; phase?: string };

/** state.json folds needs-rerun into running and ready into pending: the manifest status brings them back, only on those two. */
export function chipLook(task: Pick<MapTaskLike, 'status' | 'manifestStatus' | 'improvementState'>): ChipLook {
	if (task.status !== 'done' && (task.improvementState === 'rejected' || task.improvementState === 'withdrawn')) return 'rejected';
	// Approved by the user and waiting for the main session to start it: nothing waits on the user any more.
	if (task.improvementState === 'approved' && task.status === 'waiting-user') return 'pending';
	if (task.manifestStatus === 'needs-rerun' && task.status === 'running') return 'needs-rerun';
	if (task.manifestStatus === 'ready' && task.status === 'pending') return 'ready';
	return LOOKS.find((look) => look === task.status) ?? 'pending';
}

export interface MapChip {
	id: string;
	/** The chip's text: the task id; the title is only the tooltip and the accessible label. */
	text: string;
	label: string;
	look: ChipLook;
	mark: keyof typeof MARKS | null;
	href: string;
}

export interface MapPhase {
	/** '' for tasks with no phase. */
	name: string;
	chips: MapChip[];
}

export interface MapLane {
	key: string;
	title: string;
	/** A plan's page; null on the project's own lane. */
	href: string | null;
	kind: 'plan' | 'project';
	/** The root plan's title a sub plan belongs to, or ''. */
	subOf: string;
	statusText: string;
	progress: string;
	/** A done plan: the lane is drawn quieter. */
	quiet: boolean;
	phases: MapPhase[];
	/** "+12 more tasks not shown", or ''. */
	more: string;
}

const STATUS_TEXT: Record<PlanStatus, string> = { active: 'Active', draft: 'Draft', done: 'Done' };
const LOOK_LABEL = new Map(LEGEND.map((entry) => [entry.look, entry.label]));

function chipOf(task: MapTaskLike, href: string): MapChip {
	const look = chipLook(task);
	const id = String(task.id);
	const mark = task.kind ?? null;
	const title = task.title || id;
	const label = `${id}: ${title} (${LOOK_LABEL.get(look) ?? look}${mark ? `, ${MARKS[mark].label}` : ''})`;
	return { id, text: id, label, look, mark, href };
}

/** Phases in the page's phase order, any other phase after them in the order first met, tasks with no phase last; each phase keeps task order. */
export function groupByPhase(tasks: readonly MapTaskLike[], phaseOrder: readonly string[], hrefOf: (task: MapTaskLike) => string): MapPhase[] {
	const groups = new Map<string, MapChip[]>();
	for (const task of tasks) {
		const name = task.phase ?? '';
		groups.set(name, [...(groups.get(name) ?? []), chipOf(task, hrefOf(task))]);
	}
	const rank = (name: string): number => {
		if (name === '') return Number.MAX_SAFE_INTEGER;
		const at = phaseOrder.indexOf(name);
		return at === -1 ? phaseOrder.length : at;
	};
	return [...groups.entries()].map(([name, chips]) => ({ name, chips })).sort((a, b) => rank(a.name) - rank(b.name));
}

const timeMs = (iso: string | undefined): number => {
	const ms = iso ? Date.parse(iso) : Number.NaN;
	return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
};

/** The time a task's status says when it happened (finished, started, waiting since); -Infinity when none is on record. */
export const taskActivity = (task: Pick<MapTaskLike, 'status'> & { at?: string }): number =>
	task.status === 'done' || task.status === 'running' || task.status === 'waiting-user' ? timeMs(task.at) : Number.NEGATIVE_INFINITY;

/** A plan's most recent activity: the latest of its start, its done time (when done) and its tasks' times; -Infinity when none is known. */
export const planActivity = (plan: Pick<ProjectMapPlan, 'status' | 'startedAt' | 'doneAt' | 'tasks'>): number =>
	Math.max(timeMs(plan.startedAt), plan.status === 'done' ? timeMs(plan.doneAt) : Number.NEGATIVE_INFINITY, ...plan.tasks.map(taskActivity));

/**
 * The plans newest first from the top, each root followed by its sub plans (also newest first): a root counts its sub plans' activity too,
 * so a plan with a fresh sub plan rises with it. Ties and plans with no time on record keep the given order (the server's), after the timed ones.
 */
export function orderPlans<T extends Pick<ProjectMapPlan, 'id' | 'status' | 'startedAt' | 'doneAt' | 'tasks' | 'parent'>>(plans: readonly T[]): T[] {
	const ids = new Set(plans.map((plan) => plan.id));
	const isSub = (plan: T): boolean => plan.parent !== undefined && plan.parent !== null && ids.has(plan.parent) && plan.parent !== plan.id;
	const subsOf = (plan: T): T[] => plans.filter((one) => isSub(one) && one.parent === plan.id);
	const group = (plan: T, seen: readonly string[] = []): number =>
		seen.includes(plan.id) ? Number.NEGATIVE_INFINITY : Math.max(planActivity(plan), ...subsOf(plan).map((sub) => group(sub, [...seen, plan.id])));
	const newest = (list: T[]): T[] => list.map((plan, index) => ({ plan, index, at: group(plan) })).sort((a, b) => b.at - a.at || a.index - b.index).map((entry) => entry.plan);
	const out: T[] = [];
	const add = (plan: T, seen: readonly string[]): void => {
		if (seen.includes(plan.id)) return;
		out.push(plan);
		for (const sub of newest(subsOf(plan))) add(sub, [...seen, plan.id]);
	};
	for (const root of newest(plans.filter((plan) => !isSub(plan)))) add(root, []);
	return out;
}

/** Newest first; tasks with no time keep their order after the timed ones (the sort is stable). */
const newestFirst = <T extends { at?: string; status: MapTaskLike['status'] }>(tasks: readonly T[]): T[] => [...tasks].sort((a, b) => taskActivity(b) - taskActivity(a) || 0);

const progressOf = (tasks: readonly Pick<MapTaskLike, 'status'>[]): string => {
	const counted = tasks.filter((task) => task.status !== 'draft');
	return `${counted.filter((task) => task.status === 'done').length} / ${counted.length}`;
};

/**
 * The lanes: the plans in `orderPlans` order (newest first, a sub plan's lane under its root plan's), each lane's tasks newest first inside their phase, then the project's own tasks (when it has any). A plan page has no task deep link, so a
 * plan's chip opens the plan page; a project task opens its dialog on the Tasks tab (#tasks/<id>).
 */
export function mapLanes(plans: readonly ProjectMapPlan[], projectTasks: readonly Task[], phaseOrder: readonly string[]): MapLane[] {
	const titles = new Map(plans.map((plan) => [plan.id, plan.title]));
	const lanes: MapLane[] = orderPlans(plans).map((plan) => ({
		key: `plan:${plan.id}`,
		title: plan.title || plan.id,
		href: planHref(plan.id),
		kind: 'plan',
		subOf: plan.parent ? (titles.get(plan.parent) ?? plan.parent) : '',
		statusText: STATUS_TEXT[plan.status] ?? plan.status,
		progress: progressOf(plan.tasks),
		quiet: plan.status === 'done',
		phases: groupByPhase(newestFirst(plan.tasks), phaseOrder, () => planHref(plan.id)),
		more: plan.more > 0 ? `+${plural(plan.more, 'more task')} not shown` : '',
	}));
	if (projectTasks.length) {
		lanes.push({
			key: 'project',
			title: 'Project tasks',
			href: null,
			kind: 'project',
			subOf: '',
			statusText: '',
			progress: progressOf(projectTasks),
			quiet: false,
			phases: groupByPhase(projectTasks, phaseOrder, (task) => taskHash(String(task.id))),
			more: '',
		});
	}
	return lanes;
}
