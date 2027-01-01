// The Brainstorm session control's state: GET /api/ask polled while the Brainstorm panel shows it, and the user's Start, Stop and Restart (routes/ask.ts). The
// asks it is answering go to the cards (review/ask-answer.svelte.ts). Nothing here starts or sends on its own: each POST is one click of the user's.

import { url } from '../../lib/base.ts';
import { errorMessage } from '../../lib/format.ts';
import { pageQueryOf, pageRefOf } from '../../lib/page-ref.ts';
import { pageId } from '../../lib/state.svelte.ts';
import type { ErrorReply } from '../../lib/types.ts';
import { askAnswer } from '../../review/ask-answer.svelte.ts';
import { askReadMs } from '../../review/ask-answer-view.ts';
import { askRunning, type AskReply } from './ask-view.ts';
import { JSON_HEADERS } from '../../lib/post.ts';

class AskControlState {
	reply = $state<AskReply | null>(null);
	busy = $state(false);
	message = $state('');
}

export const ask = new AskControlState();
let timer: ReturnType<typeof setTimeout> | null = null;
let polling = false;

async function read(): Promise<void> {
	try {
		const res = await fetch(url(`/api/ask?${pageQueryOf(pageId)}`));
		if (res.status === 400) ask.reply = { project: '', startable: { available: false, reason: 'this plan is in no project' }, status: null, answering: [], settings: { model: 'default', effort: 'default' }, choices: { models: [], efforts: [] } };
		if (!res.ok) return;
		const reply: AskReply = await res.json();
		ask.reply = reply;
		askAnswer.jobs = reply.answering;
	} catch {
		// the next poll tries again
	}
}

function schedule(): void {
	if (timer) clearTimeout(timer);
	timer = polling ? setTimeout(() => void read().then(schedule), askReadMs(askAnswer.jobs, askRunning(ask.reply?.status ?? null))) : null;
}

/** Reads now and keeps reading while the control is on the page. */
export function startAskPolling(): void {
	polling = true;
	void read().then(schedule);
}

export function stopAskPolling(): void {
	polling = false;
	schedule();
	askAnswer.jobs = [];
}

/** One read now (a request just sent an ask), then on with the schedule. */
export function readAskNow(): void {
	if (polling) void read().then(schedule);
}

async function post(action: 'start' | 'stop' | 'clear' | 'compact'): Promise<void> {
	ask.busy = true;
	ask.message = '';
	const control = action !== 'start';
	try {
		const res = await fetch(control ? url('/api/ask/control') : url('/api/ask/start'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(pageId), ...(control ? { action } : {}) }) });
		const reply: ErrorReply = await res.json().catch(() => ({}));
		if (!res.ok) ask.message = reply.error ?? `the request failed (${res.status})`;
	} catch (err) {
		ask.message = errorMessage(err);
	} finally {
		ask.busy = false;
		await read();
		schedule();
	}
}

/** The user's Start: a new Brainstorm session for this page's project. */
export const startAsk = (): Promise<void> => post('start');
export const stopAsk = (): Promise<void> => post('stop');
/** Restart: stop, then a new session at once (the control route's `clear`). */
/** The user's typed /compact in the Brainstorm session chat: the session compacts its context. */
export const compactAsk = (): Promise<void> => post('compact');
export const restartAsk = (): Promise<void> => post('clear');

/**
 * The user's pick of the Brainstorm session's model or effort (the bar's picker, or a typed /model or /effort): the guarded control route saves it for the project and
 * applies it live when the session is idle. -> whether it was saved, and what to tell the user (applied now, applies at the next start, or why not).
 */
export async function saveAskSettings(change: { model: string } | { effort: string }): Promise<{ ok: boolean; message: string }> {
	ask.busy = true;
	ask.message = '';
	let ok = false;
	try {
		const res = await fetch(url('/api/ask/control'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(pageId), action: 'settings', ...change }) });
		const reply: ErrorReply & { note?: string; applied?: string } = await res.json().catch(() => ({}));
		ok = res.ok;
		if (!res.ok) ask.message = reply.error ?? `the request failed (${res.status})`;
		else if (reply.note) ask.message = reply.note;
		else if (reply.applied === 'next start') ask.message = 'saved: applies when the session next starts';
	} catch (err) {
		ask.message = errorMessage(err);
	} finally {
		ask.busy = false;
		await read();
		schedule();
	}
	return { ok, message: ask.message };
}
