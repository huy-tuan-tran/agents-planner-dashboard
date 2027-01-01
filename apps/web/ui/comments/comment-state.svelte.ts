// What the comment kit keeps between renders: the filter, the typed drafts, and the actions that open and close a composer or an editor.
// The state itself is `S` (ui/lib/state.svelte.ts), so a component reads `S.composerKey` and updates when an action changes it.

import { S } from '../lib/state.svelte.ts';
import type { CommentFilter } from '../lib/types.ts';
import { live } from '../lib/live.svelte.ts';
import { errorMessage } from '../lib/format.ts';
import { postComment, postDirectNote } from './comment-api.ts';
import { askSessionOn, relayAsk } from '../review/ask-answer.svelte.ts';
import { askCardPage } from '../review/brainstorm-state.svelte.ts';
import { isCommentFilter } from './comment-logic.ts';
import { perDashboardKey } from '../lib/base.ts';
import type { CommentPlace } from './comment-logic.ts';
import { directNoteFromTrace, directNoteView, latestDirectNote } from './direct-note-view.ts';
import type { DirectNoteRecord, DirectNoteView } from './direct-note-view.ts';

export const FILTER_KEY = 'dashboard.commentFilter';

export function loadFilter(): CommentFilter {
	try {
		const saved = localStorage.getItem(perDashboardKey(FILTER_KEY));
		return isCommentFilter(saved) ? saved : 'all';
	} catch {
		return 'all';
	}
}

export function saveFilter(value: CommentFilter): void {
	try {
		localStorage.setItem(perDashboardKey(FILTER_KEY), value);
	} catch {
		// storage blocked: the filter just won't persist
	}
}

// What the browser remembered, read before anything renders.
S.commentFilter = loadFilter();

/** Composer key -> what is typed in it, so a render (or closing and opening it again) does not lose the text. */
export const commentDrafts = new Map<string, string>();

/** Comment id -> what is typed in its editor and the screenshots it keeps. */
export const editDrafts = new Map<string, { text: string; keep: string[] }>();

export function openComposer(key: string): void {
	S.composerKey = key;
	S.focusAfterRender = { type: 'composer' };
}

export function closeComposer(key: string): void {
	S.composerKey = null;
	S.sourceAnchor = null;
	S.focusAfterRender = { type: 'button', key };
}

export function startEditing(commentId: string): void {
	S.editingComment = commentId;
}

export function stopEditing(): void {
	S.editingComment = null;
}

export function setCommentFilter(value: CommentFilter): void {
	S.commentFilter = value;
	saveFilter(value);
}

// --- Send to agent now: the last note per target --------------------------------------------------------------------------------------------
// Kept here, not in a card or a composer, so the line survives the card being drawn again and the composer closing; a reload reads it back
// from the trace (direct-note-view.ts).

/** Target (`pending:<id>`, `state:tasks:<id>`...) -> what this page last sent to it. */
export const directNotes = $state<Record<string, DirectNoteRecord>>({});

/** The line a target shows: this page's own record, or the newest comment.direct event in the snapshot's traces. */
export function directNoteViewFor(target: string): DirectNoteView | null {
	const events = (live.payload?.traces ?? []).flatMap((node) => node.events);
	return directNoteView(latestDirectNote(directNotes[target], directNoteFromTrace(events, target)));
}

/** Sends the note and records how it went; returns whether the session took it (typed counts), so the caller can clear its box. */
export async function sendDirectNoteTo(plan: string, place: CommentPlace, text: string): Promise<boolean> {
	directNotes[place.target] = { at: new Date().toISOString(), state: 'sending' };
	const askPage = askCardPage(place.target);
	if (askPage !== null) return sendNoteToBrainstorm(plan, askPage, place, text);
	try {
		const reply = await postDirectNote(plan, place, text);
		directNotes[place.target] = { at: new Date().toISOString(), state: reply.state ?? 'unknown', via: reply.via };
		return true;
	} catch (err) {
		directNotes[place.target] = { at: new Date().toISOString(), state: 'failed', error: errorMessage(err) };
		return false;
	}
}

/**
 * Send to Brainstorm, on an ask card: the note is saved as a comment on the card and the same click asks the Brainstorm session about it (POST /api/ask/answer with the
 * card id and the comment id, the way the card's Ask does; the session starts first when none runs). Nothing is typed into the main session. Returns whether the note was taken.
 */
async function sendNoteToBrainstorm(plan: string, cardPage: string, place: CommentPlace, text: string): Promise<boolean> {
	try {
		if (!askSessionOn()) throw new Error('the Brainstorm session is off: add a comment instead');
		const commentId = await postComment(plan, place, text, []);
		if (!commentId) throw new Error('the comment was not saved');
		const refused = await relayAsk(cardPage, place.target.slice('pending:'.length), commentId);
		if (refused) throw new Error(`the note is saved as a comment, but the Brainstorm session could not take it (${refused})`);
		directNotes[place.target] = { at: new Date().toISOString(), state: 'brainstorm' };
		return true;
	} catch (err) {
		directNotes[place.target] = { at: new Date().toISOString(), state: 'failed', error: errorMessage(err) };
		return false;
	}
}
