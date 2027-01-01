// Plan scope and selectors: strict and wildcard tasks, and the selectors that name them (specs/core/plans-and-sessions.md, "Strict vs wildcard
// tasks, and glob selectors"). A glob is matched against the whole id, case sensitive, so `5-*` never reaches into `15-1`.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { listPlanIds, planPaths } from '@agent-planner/core/storage/plans.ts';
import { writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';

export const WILDCARD_FILE = 'wildcard-tasks.json';
export const WILDCARD_PLAN = 'wildcard';
export const WILDCARD_PHASE = 'Wildcard';

/** One scope's tasks: a plan's plan.json, or the wildcard tasks file. */
export interface TaskList {
	tasks: ManifestTask[];
}

/** Every plan's tasks by plan id, and the wildcard tasks. */
export interface Workspace {
	plans: Map<string, TaskList>;
	wildcards: TaskList;
}

/** A task as a selector names it: its plan id (or 'wildcard') and its id. */
export interface TaskMatch {
	plan: string;
	id: string;
}

/** A task a selector can see, with its plan id (or 'wildcard'). */
export interface Candidate {
	plan: string;
	task: ManifestTask;
}

export const isGlob = (text: string): boolean => /[*?]/.test(text);

export function globToRegExp(glob: string): RegExp {
	const source = [...glob].map((char) => (char === '*' ? '.*' : char === '?' ? '.' : char.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
	return new RegExp(`^${source}$`); // case sensitive, whole id
}

/** 'alpha:5-9' -> { plan: 'alpha', id: '5-9' }; 'wildcard:x' -> { plan: 'wildcard', id: 'x' }; '5-9' -> { plan: null, id: '5-9' } */
export function parseRef(ref: string): { plan: string | null; id: string } {
	const colon = ref.indexOf(':');
	return colon === -1 ? { plan: null, id: ref } : { plan: ref.slice(0, colon), id: ref.slice(colon + 1) };
}

// --- wildcard tasks file ----------------------------------------------------------------

export const wildcardPath = (base: string): string => path.join(base, WILDCARD_FILE);

export function loadWildcards(base: string): TaskList {
	try {
		// Written by saveWildcards only (an object whose tasks plan.ts validated); only the list itself is checked here.
		const doc = JSON.parse(readFileSync(wildcardPath(base), 'utf8')) as { tasks?: unknown };
		return { tasks: Array.isArray(doc.tasks) ? (doc.tasks as ManifestTask[]) : [] };
	} catch {
		return { tasks: [] };
	}
}

export function saveWildcards(base: string, doc: TaskList): void {
	writeFileAtomic(wildcardPath(base), `${JSON.stringify({ tasks: doc.tasks }, null, 2)}\n`);
}

export const appliesTo = (task: Pick<ManifestTask, 'applies_to'>, planId: string): boolean => (task.applies_to ?? ['*']).includes('*') || (task.applies_to ?? []).includes(planId);

// --- the workspace: every plan's tasks plus the wildcard tasks --------------------------------

export function planIds(base: string): string[] {
	return listPlanIds(base);
}

export function loadWorkspace(base: string): Workspace {
	const plans = new Map<string, TaskList>();
	for (const id of planIds(base)) {
		try {
			// plan.json is written by plan.ts (an object whose tasks it validated); only the list itself is checked here.
			const doc = JSON.parse(readFileSync(path.join(planPaths(base, id).root, 'plan.json'), 'utf8')) as { tasks?: unknown };
			plans.set(id, { tasks: Array.isArray(doc.tasks) ? (doc.tasks as ManifestTask[]) : [] });
		} catch {
			plans.set(id, { tasks: [] });
		}
	}
	return { plans, wildcards: loadWildcards(base) };
}

/** Every task a selector can see: [{ plan, task }] with plan = plan id or 'wildcard'. */
export function candidates(workspace: Workspace, planPart: string): Candidate[] {
	const out: Candidate[] = [];
	const wanted = (name: string) => (planPart === '*' ? true : isGlob(planPart) ? globToRegExp(planPart).test(name) : planPart === name);
	for (const [id, doc] of workspace.plans) if (wanted(id)) for (const task of doc.tasks) out.push({ plan: id, task });
	if (planPart === '*' || planPart === WILDCARD_PLAN || (isGlob(planPart) && globToRegExp(planPart).test(WILDCARD_PLAN))) for (const task of workspace.wildcards.tasks) out.push({ plan: WILDCARD_PLAN, task });
	return out;
}

/** Expands a selector (id or glob, optionally qualified) -> [{ plan, id }]. Unqualified = the active plan. */
export function expandSelector(selector: string, workspace: Workspace, activePlan: string): TaskMatch[] {
	const { plan, id } = parseRef(selector);
	const planPart = plan ?? activePlan;
	const matcher = isGlob(id) ? globToRegExp(id) : null;
	return candidates(workspace, planPart)
		.filter(({ task }) => (matcher ? matcher.test(task.id) : task.id === id))
		.map(({ plan: owner, task }) => ({ plan: owner, id: task.id }));
}

// --- reference validation (the scope rules) --------------------------------------------------

/**
 * Checks the qualified depends_on references of the tasks in `doc` (a plan's task list, or the
 * wildcard list). `owner` is the plan id, or 'wildcard'. Returns error strings.
 */
export function validateScopeRefs({ owner, tasks, workspace, allowCrossPlan }: { owner: string; tasks: readonly ManifestTask[]; workspace: Workspace; allowCrossPlan: boolean }): string[] {
	const errors: string[] = [];
	const exists = (plan: string, id: string) => (plan === WILDCARD_PLAN ? workspace.wildcards.tasks : workspace.plans.get(plan)?.tasks ?? []).some((task) => task.id === id);
	for (const task of tasks) {
		for (const dep of task.depends_on ?? []) {
			const { plan, id } = parseRef(dep);
			if (plan === null) continue; // local ids are checked by validatePlan
			if (plan !== WILDCARD_PLAN && !workspace.plans.has(plan)) {
				errors.push(`task ${task.id}: depends_on "${dep}" names an unknown plan "${plan}"`);
				continue;
			}
			if (!exists(plan, id)) {
				errors.push(`task ${task.id}: unknown depends_on "${dep}"`);
				continue;
			}
			const local = plan === owner;
			if (owner !== WILDCARD_PLAN && !local && !allowCrossPlan) {
				errors.push(`task ${task.id}: strict tasks cannot depend on ${plan === WILDCARD_PLAN ? 'a wildcard task' : `plan ${plan}`} ("${dep}") unless you pass --allow-cross-plan`);
			}
		}
	}
	return errors;
}

/** Dependency cycles across plans and wildcard tasks (nodes are plan:id / wildcard:id). */
export function crossCycles(workspace: Workspace): string[] {
	const key = (plan: string, id: string) => `${plan}:${id}`;
	const edges = new Map<string, string[]>();
	const add = (plan: string, task: ManifestTask, local: string) => {
		const deps = (task.depends_on ?? []).map((dep) => {
			const ref = parseRef(dep);
			return key(ref.plan ?? local, ref.id);
		});
		edges.set(key(plan, task.id), deps);
	};
	for (const [id, doc] of workspace.plans) for (const task of doc.tasks) add(id, task, id);
	for (const task of workspace.wildcards.tasks) add(WILDCARD_PLAN, task, WILDCARD_PLAN);
	const errors: string[] = [];
	const colour = new Map<string, number>();
	const walk = (node: string, trail: string[]): void => {
		if (colour.get(node) === 2) return;
		if (colour.get(node) === 1) {
			errors.push(`dependency cycle across plans: ${[...trail.slice(trail.indexOf(node)), node].join(' -> ')}`);
			return;
		}
		colour.set(node, 1);
		for (const next of edges.get(node) ?? []) if (edges.has(next)) walk(next, [...trail, node]);
		colour.set(node, 2);
	};
	for (const node of edges.keys()) walk(node, []);
	return [...new Set(errors)];
}
