// How a closed comment was closed (mirrors packages/core/src/storage/comments-core.ts): resolved (the default), rejected or followup.
// Pure, so every component that shows a comment imports it.

import type { Comment, CommentOutcome } from '@agent-planner/core/types/comments.ts';

export const OUTCOME_LABEL: Record<CommentOutcome, string> = { open: 'Open', resolved: 'Resolved', rejected: 'Rejected', followup: 'Follow-up' };
export const outcomeOf = (comment: Pick<Comment, 'status' | 'outcome'>): CommentOutcome => (comment.status === 'open' ? 'open' : comment.outcome ?? 'resolved');

/** The archived tag of a review item that ended with a server- or session-set outcome the page names itself (the others are in review/Pending.svelte). */
export const ITEM_OUTCOME_LABEL: Readonly<Record<string, string>> = { autopilot: 'taken by autopilot' };
