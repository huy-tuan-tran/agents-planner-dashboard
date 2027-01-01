// The "Mark complete" control of a review item, as decisions with no DOM: what it asks, what its buttons say and what a reply from the server
// means. The user finishes an item in Pending review or Picked up without any further work; the server answers 409 with the number of open
// comments when there are some, and those are only closed after a second, explicit confirm.

import type { CloseItemReply } from '../lib/types.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

export const CLOSE_NOTE_PLACEHOLDER = 'Optional note (one line)';
export const CLOSE_NOTE_LABEL = 'Optional note for completing this item';

/** The question the confirm step asks; `comments` is the number of open comments the server reported (0 on the first confirm). */
export const closeConfirmText = (comments: number, summary = false): string =>
	`${comments ? `${plural(comments, 'open comment')} on this item will be completed with it. ` : ''}${summary ? 'Mark this summary read? It moves to Archived as read; no session is told.' : 'Mark this item complete? It moves to Ready for pickup marked complete and the main session is sent one message to check it and archive it.'}`;

/** The confirm button is off while a request runs and for good once the item is marked complete: a second press must send nothing. */
export const closeButtonDisabled = (busy: boolean, completed: boolean): boolean => busy || completed;

/** The server's 409 for an item already marked complete (a second press or request): the item is complete, so the page shows it as that. */
export const isAlreadyComplete = (status: number | null, message: string): boolean => (status === null || status === 409) && /^already marked complete/.test(message);

export const ALREADY_COMPLETE_TEXT = 'Already marked complete. The main session checks it and archives it.';

export const closeButtonText = (comments: number): string => (comments ? 'Yes, complete it and its comments' : 'Yes, complete it');

/** What one reply of POST /api/pending/move means for the control. */
export type CloseOutcome = { kind: 'comments'; count: number } | { kind: 'done'; text: string } | { kind: 'failed'; text: string };

export function closeOutcome(status: number, ok: boolean, data: CloseItemReply): CloseOutcome {
	if (status === 409 && data.openComments) return { kind: 'comments', count: data.openComments };
	if (isAlreadyComplete(status, data.error ?? '')) return { kind: 'done', text: ALREADY_COMPLETE_TEXT };
	if (!ok) return { kind: 'failed', text: closeFailedText(data.error || `HTTP ${status}`) };
	if (data.read) return { kind: 'done', text: 'Marked read. It moved to Archived.' };
	return {
		kind: 'done',
		text: data.notified ? 'Marked complete. The main session was messaged to check it and archive it.' : `Marked complete, but the main session could not be messaged (${data.notifyError}). It will see the item at its next prompt.`,
	};
}

export const closeFailedText = (message: string): string => `Not completed: ${message}`;

/**
 * What the control shows: its buttons only while the item can be completed, and itself while it can or while it holds the line of its last
 * try (a successful Complete makes the item not closable on the next snapshot, and that line says whether the main session was messaged).
 */
export const closeControlParts = (closable: boolean, line: string): { shown: boolean; actions: boolean } => ({ shown: closable || line !== '', actions: closable });
