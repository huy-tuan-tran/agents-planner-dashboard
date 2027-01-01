// The Brainstorm session's chat in the Sessions tab: GET /api/ask?rows=1 polled while the area is on the page, and its two writes, both the user's own: a plain
// discussion message (POST /api/ask/chat, no card) and Save as card (POST /api/ask/save: the server builds the card from the session's own rows, the page
// sends at most a title).

import { tick } from 'svelte';
import { url } from '../../lib/base.ts';
import { everyWhileShown } from '../../lib/shown-interval.ts';
import { pageQueryOf } from '../../lib/page-ref.ts';
import { pageId } from '../../lib/state.svelte.ts';
import type { ChatRow } from '../../lib/types.ts';
import { errorMessage } from '../../lib/format.ts';
import { pageRefOf } from '../../lib/page-ref.ts';
import { brainstorm } from '../../review/brainstorm-state.svelte.ts';
import { highestRev, isNearEnd, nextRows } from '../../chat/chat-view.ts';
import type { AskSkill } from '@agent-planner/core/domain/slash-commands.ts';
import { askShownRows, type AskRowsReply } from './ask-view.ts';
import { unheldPending, withServerChats } from '../../chat/pending-rows.ts';
import { JSON_HEADERS } from '../../lib/post.ts';

const POLL_MS = 1500;
/** The skills are read from disk by the server, so the page asks for them on the first poll and then about every 30 seconds. */
const SKILLS_EVERY = 20;
let polls = 0;

class AskLog {
	rows = $state.raw<readonly ChatRow[]>([]);
	reply = $state.raw<AskRowsReply | null>(null);
	/** False when the server says the add-on is off or the page is in no project. */
	available = $state(true);
	draft = $state('');
	/** The skills of the `/` menu: read with the first poll and again every SKILLS_EVERY polls. */
	skills = $state.raw<readonly AskSkill[]>([]);
}

export const askLog = new AskLog();
let since = 0;
let epoch = '';
let stop: (() => void) | undefined;

export async function readAskLog(): Promise<void> {
	try {
		const withSkills = polls++ % SKILLS_EVERY === 0;
		const res = await fetch(url(`/api/ask?${pageQueryOf(pageId)}&rows=1&since=${since}&epoch=${encodeURIComponent(epoch)}${withSkills ? '&skills=1' : ''}`));
		askLog.available = res.ok;
		if (!res.ok) return;
		const data: AskRowsReply = await res.json();
		const log = document.getElementById('ask-log');
		const follow = data.reset || (log !== null && isNearEnd(log));
		askLog.reply = data;
		if (data.skills) askLog.skills = data.skills;
		askLog.rows = nextRows(askLog.rows, data);
		epoch = data.epoch;
		since = highestRev(askLog.rows);
		brainstorm.chatRev = since;
		// A message sent from here or the Brainstorm box leaves its row when the transcript holds it; until then the server's queue list says whether it waits.
		brainstorm.pendingChats = unheldPending(askShownRows(askLog.rows), withServerChats(brainstorm.pendingChats, data.chats ?? []));
		if (follow && log) {
			await tick();
			log.scrollTop = log.scrollHeight;
		}
	} catch {
		// the next poll tries again
	}
}

export function startAskLog(): void {
	void readAskLog();
	stop ??= everyWhileShown(() => void readAskLog(), POLL_MS);
}

export function stopAskLog(): void {
	stop?.();
	stop = undefined;
}

async function post(route: string, body: object): Promise<{ ok: boolean; data: { error?: string; id?: string } }> {
	const res = await fetch(route, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(pageId), ...body }) });
	return { ok: res.ok, data: await res.json().catch(() => ({})) };
}

/** The Brainstorm session chat's send: the one chat request the Brainstorm box shares (review/brainstorm-state.svelte.ts). */
export { retryChat, sendChat } from '../../review/brainstorm-state.svelte.ts';

/** Save as card: one ask card from the discussion since the last save (an optional typed title); -> the card's id, or '' with the reason in the status line. */
export async function saveAsCard(title: string): Promise<string> {
	brainstorm.status = 'Saving...';
	try {
		const { ok, data } = await post(url('/api/ask/save'), title ? { title } : {});
		if (!ok || !data.id) throw new Error(data.error ?? 'the request failed');
		brainstorm.status = 'Saved as an ask card in Brainstorm.';
		return data.id;
	} catch (err) {
		brainstorm.status = `Not saved: ${errorMessage(err)}`;
		return '';
	}
}

/** The Save as card button, in the Sessions tab chat and the Brainstorm box: asks for an optional title, then saves. */
export async function saveWithTitle(): Promise<void> {
	const title = window.prompt('Card title (optional; the first message is the question by default)', '');
	if (title === null) return;
	await saveAsCard(title.trim());
}
