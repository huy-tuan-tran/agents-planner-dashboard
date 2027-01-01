// What the pick-up button keeps between snapshots (the line its last send reported, whether a send is under way, the main session's
// screen when a send was not confirmed) and the send itself. The one place that calls POST /api/pickup/nudge, and only for the user's click.

import { errorMessage } from '../lib/format.ts';
import { pageId } from '../lib/state.svelte.ts';
import { pageRefOf } from '../lib/page-ref.ts';
import type { NudgeReply } from '../lib/types.ts';
import { chat } from '../chat/chat-state.svelte.ts';
import type { NudgeResult } from './nudge-view.ts';
import { nudgeResultText, screenToShow } from './nudge-view.ts';
import { url } from '../lib/base.ts';
import { JSON_HEADERS } from '../lib/post.ts';

class NudgeState {
	status = $state('');
	busy = $state(false);
	/** The last lines of the main session's terminal; empty hides the fold. */
	screen = $state.raw<readonly string[]>([]);
}

export const nudge = new NudgeState();

async function post(): Promise<NudgeResult> {
	const res = await fetch(url('/api/pickup/nudge'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(pageRefOf(pageId)) });
	const data: NudgeReply = await res.json().catch(() => ({}));
	return { ok: res.ok, status: res.status, data };
}

/** The button's click: types one fixed sentence into the plan's main session, then says how it went here and in the Main session chat. */
export async function sendNudge(): Promise<void> {
	nudge.busy = true;
	nudge.status = 'Sending...';
	try {
		const result = await post();
		nudge.status = nudgeResultText(result);
		nudge.screen = screenToShow(result);
		// The sentence is an ordinary user prompt, so it also appears in the chat; say how it went there too.
		chat.note(nudge.status);
		chat.onPush();
	} catch (err) {
		nudge.status = `Not sent: ${errorMessage(err)}`;
	}
	nudge.busy = false;
}
