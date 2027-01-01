// The two requests a session summary card makes, both the user's own click: POST /api/pending/complete-session (Complete session: stamps the card and sends the
// fifth notice) and POST /api/chat/send with the Main session chat's Update status words (the same route and text as that button; no new notice kind).

import { url } from '../lib/base.ts';
import { pageRefOf } from '../lib/page-ref.ts';
import { live } from '../lib/live.svelte.ts';
import { STATUS_UPDATE_TEXT } from '../chat/chat-view.ts';
import { afterCompleteSessionRequest } from './summary-view.ts';
import { postJson } from '../lib/post.ts';

/** The summaries whose Complete session notice did not reach the main session, by id, with the route's reason (the card itself records only the click). */
export const completeNotifyError = $state<Record<string, string | undefined>>({});

/** Complete session on summary `id` of `plan` (a plan id or `project:<id>`); `resend` tells the main session again after a failed delivery. Throws the route's error text. */
export async function requestCompleteSession(plan: string, id: string, resend = false): Promise<void> {
	const reply = await postJson<{ requestedAt?: string; notified?: boolean; notifyError?: string; error?: string }>(url('/api/pending/complete-session'), { ...pageRefOf(plan), id, ...(resend ? { resend: true } : {}) });
	completeNotifyError[id] = reply.notified === true ? undefined : (reply.notifyError ?? 'no reply');
	const at = reply.requestedAt ?? new Date().toISOString();
	const next = afterCompleteSessionRequest({ payload: live.payload, project: live.project }, id, at);
	live.payload = next.payload;
	live.project = next.project;
}

/** Update status from a summary card: the Main session chat's own request (POST /api/chat/send, the words of STATUS_UPDATE_TEXT). Throws the route's error text. */
export async function requestStatusUpdate(plan: string): Promise<void> {
	await postJson(url('/api/chat/send'), { ...pageRefOf(plan), text: STATUS_UPDATE_TEXT });
}
