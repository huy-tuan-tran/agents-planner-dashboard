// The one place a ticket's Approve and Reject call POST /api/pending/move (the sidebar and the detail page both use it), only for the user's
// own click on a confirm button. Approve is the move to pickup, which also messages the project's main session its fixed sentence (the third
// approved exception in the repo's AGENTS.md); Reject is Discard.

import { errorMessage } from '../lib/format.ts';
import { pageRefOf } from '../lib/page-ref.ts';
import type { ErrorReply, MoveReply } from '../lib/types.ts';
import { approveNotice } from './review-view.ts';
import { url } from '../lib/base.ts';
import { JSON_HEADERS } from '../lib/post.ts';

export interface DecisionResult {
	ok: boolean;
	/** The Approve notice on success ('' when the reply says nothing about the message), the failure line otherwise. */
	text: string;
}

async function postMove<Reply extends ErrorReply>(plan: string, body: object): Promise<Reply> {
	const res = await fetch(url('/api/pending/move'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(plan), ...body }) });
	const data: Reply = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
	return data;
}

export async function approveItem(plan: string, id: string): Promise<DecisionResult> {
	try {
		const data = await postMove<MoveReply>(plan, { id });
		return { ok: true, text: data.notified !== undefined ? approveNotice(data.notified, data.notifyError) : '' };
	} catch (err) {
		return { ok: false, text: `Not moved: ${errorMessage(err)}` };
	}
}

export async function rejectItem(plan: string, id: string): Promise<DecisionResult> {
	try {
		await postMove(plan, { id, to: 'discard' });
		return { ok: true, text: '' };
	} catch (err) {
		return { ok: false, text: `Not discarded: ${errorMessage(err)}` };
	}
}
