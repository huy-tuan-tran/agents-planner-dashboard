// Which items in pickup/ the main session has said it is working on. The signal is an explicit
// `pending.ts pickup <id> --note "..."` (trace event `item.picked-up`); the item stays in pickup/ until
// `pending.ts done`. Moving it back to review, to pickup again, or to done clears the signal, so an item
// the user sends round again needs a fresh one. An item with no activity under its trace for STUCK_AFTER_MS is
// "stuck": the hooks and the nudge list it again so it is not forgotten. Pure: no I/O.

import type { TraceEvent, WorkingEntry } from '../types/trace.ts';

const ITEM_TARGET_RE = /^pending:(.+)$/;
export const WORKING_ACTION = 'item.picked-up';
export const STUCK_AFTER_MS = 30 * 60 * 1000;
const CLEARS = new Set(['item.pickup', 'item.review', 'item.done', 'item.discard', 'item.withdraw', 'item.answered', 'item.supersede', 'item.resolve', 'item.reject']);

/** events (oldest first) -> Map<item id, { at, note, session, trace, lastActivityAt }> (lastActivityAt: the newest event of its trace) */
export function workingByItem(events: readonly TraceEvent[]): Map<string, WorkingEntry> {
	const working = new Map<string, WorkingEntry>();
	const lastByTrace = new Map<string, string>();
	for (const event of events) {
		if (event?.trace && event.at) lastByTrace.set(event.trace, event.at);
		const id = ITEM_TARGET_RE.exec(event?.target ?? '')?.[1];
		if (!id) continue;
		// lastActivityAt is filled in below, once every event of the trace has been seen.
		if (event.action === WORKING_ACTION) working.set(id, { at: event.at, note: String(event.detail ?? ''), session: String(event.session ?? ''), trace: String(event.trace ?? ''), lastActivityAt: event.at });
		else if (CLEARS.has(event.action)) working.delete(id);
	}
	for (const entry of working.values()) entry.lastActivityAt = (entry.trace && lastByTrace.get(entry.trace)) || entry.at;
	return working;
}

/** Picked up, but nothing has happened under its trace for STUCK_AFTER_MS. */
export const isStuck = (entry: (Pick<WorkingEntry, 'at'> & { lastActivityAt?: string }) | null | undefined, now: number = Date.now()): boolean => !!entry && now - new Date(entry.lastActivityAt || entry.at).getTime() > STUCK_AFTER_MS;

export const minutesSince = (iso: string, now: number = Date.now()): number => Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
