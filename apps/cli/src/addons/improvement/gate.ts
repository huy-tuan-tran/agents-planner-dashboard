// The one place that decides whether an improvement task (a project task of kind 'improvement', made only by `improve.ts propose`) may change.
// plan.ts calls it for every status change and removal that reaches such a task, whichever command made it (start, set, finish, task edit,
// task remove, apply), so the rule is here and nowhere else: a task starts, runs or finishes only once the user approved its ticket
// (specs/addons/improvement.md), and a task still waiting for or cleared to run is not removed.

import { improvementState } from '@agent-planner/core/domain/improvement-state.ts';
import type { ImprovementState } from '@agent-planner/core/domain/improvement-state.ts';
import type { ManifestTask, ManifestTaskStatus } from '@agent-planner/core/types/plans.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';

export type ImprovementChange = { kind: 'status'; from: ManifestTaskStatus; to: ManifestTaskStatus } | { kind: 'remove' };

/** Finds a ticket item of the task's project by id (null when there is none). */
export type TicketOf = (id: string) => LocatedItem | null;

/** The statuses that mean the work is going on or over: they need an approved ticket. */
const NEEDS_APPROVAL: readonly ManifestTaskStatus[] = ['running', 'done'];

const HOW_THE_USER_DECIDES = "the user decides by clicking Approve or Reject on the ticket in the dashboard, or by telling the project's main session in chat";

function whyNot(task: Pick<ManifestTask, 'id' | 'improvement'>, state: ImprovementState): string {
	const ticket = task.improvement?.ticket ?? '(none)';
	switch (state) {
		case 'waiting':
			return `its ticket ${ticket} is waiting for the user: ${HOW_THE_USER_DECIDES} ("approve ${task.id}"). Carry on with other work and do not ask them again.`;
		case 'rejected':
			return `its ticket ${ticket} was rejected by the user: it is not carried out`;
		case 'withdrawn':
			return `its ticket ${ticket} was withdrawn by its proposer: it is not carried out`;
		default:
			return `its ticket ${ticket} is missing from this project's review items, so nothing says the user approved it`;
	}
}

/** The reason an improvement task may not take this change (a line for the user of the command), or null when it may. */
export function improvementGateRefusal(task: Pick<ManifestTask, 'id' | 'kind' | 'improvement' | 'status'>, change: ImprovementChange, ticketOf: TicketOf): string | null {
	if (task.kind !== 'improvement' || !task.improvement) return null;
	const state = improvementState(ticketOf(task.improvement.ticket));
	if (change.kind === 'remove') {
		// A task whose ticket was rejected or withdrawn, or one already done, may go; a missing ticket cannot be fixed by anyone, so it may go too.
		if (task.status === 'done' || state === 'rejected' || state === 'withdrawn' || state === 'missing') return null;
		return `improvement ${task.id} cannot be removed while its ticket ${task.improvement.ticket} is ${state === 'waiting' ? 'waiting for the user' : 'approved'} and the task is not done: ${HOW_THE_USER_DECIDES}; if it is no longer wanted, the user rejects the ticket`;
	}
	if (!NEEDS_APPROVAL.includes(change.to) || change.from === change.to) return null;
	if (state === 'approved') return null;
	const verb = change.to === 'running' ? 'start' : 'finish';
	return `improvement ${task.id} cannot ${verb}: ${whyNot(task, state)}`;
}

/** The refusals for an edit that turns `before` into `after` (a task missing from `after` was removed): one line per refused improvement task. */
export function improvementGateRefusals(before: readonly ManifestTask[], after: readonly { id: string; status: string }[], ticketOf: TicketOf): string[] {
	const next = new Map(after.map((task) => [task.id, task]));
	return before.flatMap((task) => {
		if (task.kind !== 'improvement') return [];
		const now = next.get(task.id);
		const to = now?.status;
		const change: ImprovementChange | null = now === undefined ? { kind: 'remove' } : to !== task.status && isStatus(to) ? { kind: 'status', from: task.status, to } : null;
		const refusal = change && improvementGateRefusal(task, change, ticketOf);
		return refusal ? [refusal] : [];
	});
}

const isStatus = (value: string | undefined): value is ManifestTaskStatus => ['done', 'running', 'needs-rerun', 'ready', 'blocked', 'pending', 'waiting-user', 'draft'].some((status) => status === value);
