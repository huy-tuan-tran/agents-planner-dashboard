// The Map add-on's part of a project snapshot: when each task reached its status and when each plan started and was done, from history.jsonl
// and the plan's trace. The plans and their tasks (payload.ts mapOf) are core, since the Now strip reads them too; with the add-on off they
// carry no times and the snapshot has no mapOwn.

import path from 'node:path';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { extraPlanDir, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import type { StateTask } from '@agent-planner/core/types/plans.ts';
import { historyFileOf } from '../../history-file.ts';
import type { PlanRuntime, ProjectMapOwn } from '../../types.ts';
import { type HistoryTimes, readHistoryTimes, timeInStatus } from './map-times.ts';

/** One plan's times on the Map. */
export interface PlanMapTimes {
	startedAt?: string;
	doneAt?: string;
	/** The time a task reached its current status, for the statuses a leaf is placed by in time. */
	taskAt(id: string, status: string): string | undefined;
}

/** Only the statuses a leaf is placed by in time have a map time; the others are buds at the branch tip. */
const MAP_TIMED = new Set(['done', 'running', 'waiting-user']);
const mapTimeOf = (times: HistoryTimes, id: string, status: string): string | undefined => (MAP_TIMED.has(status) ? timeInStatus(times, id, status) : undefined);

/** When the user or an agent last marked the plan done: its trace's newest `plan.status` event with the detail `done`. */
function doneAtOf(plan: PlanRuntime): string | undefined {
	if (plan.status !== 'done') return undefined;
	const times = plan.traces.flatMap((node) => node.events).filter((event) => event.action === 'plan.status' && event.target === `plan:${plan.id}` && event.detail === 'done').map((event) => event.at);
	return times.sort().at(-1);
}

export function planMapTimes(plan: PlanRuntime): PlanMapTimes {
	const { ctx } = plan;
	const dir = extraPlanDir(ctx.dataDir, plan.id);
	const times = readHistoryTimes(historyFileOf(dir, readPlanMeta(dir).historyFile, ctx.repoRoot));
	const doneAt = doneAtOf(plan);
	return { ...(times.startedAt ? { startedAt: times.startedAt } : {}), ...(doneAt ? { doneAt } : {}), taskAt: (id, status) => mapTimeOf(times, id, status) };
}

/** The project's own tasks on the map (`tasks`, already capped): when it started and the time of each task, from the project folder's history.jsonl. */
export function projectMapOwn(runtime: PlanRuntime, tasks: readonly StateTask[]): ProjectMapOwn {
	const times = readHistoryTimes(path.join(projectDir(runtime.ctx.dataDir, runtime.project), 'history.jsonl'));
	const at: Record<string, string> = {};
	for (const task of tasks) {
		const time = mapTimeOf(times, String(task.id), task.status);
		if (time) at[String(task.id)] = time;
	}
	return { ...(times.startedAt ? { startedAt: times.startedAt } : {}), at };
}
