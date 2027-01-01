// What `plan.ts start` prints once an improvement task has started: what the user said about its ticket, so the work stays inside what they
// approved. The start itself was already allowed by the gate (gate.ts), so the ticket is approved here.

import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { CHAT_APPROVED_OUTCOME } from '@agent-planner/core/domain/improvement-state.ts';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import type { TicketOf } from './gate.ts';

const oneLine = (text: string, max = 400): string => {
	const flat = text.replace(/\s+/gu, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The lines for each started improvement task: how its ticket was approved, the user's comments on it, and the rule to carry out only what they approved. */
export function improvementStartLines(started: readonly ManifestTask[], ticketOf: TicketOf, comments: readonly Comment[]): string[] {
	return started.flatMap((task) => {
		if (task.kind !== 'improvement' || !task.improvement) return [];
		const ticket = ticketOf(task.improvement.ticket);
		if (!ticket) return [];
		const by = ticket.outcome === CHAT_APPROVED_OUTCOME ? 'in chat' : "with the Approve click (or the user's Complete)";
		const reason = ticket.reason ? ` Their words or note: "${oneLine(ticket.reason)}"` : '';
		const mine = commentsOfItem(comments, ticket);
		return [
			`improvement ${task.id}: ticket ${ticket.id} was approved ${by}.${reason}`,
			`The user's comments on the ticket (${mine.length}):`,
			...mine.map((comment) => `  [${comment.status}] ${oneLine(comment.text)}${comment.resolution ? ` (answer: ${oneLine(comment.resolution, 200)})` : ''}`),
			'Carry out only what their words approve: anything beyond the ticket and these comments needs the user to say so first.',
		];
	});
}
