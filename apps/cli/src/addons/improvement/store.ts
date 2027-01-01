// What `improve.ts` and the improvement gate share: which project a command works on, how a project's plan.json, state.json and tickets are
// read and written, and the one lock plan.ts takes for the same files. A project's task files are written the way plan.ts writes them
// (plan-store.ts), so plan.ts's view of the project stays whole.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { withFileLock, errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { HOME_DIR, projectDir, projectScope } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { improvementsProject, readProject } from '@agent-planner/core/storage/projects.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';
import { type StateFile, appendHistory, loadPlan, loadState, savePlan, saveState } from '../../plan-store.ts';

/** The project a command works on: its data folder, its id and its folder. */
export interface ProjectTarget {
	base: string;
	id: string;
	dir: string;
}

export type ResolvedTarget = { ok: true; target: ProjectTarget } | { ok: false; reason: string };

/**
 * Where proposals from every repo go: DASHBOARD_IMPROVEMENTS_DATA, else the data folder of the repo this code runs from (AGENT_PLANNER_HOME, else
 * where this file lives). An eval session gets its own sandbox here (session.ts), so a proposal it makes can never reach the real one.
 */
export function homeDataDir(env: NodeJS.ProcessEnv = process.env): string {
	if (env.DASHBOARD_IMPROVEMENTS_DATA) return path.resolve(env.DASHBOARD_IMPROVEMENTS_DATA);
	return path.join(path.resolve(env.AGENT_PLANNER_HOME || HOME_DIR), '.agents', 'dashboard');
}

const NO_HOME_PROJECT = (base: string) => `no project in ${base} takes improvements: in that data folder, run  projects.ts improvements <project id> --trace new`;

/** `--project <id>` names a project of `ownBase` (the session's own data folder); without it, the project of `homeBase` that takes improvements. */
export function resolveTarget({ project, ownBase, homeBase }: { project: string | undefined; ownBase: () => string; homeBase: string }): ResolvedTarget {
	const base = project === undefined ? homeBase : ownBase();
	return targetIn(base, project ?? (improvementsProject(base) || ''), project === undefined ? NO_HOME_PROJECT(base) : '');
}

/** A project of `base` by id, or why there is none (`hint` when the id is empty). */
export function targetIn(base: string, id: string, hint = ''): ResolvedTarget {
	if (!id) return { ok: false, reason: hint || 'no project named: pass --project <id>' };
	if (!readProject(base, id)) return { ok: false, reason: `unknown project "${id}" in ${base} (projects.ts list shows them)` };
	return { ok: true, target: { base, id, dir: projectDir(base, id) } };
}

/** The lock plan.ts holds on a project's task files, so a proposal and a plan.ts edit never interleave. */
export const withProjectLock = <T>(target: ProjectTarget, fn: () => T): T => withFileLock(path.join(target.dir, '.plan.lock'), fn);

export const planPath = (target: ProjectTarget): string => path.join(target.dir, 'plan.json');
export const statePath = (target: ProjectTarget): string => path.join(target.dir, 'state.json');
export const historyPath = (target: ProjectTarget): string => path.join(target.dir, 'history.jsonl');

/** The project's plan.json (empty before its first task), or the reason it cannot be read. */
export function readTasks(target: ProjectTarget): { ok: true; plan: PlanManifest; state: StateFile } | { ok: false; reason: string } {
	try {
		const plan = existsSync(planPath(target)) ? loadPlan(planPath(target)) : { tasks: [] };
		const state = (existsSync(statePath(target)) ? loadState(statePath(target)) : null) ?? { meta: {}, tasks: [], findings: [], log: [] };
		if (!plan) return { ok: false, reason: `${planPath(target)} holds no plan` };
		return { ok: true, plan, state };
	} catch (error) {
		return { ok: false, reason: `${target.dir}: plan.json or state.json cannot be read (${errorMessage(error)})` };
	}
}

export function writeTasks(target: ProjectTarget, plan: PlanManifest, state: StateFile): void {
	savePlan(planPath(target), plan);
	saveState(statePath(target), state);
}

/** A history line in the format plan.ts writes for a project: when, the scope, the record, who and under which trace. */
export function recordHistory(target: ProjectTarget, record: Record<string, unknown>, caller: { session: string; trace: string }, now: string): void {
	appendHistory(historyPath(target), { at: now, plan: projectScope(target.id), ...record, session: caller.session, trace: caller.trace });
}

export function recordTrace(target: ProjectTarget, caller: { session: string; trace: string }, event: { action: string; target: string; detail: string }): void {
	appendTraceEvent(target.dir, { trace: caller.trace, plan: projectScope(target.id), actor: 'agent', session: caller.session, ...event });
}

export type TicketLookup = (id: string) => LocatedItem | null;

/** Reads a project's tickets by id (pending/, pickup/, done/). The store opens on the first lookup, so a caller with no improvement task never touches the folders. */
export function ticketLookup(dir: string): TicketLookup {
	let store: ReturnType<typeof createPendingStore> | null = null;
	return (id) => {
		store ??= createPendingStore({ root: dir, useDb: false });
		return store.readItem(id);
	};
}

export function openStore(target: ProjectTarget): ReturnType<typeof createPendingStore> {
	return createPendingStore({ root: target.dir, useDb: false });
}
