// The state of the asks the Brainstorm session is answering, and the one request that sends it an ask (POST /api/ask/answer, the user's own click on Ask or on
// Add comment of an ask card). The header control of the chat-engine add-on (addons/chat-engine/AskSessionBar.svelte) reads GET /api/ask and fills
// `jobs`; the cards read it to show "answering...". Nothing here sends on its own.

import { url } from '../lib/base.ts';
import { pageAddonOn } from '../lib/addon-switch.ts';
import { errorMessage } from '../lib/format.ts';
import { pageRefOf } from '../lib/page-ref.ts';
import { relayBody, relayWanted, type AskAnswering } from './ask-answer-view.ts';
import { JSON_HEADERS } from '../lib/post.ts';

class AskAnswerState {
	jobs = $state<AskAnswering[]>([]);
	/** Bumped by a request, so the header control reads at once. */
	kick = $state(0);
}

export const askAnswer = new AskAnswerState();

/** Whether asks go to the Brainstorm session now (the chat-engine add-on is on). */
export const askSessionOn = (): boolean => relayWanted(pageAddonOn('chat-engine'));

/** Sends the card (or one of its open comments) to the project's Brainstorm session; '' when taken, else the reason. `page` is a plan id or `project:<id>`. */
export async function relayAsk(page: string, id: string, comment?: string): Promise<string> {
	try {
		const res = await fetch(url('/api/ask/answer'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(relayBody(pageRefOf(page), id, comment)) });
		const reply: { error?: string } = await res.json().catch(() => ({}));
		askAnswer.kick += 1;
		return res.ok ? '' : (reply.error ?? `the request failed (${res.status})`);
	} catch (err) {
		return errorMessage(err);
	}
}
