// What a card or comment box says about the last Send to agent now, with no DOM: a "Sending..." line, then a lasting one with the time and how
// the note arrived. It comes from this page's own send, or (after a reload, or once the card was drawn again) from the server's comment.direct
// trace event of the same target, which records the delivery state. Nothing is saved as a comment either way.

import { directNoteText } from './comment-logic.ts';

/** `state` is 'sending', 'failed' (with `error` when this page saw the reason), 'unknown' (an event with no state) or the server's delivery state. */
export interface DirectNoteRecord {
	at: string;
	state: string;
	via?: string | null;
	error?: string;
}

export interface DirectNoteView {
	text: string;
	/** pending: in flight; ok: the session has it; warn: typed but not confirmed; error: not sent. */
	tone: 'pending' | 'ok' | 'warn' | 'error';
}

/** The slice of a trace event this reads. */
export interface DirectNoteEvent {
	at: string;
	action: string;
	target: string;
	detail?: string;
}

const DETAIL = /^to the main session via (\S+?)(?: \(([a-z-]+)\))?:/;

/** The newest comment.direct (or .failed) event on `target`, as a record; null when the trace holds none. */
export function directNoteFromTrace(events: readonly DirectNoteEvent[], target: string): DirectNoteRecord | null {
	let last: DirectNoteEvent | null = null;
	for (const event of events) {
		if (event.target !== target || (event.action !== 'comment.direct' && event.action !== 'comment.direct.failed')) continue;
		if (!last || event.at >= last.at) last = event;
	}
	if (!last) return null;
	const [, via = null, state] = DETAIL.exec(last.detail ?? '') ?? [];
	return { at: last.at, state: last.action === 'comment.direct.failed' ? 'failed' : (state ?? 'unknown'), via };
}

/** This page's own record is the newer one while a send is in flight or just returned; the trace answers when the page has none. */
export function latestDirectNote(fromPage: DirectNoteRecord | undefined, fromTrace: DirectNoteRecord | null): DirectNoteRecord | null {
	if (!fromPage) return fromTrace;
	return fromTrace && fromTrace.at > fromPage.at ? fromTrace : fromPage;
}

const defaultTime = (iso: string): string => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export function directNoteView(record: DirectNoteRecord | null, formatTime: (iso: string) => string = defaultTime): DirectNoteView | null {
	if (!record) return null;
	if (record.state === 'sending') return { text: 'Sending...', tone: 'pending' };
	const time = formatTime(record.at);
	if (record.state === 'brainstorm') return { text: `${time} · Sent to the Brainstorm session (saved as a comment on the card; its reply comes under the comment and becomes the next answer).`, tone: 'ok' };
	if (record.state === 'failed') return { text: `${time} · Not sent: ${record.error ?? 'the main session could not be reached (see Traces)'}`, tone: 'error' };
	const tone = record.state === 'submitted' || record.state === 'delivered' || record.state === 'queued' ? 'ok' : 'warn';
	return { text: `${time} · ${directNoteText({ state: record.state === 'unknown' ? undefined : record.state, via: record.via })}`, tone };
}
