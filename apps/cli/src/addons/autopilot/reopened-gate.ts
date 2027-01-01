// The one place that decides whether a task whose autopilot choice the user reopened may start or finish. Autopilot took a question card for the task,
// the user moved it back to Pending review (its take is `reopened`), and until they answer that card the work that followed is on hold
// (specs/core/data-and-inbox.md, "Autopilot"). plan.ts calls it for every status change into running or done, as addons/improvement/gate.ts does for tickets.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { readAutopilotSwitch } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import { autopilotStateFolder, projectOfPlan, takePlanOf } from './gate.ts';

/** The statuses that mean the work is going on or over. */
const HELD_STATUSES = ['running', 'done'];

/**
 * The takes of this plan's tasks whose choice the user reopened and whose card is back in `pending/`, by task id: each card's id, and for a merge
 * autopilot kept, the signed revert to run first.
 */
export function reopenedCardsByTask(takes: readonly AutopilotTake[], plan: string, planDir: string): Map<string, string[]> {
	const byTask = new Map<string, string[]>();
	for (const take of takes) {
		if (take.reopened !== true || take.plan !== plan || !take.task) continue;
		if (!existsSync(path.join(planDir, 'pending', `${take.item}.md`))) continue;
		const card = take.kind === 'merge' && take.commit ? `${take.item} (a merge: revert it first with git revert -S -m 1 --no-edit ${take.commit})` : take.item;
		byTask.set(take.task, [...(byTask.get(take.task) ?? []), card]);
	}
	return byTask;
}

/** The tasks of a plan (or of a project's own tasks) with a reopened choice still waiting in Pending review, read when a gate asks; empty for a global or project-less plan. */
export function reopenedCardsOf(dataBase: string, planId: string, planDir: string): Map<string, string[]> {
	const project = projectOfPlan(dataBase, planId);
	const file = project ? readAutopilotSwitch(autopilotStateFolder(), project) : null;
	return file ? reopenedCardsByTask(file.takes, takePlanOf(planId), planDir) : new Map();
}

/** One refusal line per task of `before` that `after` moves into running or done while it has a reopened card. */
export function reopenedGateRefusals(before: readonly Pick<ManifestTask, 'id' | 'status'>[], after: readonly { id: string; status: string }[], reopened: ReadonlyMap<string, string[]>): string[] {
	if (reopened.size === 0) return [];
	const next = new Map(after.map((task) => [task.id, task.status]));
	return before.flatMap((task) => {
		const to = next.get(task.id);
		const cards = reopened.get(task.id);
		if (!cards || to === undefined || to === task.status || !HELD_STATUSES.includes(to)) return [];
		const verb = to === 'running' ? 'start' : 'finish';
		return [`task ${task.id} cannot ${verb}: the user reopened autopilot's choice on ${cards.join(', ')} (it is back in Pending review). Wait for the user's answer on that card; do not take it again, and carry on with other work.`];
	});
}
