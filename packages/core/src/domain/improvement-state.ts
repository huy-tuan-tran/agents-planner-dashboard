// Where an improvement task stands, read from its ticket (specs/addons/improvement.md). The ticket item is the source of truth:
// only the user moves a pending item to pickup (Approve) or discards it (Reject), and only `improve.ts approve|reject` archives a pending
// ticket with a checked chat decision. The task's own `improvement.decision` is the record of that decision, not a second source.

import type { ImprovementState } from '../types/payloads.ts';
import type { ManifestTask } from '../types/plans.ts';
import type { LocatedItem } from '../types/review-items.ts';
import { ANSWERED_IN_CHAT_OUTCOME } from './user-said.ts';

export type { ImprovementState };

export const CHAT_APPROVED_OUTCOME = 'approved-in-chat';
export const CHAT_REJECTED_OUTCOME = 'rejected-in-chat';

export function improvementState(ticket: Pick<LocatedItem, 'kind' | 'status' | 'outcome'> | null): ImprovementState {
	if (!ticket || ticket.kind !== 'ticket') return 'missing';
	if (ticket.status === 'pending') return 'waiting';
	// In pickup/ only by the user's Approve (move to pickup) or Complete click.
	if (ticket.status === 'pickup') return 'approved';
	if (ticket.outcome === 'discarded' || ticket.outcome === CHAT_REJECTED_OUTCOME) return 'rejected';
	// answered-in-chat: pending.ts answered refuses a ticket, so one never approves it.
	if (ticket.outcome === 'withdrawn' || ticket.outcome === ANSWERED_IN_CHAT_OUTCOME) return 'withdrawn';
	// Any other archived ticket was approved first: an agent archives an item only from pickup/, or with a checked chat approval.
	return 'approved';
}

export const isImprovementTask = (task: Pick<ManifestTask, 'kind' | 'improvement'>): boolean => task.kind === 'improvement' && !!task.improvement;

export interface ImprovementCounts {
	/** Tickets the user has not decided yet. */
	waiting: number;
	/** Approved, not started yet: the main session can start them. */
	ready: number;
	running: number;
	rejected: number;
	done: number;
}

/** The counts the project's main session is shown, over a project's tasks and a lookup of their tickets. */
export function improvementCounts(tasks: readonly ManifestTask[], ticketOf: (id: string) => Pick<LocatedItem, 'kind' | 'status' | 'outcome'> | null): ImprovementCounts {
	const counts: ImprovementCounts = { waiting: 0, ready: 0, running: 0, rejected: 0, done: 0 };
	for (const task of tasks) {
		if (!isImprovementTask(task) || !task.improvement) continue;
		const state = improvementState(ticketOf(task.improvement.ticket));
		if (task.status === 'done') counts.done += 1;
		else if (state === 'rejected' || state === 'withdrawn') counts.rejected += 1;
		else if (state === 'waiting' || state === 'missing') counts.waiting += 1;
		else if (task.status === 'running') counts.running += 1;
		else counts.ready += 1;
	}
	return counts;
}
