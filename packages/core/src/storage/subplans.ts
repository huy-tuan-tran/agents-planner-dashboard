// Sub plans: a task of one plan can have a whole plan of its own. The link is kept in one place only, the sub plan's plan-meta.json
// (kind "subplan", parent, parentTask; see readPlanMeta), so the parent's plan.json never holds a second copy that could disagree.
// Only the root plan (the one that is nobody's sub plan) has a main session; everything that asks "who is this plan's main session?"
// goes through rootPlanOf. The parent task and the sub plan keep separate statuses: main sets each on its own.
// One level only: a root plan can have sub plans, a sub plan cannot have any (so a task inside a sub plan never gets a sub plan).
// A sub plan also belongs to its root plan's project and never carries a `project` field of its own (projectOf in storage/projects.ts).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ManifestTask, PlanProgress, StateTask, SubplanChoice, SubplanEffects, SubplanLink, SubplanSummary, SubplansByTask, TaskRef } from '../types/plans.ts';
import { objectFields } from './json-fields.ts';
import { listPlanIds, planPaths, readPlanMeta, updatePlanMeta } from './plans.ts';

const readJson = (file: string, fallback: unknown): unknown => {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return fallback;
	}
};

const metaOf = (base: string, id: string) => readPlanMeta(planPaths(base, id).root);

/** Task ids and statuses of a plan, from plan.json. */
export function planTasks(base: string, id: string): ManifestTask[] {
	// plan.json is written by plan.ts, which checks the tasks: only the file's shape and the list are checked here (anything else reads as no tasks).
	const tasks = objectFields(readJson(path.join(planPaths(base, id).root, 'plan.json'), {}))?.tasks;
	return Array.isArray(tasks) ? (tasks as ManifestTask[]) : [];
}

/** The task counts the plan card shows (state.json, drafts apart): { total, done, running }. */
export function progressOf(base: string, id: string): PlanProgress {
	// state.json is written by the main session through plan.ts (task objects): only the file's shape and the list are checked here.
	const listed = objectFields(readJson(path.join(planPaths(base, id).root, 'state.json'), {}))?.tasks;
	const tasks = (Array.isArray(listed) ? (listed as Pick<StateTask, 'status'>[]) : []).filter((task) => task.status !== 'draft');
	return { total: tasks.length, done: tasks.filter((task) => task.status === 'done').length, running: tasks.filter((task) => task.status === 'running').length };
}

/** { plan, task } the plan hangs off, or null when it is a root plan. */
export function parentOf(base: string, id: string): TaskRef | null {
	const meta = metaOf(base, id);
	return meta.parent ? { plan: meta.parent, task: meta.parentTask } : null;
}

/** The root plan: the parent of a sub plan, else the plan itself (also when the parent folder is missing, so nothing points at a ghost). */
export function rootPlanOf(base: string, id: string): string {
	const parent = parentOf(base, id);
	return parent && listPlanIds(base).includes(parent.plan) ? parent.plan : id;
}

/** Every plan: [{ id, parent, parentTask }] for the plans that are sub plans. */
function links(base: string): { id: string; parent: string; parentTask: string }[] {
	return listPlanIds(base).flatMap((id) => {
		const parent = parentOf(base, id);
		return parent ? [{ id, parent: parent.plan, parentTask: parent.task }] : [];
	});
}

/** The plan and its sub plans: [rootId, ...sub plan ids]. */
export function plansOwnedBy(base: string, rootId: string): string[] {
	return ownedPlansReader(base)(rootId);
}

/** plansOwnedBy for a pass that asks about many plans: the links are read once, here, so keep the answer no longer than the pass. */
export function ownedPlansReader(base: string): (rootId: string) => string[] {
	const subs = new Map<string, string[]>();
	for (const link of links(base)) subs.set(link.parent, [...(subs.get(link.parent) ?? []), link.id]);
	return (rootId) => [rootId, ...(subs.get(rootId) ?? [])];
}

/** Sub plans of one plan by task id: Map<taskId, { id, title, status, done, total, running, closedBy, keptBy }>. */
export function subplansOf(base: string, planId: string): SubplansByTask {
	const out: SubplansByTask = new Map();
	for (const link of links(base)) {
		if (link.parent !== planId || out.has(link.parentTask)) continue;
		const meta = metaOf(base, link.id);
		out.set(link.parentTask, { id: link.id, title: meta.title || link.id, status: meta.status, closedBy: meta.closedBy, keptBy: meta.keptBy, ...progressOf(base, link.id) });
	}
	return out;
}

/** True when the plan is a sub plan, with the root plan's id for the message. */
export function describeLink(base: string, id: string): SubplanLink | null {
	const parent = parentOf(base, id);
	return parent ? { ...parent, root: rootPlanOf(base, id) } : null;
}

/**
 * Can plan `id` be linked to `task` of plan `parent`? Throws the reason. The parent and its task must exist, the task must not have another
 * sub plan, and the tree stays one level deep: the parent cannot be a sub plan itself, and a plan that has sub plans cannot become one. A plan in a
 * project cannot become one either (a sub plan follows its root plan's project).
 */
export function checkLink(base: string, id: string, { plan: parent, task }: TaskRef): void {
	if (!listPlanIds(base).includes(parent)) throw new Error(`unknown parent plan "${parent}"`);
	if (parent === id) throw new Error('a plan cannot be its own sub plan');
	if (parentOf(base, parent)) throw new Error(`"${parent}" is itself a sub plan: only a root plan can have sub plans (one level), so a task inside a sub plan cannot get one`);
	if (plansOwnedBy(base, id).length > 1) throw new Error(`"${id}" has sub plans of its own: a plan with sub plans cannot become a sub plan (one level only)`);
	const project = metaOf(base, id).project;
	if (project) throw new Error(`"${id}" is in project "${project}": a sub plan follows its root plan's project and carries none of its own, take it out first (projects.ts remove ${project} ${id})`);
	if (!planTasks(base, parent).some((entry) => entry.id === task)) throw new Error(`plan "${parent}" has no task "${task}"`);
	const taken = links(base).find((link) => link.parent === parent && link.parentTask === task && link.id !== id);
	if (taken) throw new Error(`task ${parent}:${task} already has the sub plan "${taken.id}": one sub plan per task`);
}

/** Makes a sub plan a plan of its own again (`plans.ts subplan --unlink`, `projects.ts adopt`). -> the link it had, or null when it had none. */
export function unlinkSubplan(base: string, id: string): TaskRef | null {
	const link = parentOf(base, id);
	if (link) updatePlanMeta(planPaths(base, id).root, { kind: undefined, parent: undefined, parentTask: undefined, closedBy: undefined });
	return link;
}

/** Parses "<plan>:<task>". -> { plan, task } or null. */
export function parseTaskRef(text: unknown): TaskRef | null {
	const [, plan, task] = /^([a-z0-9][a-z0-9-]{1,39}):([A-Za-z0-9][A-Za-z0-9._-]{0,39})$/.exec(String(text ?? '')) ?? [];
	return plan && task ? { plan, task } : null;
}

/** The message for registering a main session on a sub plan, or '' when the plan is a root plan (the only kind that has a main session). */
export function subplanMainRefusal(base: string, id: string): string {
	const link = describeLink(base, id);
	return link ? `plan "${id}" is a sub plan of ${link.plan}:${link.task}: it has no main session of its own, the root plan "${link.root}" owns it (register or start the main session for "${link.root}")` : '';
}

const unfinished = (sub: SubplanSummary) => sub.status === 'active' && !(sub.total > 0 && sub.done === sub.total);

/**
 * What a plan edit does to the sub plans under it. `before` / `after` are the plan's tasks around the edit, `removed` the removed ids and
 * `choice` 'close' | 'keep' | undefined (--close-subplan / --keep-subplan). -> { errors, close, keep }: the sub plans to end with their task, the
 * ones to leave open on purpose, and the reasons the edit must be refused. A task that goes done with an unfinished sub plan needs a choice;
 * a task that has a sub plan cannot be removed.
 */
type TaskStatusOnly = Pick<ManifestTask, 'id' | 'status'>;

export function subplanEffects({ subplans, before, after, removed = [], choice }: { subplans: SubplansByTask; before: readonly TaskStatusOnly[]; after: readonly TaskStatusOnly[]; removed?: readonly string[]; choice?: SubplanChoice | undefined }): SubplanEffects {
	const out: SubplanEffects = { errors: [], close: [], keep: [] };
	const was = new Map(before.map((task) => [task.id, task.status]));
	const open: { task: string; sub: SubplanSummary }[] = [];
	for (const task of after) {
		const sub = subplans.get(task.id);
		if (sub && task.status === 'done' && was.get(task.id) !== 'done' && unfinished(sub)) open.push({ task: task.id, sub });
	}
	if (open.length && !choice) {
		const list = open.map(({ task, sub }) => `${task} (sub plan ${sub.id}, ${sub.done}/${sub.total} done)`).join(', ');
		out.errors.push(`${list} still ${open.length === 1 ? 'has' : 'have'} an unfinished sub plan. Say what happens to it: --close-subplan (the sub plan ends with the task) or --keep-subplan (it stays open)`);
	} else if (choice) for (const { task, sub } of open) out[choice].push({ task, sub: sub.id });
	for (const id of removed) {
		const sub = subplans.get(id);
		if (sub) out.errors.push(`task ${id} has the sub plan ${sub.id}: unlink it first (plans.ts subplan ${sub.id} --unlink)`);
	}
	return out;
}
