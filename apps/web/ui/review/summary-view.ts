// The pure side of a session summary card's own buttons: Complete session (the user's click that has the main session wrap the session up) and Update status
// (the Main session chat's own button, the same route and words). specs/addons/autopilot.md, "The session summary".

import type { InboxItem } from '../lib/types.ts';

/** The confirm step of Complete session: what the click does, said before it is sent. */
export const COMPLETE_SESSION_TEXT = 'Complete this session? The main session is sent one message and runs the wrap-up: the docs and harness pass, one eval, the verify results, the full tests. It then closes this card with the result attached.';

/** What the card says while the wrap-up runs (the stamp is the click's time). */
export const completingText = (at: string): string => `Completing session… (started ${at ? new Date(at).toLocaleTimeString() : 'just now'})`;
/** A failed delivery: why, and that Send again is there. */
export const completeNotSentText = (error: string | undefined): string => `The main session could not be messaged (${error ?? 'no reply'}): it sees the request at its next prompt, or press Send again.`;

/** Mark read stays for a session the user does not want wrapped up; it is not offered once Complete session was pressed (the main session closes the card then). */

/** The inbox with Complete session applied to summary `id` as the server answered it (`at`: the click's time), as the next snapshot will show it. */
export function withCompleteSessionRequested<Item extends InboxItem>(items: readonly Item[], id: string, at: string): Item[] {
	return items.map((item) => (item.id === id && item.kind === 'summary' && item.status !== 'done' ? { ...item, completeSessionRequested: at } : item));
}

type Snapshots<Payload, Project> = { payload: Payload | null; project: Project | null };

/** The page's two snapshots with Complete session applied to summary `id`. */
export function afterCompleteSessionRequest<Payload extends { pending?: InboxItem[] | undefined }, Project extends { planInboxes: { pending: InboxItem[] }[] }>(snapshots: Snapshots<Payload, Project>, id: string, at: string): Snapshots<Payload, Project> {
	return {
		payload: snapshots.payload ? { ...snapshots.payload, pending: withCompleteSessionRequested(snapshots.payload.pending ?? [], id, at) } : null,
		project: snapshots.project ? { ...snapshots.project, planInboxes: snapshots.project.planInboxes.map((inbox) => ({ ...inbox, pending: withCompleteSessionRequested(inbox.pending, id, at) })) } : null,
	};
}
