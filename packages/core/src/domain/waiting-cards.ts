// A task set `waiting-user` waits on the user, and the user can only answer a live card (pending or pickup). A task that no live card backs is
// drift: its reason is gone (answered in chat, a card archived without the task's id) or it lost its link. One check, used by `plan.ts drift`
// (also with `--project`), the reminder and Stop hooks, and the hint `pending.ts` and `close.ts` print when a card that backed a task closes.
//
// A card backs a task when it names the task (`task:` as `<task>` or `<plan>:<task>`), when it is a ticket that asks about the task (`improves`), when
// the task is a verify task whose question it is, or when the task's own note (outcome, evidence or the board note) names the card's id.
import type { DriftFinding, ManifestTask } from '../types/plans.ts';
import type { LiveCard } from '../storage/live-cards.ts';
import { textField } from '../storage/json-fields.ts';

/** The task fields the check reads; a task of an older shape has fewer of them. */
export type WaitingTask = Pick<ManifestTask, 'id' | 'status'> & Partial<Pick<ManifestTask, 'owner' | 'outcome' | 'evidence' | 'verify'>> & { note?: unknown };

/** What a task says about itself: every note-like field, joined. */
const noteOf = (task: WaitingTask): string => [task.outcome, task.evidence, task.note].map(textField).join('\n');

/** The task a card's `task:` field names: `<plan>:<task>` and `<task>` both name `task`. */
const cardTask = (card: Partial<LiveCard>, scope: string): string => {
	const named = textField(card.task);
	return named.startsWith(`${scope}:`) ? named.slice(scope.length + 1) : named;
};

/** Whether `card` backs `task`: the one rule behind every use of this file. */
export function cardBacks(card: Partial<LiveCard> & Pick<LiveCard, 'id'>, task: WaitingTask, scope: string): boolean {
	if (cardTask(card, scope) === task.id || (Array.isArray(card.improves) ? card.improves : []).includes(task.id)) return true;
	if (textField(task.verify?.question) === card.id) return true;
	return Boolean(card.id) && noteOf(task).includes(card.id);
}

const isWaiting = (task: WaitingTask): boolean => task.status === 'waiting-user' && String(task.owner ?? '').toLowerCase() !== 'user';

/** The `waiting-user` tasks of `tasks` that none of `cards` backs. `scope` is the plan id (or `project:<id>`), for a card that names `<plan>:<task>`. */
export function unbackedWaitingTasks({ tasks, cards, scope }: { tasks: readonly WaitingTask[]; cards: readonly LiveCard[]; scope: string }): WaitingTask[] {
	return tasks.filter((task) => isWaiting(task) && !cards.some((card) => cardBacks(card, task, scope)));
}

/** Drift findings for the unbacked waiting tasks. `cmd` is the plan.ts command and `pendingCmd` the pending.ts command of the same scope. */
export function findUnbackedWaiting({ tasks, cards, scope, cmd = 'plan.ts', pendingCmd = 'pending.ts' }: { tasks: readonly WaitingTask[]; cards: readonly LiveCard[]; scope: string; cmd?: string; pendingCmd?: string }): DriftFinding[] {
	return unbackedWaitingTasks({ tasks, cards, scope }).map((task) => ({
		kind: 'waiting-no-card',
		task: task.id,
		text: `task ${task.id} is "waiting-user" but no live card backs it (no pending or pickup card names it with --task, and its note names no card id): the user has nothing to answer`,
		fix: `${cmd} finish ${task.id} '<evidence>'   # the wait is over; or: ${cmd} set ${task.id} pending '<why>'; if it still waits on the user: ${pendingCmd} add question "<title>" --body-file <path> --task ${task.id} --trace new`,
	}));
}

/** The command line `pending.ts` and `close.ts` print for a task left waiting-user by a card that just closed. */
export const waitingMoveCommand = (taskId: string, cmd: string, trace: string): string => `${cmd} finish ${taskId} '<evidence>' --trace ${trace}   # or: ${cmd} set ${taskId} pending '<why>' --trace ${trace}`;
