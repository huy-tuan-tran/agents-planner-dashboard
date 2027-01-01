// The "Tell main session to pick up" button's decisions, with no DOM: whether it is on and what its tooltip and note say, and how a send
// result reads. The send itself is in review-state.svelte.ts.

import { isStuck } from '@agent-planner/core/domain/working.ts';
import type { InboxItem, NudgeReply, PlanSummary, StatePayload } from '../lib/types.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

export const NUDGE_NOT_CONFIRMED: Record<string, string> = {
	'stuck-in-input': 'Typed into the main session, but the text looks stuck in its input box: press Enter in that terminal.',
	'waiting-on-prompt': 'Typed, but the main session is waiting on a prompt (permission or menu): answer it in that terminal.',
	unknown: 'Typed into the main session, but it did not appear in its transcript, so I cannot confirm it was submitted. Check that terminal.',
};

export interface NudgeButtonView {
	disabled: boolean;
	title: string;
	/** The line beside the button: why it is off, or that auto-nudge is on. */
	note: string;
}

/** What an item in pickup needs from the main session: waiting for it, or picked up but stuck (nothing has happened under its trace for long). */
export const needsPickup = (item: Pick<InboxItem, 'status' | 'working'>, now: number): boolean => item.status === 'pickup' && (!item.working || isStuck(item.working, now));

type NudgeInput = { pending?: readonly Pick<InboxItem, 'status' | 'working'>[]; plans?: readonly Pick<PlanSummary, 'id' | 'main'>[]; daemon?: Pick<StatePayload['daemon'], 'autoNudge'> };

/** With no snapshot yet the button is off and says nothing. */
export function nudgeButtonView(payload: NudgeInput | null, plan: string, now: number = Date.now()): NudgeButtonView {
	if (!payload) return { disabled: true, title: '', note: '' };
	const waiting = (payload.pending ?? []).filter((item) => needsPickup(item, now)).length;
	const main = (payload.plans ?? []).find((entry) => entry.id === plan)?.main;
	const alive = main?.state === 'alive';
	let title = `Sends a short fixed message to main session ${main?.sessionShort} through the Main session chat, and shows it there`;
	if (waiting === 0) title = 'Nothing is waiting in pickup';
	else if (!alive) title = 'The main session is not alive: start or restore it first';
	let note = payload.daemon?.autoNudge ? 'Auto-nudge is ON: a new item reaching pickup is sent to the main session by itself.' : '';
	if (waiting > 0 && !alive) note = `The button is off because the main session is ${main?.state === 'none' ? 'not registered' : 'not alive'}: tell it yourself, or restore it first.`;
	return { disabled: waiting === 0 || !alive, title, note };
}

/** A POST's outcome as the button reads it: the reply body is whatever JSON came back (an empty object when none did). */
export interface NudgeResult {
	ok: boolean;
	status: number;
	data: NudgeReply;
}

const itemCount = (items: number | undefined): string => plural(items as number, 'item');

export function nudgeResultText({ ok, status, data }: NudgeResult): string {
	if (!ok) return `Not sent: ${data.error || `HTTP ${status}`}`;
	// A chat session has no terminal: it took the message (delivered), or takes it after its current turn (queued).
	if (data.via === 'chat' && data.state === 'delivered') return `Delivered to chat session ${data.mainSession}: it will pick up ${itemCount(data.items)}.`;
	if (data.via === 'chat' && data.state === 'queued') return `Queued for chat session ${data.mainSession}: it picks up ${itemCount(data.items)} after its current turn.`;
	if (data.state === 'queued') return `Queued for main session ${data.mainSession} via ${data.via}: it is busy and picks up ${itemCount(data.items)} after its current step.`;
	if (data.submitted) return `Submitted to main session ${data.mainSession} via ${data.via} (seen in its transcript): it will pick up ${plural(data.items as number, 'item')}.`;
	return `${NUDGE_NOT_CONFIRMED[data.state ?? ''] ?? NUDGE_NOT_CONFIRMED.unknown}${data.enterRepeated ? ' Enter was pressed a second time.' : ''}`;
}

/** The main session's screen is shown only when a send to a terminal went through but could not be confirmed; a chat session has none. */
export const screenToShow = ({ ok, data }: NudgeResult): string[] => (ok && !data.submitted && data.via !== 'chat' ? (data.screenTail ?? []) : []);
