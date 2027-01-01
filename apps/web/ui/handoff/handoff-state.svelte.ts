// What the Refresh and handoff controls of a page share: GET /api/handoff, read while a control is on the page, and the three POSTs, each the
// user's own confirmed click (start, and on a failed card Complete, which runs the handoff again, or Discard, which drops it).

import type { HandoffSessionKind } from '@agent-planner/core/types/handoff.ts';
import type { HandoffStatusReply } from '@agent-planner/core/types/handoff-status.ts';
import { url } from '../lib/base.ts';
import { pageQueryOf, pageRefOf } from '../lib/page-ref.ts';
import { JSON_HEADERS } from '../lib/post.ts';
import { everyWhileShown } from '../lib/shown-interval.ts';
import { pageId } from '../lib/state.svelte.ts';
import { UNDER_WAY, UNREACHABLE, refusalText, startedText } from './handoff-view.ts';

/** Idle, and while a handoff moves (no faster than the chat's own 2 s poll). */
const POLL_MS = 6000;
const LIVE_POLL_MS = 2000;

class Handoffs {
	reply = $state.raw<HandoffStatusReply | null>(null);
	busy = $state(false);
	/** The line under a control: what the last click came to. */
	message = $state<Record<HandoffSessionKind, string>>({ main: '', brainstorm: '' });
}

export const handoffs = new Handoffs();

let readers = 0;
let stop: (() => void) | null = null;
let interval = 0;
let reading: Promise<void> | null = null;

const moving = (): boolean => [handoffs.reply?.main, handoffs.reply?.brainstorm].some((status) => status?.live && status.live.state.step !== 'failed');

function schedule(): void {
	const want = readers === 0 ? 0 : moving() ? LIVE_POLL_MS : POLL_MS;
	if (want === interval) return;
	interval = want;
	stop?.();
	stop = want ? everyWhileShown(() => void read(), want) : null;
}

/** One read at a time: a call while one is out waits for that one. */
function read(): Promise<void> {
	reading ??= fetchStatus().finally(() => {
		reading = null;
		schedule();
	});
	return reading;
}

/** The card under way says it from here on, so what the click came to is not shown again once the handoff is over. */
function forgetTold(): void {
	for (const kind of ['main', 'brainstorm'] as const) if (handoffs.reply?.[kind]?.live) handoffs.message[kind] = '';
}

async function fetchStatus(): Promise<void> {
	try {
		const res = await fetch(url(`/api/handoff?${pageQueryOf(pageId)}`));
		// An older server has no such route: the page then shows no button.
		if (res.ok) {
			handoffs.reply = await res.json();
			forgetTold();
		}
		else if (res.status === 404) handoffs.reply = null;
	} catch {
		// the next poll tries again
	}
}

/** A control came onto the page. -> its leave. */
export function watchHandoffs(): () => void {
	readers += 1;
	if (readers === 1) void read();
	return () => {
		readers -= 1;
		schedule();
	};
}

async function post<Reply extends { error?: string }>(route: string, body: object): Promise<{ ok: true; data: Reply } | { ok: false; error: string }> {
	try {
		const res = await fetch(route, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(pageId), ...body }) });
		const data: Reply = await res.json().catch(() => ({}) as Reply);
		return res.ok ? { ok: true, data } : { ok: false, error: refusalText(res.status, data.error) };
	} catch {
		return { ok: false, error: UNREACHABLE };
	}
}

function markUnderWay(kind: HandoffSessionKind): void {
	const status = handoffs.reply?.[kind];
	if (handoffs.reply && status) handoffs.reply = { ...handoffs.reply, [kind]: { ...status, available: false, why: UNDER_WAY } };
}

export async function startHandoff(kind: HandoffSessionKind): Promise<void> {
	handoffs.busy = true;
	handoffs.message[kind] = '';
	const result = await post<{ changed?: boolean; error?: string }>(url('/api/handoff/start'), { kind });
	handoffs.message[kind] = result.ok ? startedText(result.data.changed) : result.error;
	// A read already out was asked before the start: wait for it, then keep the button off until a later read says more.
	await reading;
	if (result.ok) markUnderWay(kind);
	await read();
	handoffs.busy = false;
}

/** The user's Complete (`close`: run it again) or Discard on a failed handoff card. -> the line to show. */
export async function moveFailedHandoff(id: string, to: 'close' | 'discard'): Promise<string> {
	const result = await post(url('/api/pending/move'), { id, to });
	if (!result.ok) return result.error;
	await reading;
	await read();
	return to === 'close' ? 'Running the handoff again.' : 'Handoff discarded.';
}
