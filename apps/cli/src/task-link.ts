// A review item can name the plan task it is about (`pending.ts add ... --task <id>`). The link is only a link: it never changes the task's
// status, and closing the item (by the user in the dashboard, or by the main session) changes nothing on the plan; `close.ts done` and `pending.ts done` only name a task still waiting-user, linked or set under the item's trace (waitingTaskLine).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import { readLogText } from '@agent-planner/core/storage/log-roll.ts';
import { liveCardsOf } from '@agent-planner/core/storage/live-cards.ts';
import { type WaitingTask, cardBacks, waitingMoveCommand } from '@agent-planner/core/domain/waiting-cards.ts';

/** The status of a task, or null when the plan has no such task. */
export function taskStatus(planDir: string, taskId: string): ManifestTask['status'] | null {
	try {
		// plan.json is written by plan.ts (an object with a list of task objects); a file that is not is caught below.
		const plan = JSON.parse(readFileSync(path.join(planDir, 'plan.json'), 'utf8')) as { tasks?: readonly ManifestTask[] | null };
		return (plan.tasks ?? []).find((task) => task.id === taskId)?.status ?? null;
	} catch {
		return null;
	}
}

/** The tasks of plan.json as the waiting check reads them; [] when the file is missing or not a plan. */
function boardTasks(planDir: string): WaitingTask[] {
	try {
		const plan = JSON.parse(readFileSync(path.join(planDir, 'plan.json'), 'utf8')) as { tasks?: readonly WaitingTask[] | null };
		return [...(plan.tasks ?? [])];
	} catch {
		return [];
	}
}

/** The ids of tasks the history shows set `waiting-user` under `trace` (a `plan.ts set` record and a `task.edit` one both carry id, to and trace). */
function tasksSetWaitingUnderTrace(historyPath: string, trace: string): string[] {
	let text: string;
	try {
		// A trace is recent work: this month's history and the month before.
		text = readLogText(historyPath, { recentMonths: 1 });
	} catch {
		return [];
	}
	const ids: string[] = [];
	for (const line of text.split('\n')) {
		if (!line.includes('waiting-user')) continue;
		try {
			const record = JSON.parse(line) as { id?: unknown; to?: unknown; trace?: unknown } | null;
			if (record && typeof record.id === 'string' && record.to === 'waiting-user' && record.trace === trace) ids.push(record.id);
		} catch {
			// A half-written line: skip it.
		}
	}
	return ids;
}

/**
 * The extra lines `close.ts done`, `pending.ts done|answered|withdraw` and an ask's end print for each task still `waiting-user` on the item they
 * just closed (the archive never moves a task), or '' when there is nothing to say: the task the item's `task:` field names, a task its id or
 * `improves` backs (waiting-cards.ts), and every task a session set waiting-user under the item's trace without linking it. A task another live
 * card still backs is not named. One line per task, with the exact command that moves it; the reminder and Stop hooks list it until it moves.
 */
export function waitingTaskLine({ item, planDir, planId, trace }: { item: { id?: string; task: string; improves?: readonly string[] }; planDir: string; planId: string; trace: string }): string {
	const linked = item.task.startsWith(`${planId}:`) ? item.task.slice(planId.length + 1) : item.task;
	const { historyFile } = readPlanMeta(planDir);
	const historyPath = historyFile ? path.join(homeRepo(), historyFile) : path.join(planDir, 'history.jsonl');
	const tasks = boardTasks(planDir);
	const closing = { id: item.id ?? '', task: item.task, improves: [...(item.improves ?? [])] };
	const backedByIt = item.id ? tasks.filter((task) => cardBacks(closing, task, planId)).map((task) => task.id) : [];
	const taskIds = [...new Set([linked, ...backedByIt, ...tasksSetWaitingUnderTrace(historyPath, trace)])];
	const stillBacking = liveCardsOf(planDir).filter((card) => card.id !== item.id);
	return taskIds
		.filter((taskId) => taskId && taskStatus(planDir, taskId) === 'waiting-user')
		.filter((taskId) => !tasks.some((task) => task.id === taskId && stillBacking.some((card) => cardBacks(card, task, planId))))
		.map((taskId) => `task ${taskId} is still waiting-user on this item: move it with ${waitingMoveCommand(taskId, cliCommand('plan', planId), trace)}`)
		.join('\n');
}
