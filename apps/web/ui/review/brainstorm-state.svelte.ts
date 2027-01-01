// What the Brainstorm box keeps between snapshots (the question being typed, whether an add is under way, what the last one reported) and the
// requests that write: the box's send (with the chat-engine add-on on: POST /api/ask/chat, a chat message and never a card; with it off: POST /api/brainstorm/add,
// a new ask card for the main session) and POST /api/brainstorm/move (Move to Brainstorm). All are the user's click; the add route itself sends nothing.

import { errorMessage } from '../lib/format.ts';
import { perDashboardKey, url } from '../lib/base.ts';
import { pageRefOf } from '../lib/page-ref.ts';
import { pageId } from '../lib/state.svelte.ts';
import { askAddedStatus } from './ask-answer-view.ts';
import { askAnswer, askSessionOn, relayAsk } from './ask-answer.svelte.ts';
import { retrySend, runSend, type SendDeps } from '../chat/chat-view.ts';
import type { PendingMessage } from '../chat/pending-rows.ts';
import { live } from '../lib/live.svelte.ts';
import { askQuestionOf, afterTransformRequest, parseAskTags, toggleAskTag, type AskTagState } from './review-view.ts';
import { JSON_HEADERS, postJson } from '../lib/post.ts';

const FOLD_KEY = 'dashboard.brainstormFolded';
function readFolded(): boolean {
	try {
		return localStorage.getItem(perDashboardKey(FOLD_KEY)) === '1';
	} catch {
		return false;
	}
}

const TAGS_KEY = 'dashboard.brainstormTags';
const tagsKey = (page: string) => perDashboardKey(`${TAGS_KEY}.${page}`);

class BrainstormState {
	/** The tag pills pressed, per page (a project page or a plan page), kept per dashboard in localStorage. */
	tags = $state<Record<string, AskTagState[]>>({});
	/** The saved selection, or `null` when none was saved (the list then shows Open only); an empty one is the user's choice to show all. Read in a derived, so it writes no state. */
	tagsOf(page: string): AskTagState[] | null {
		const pressed = this.tags[page];
		if (pressed) return pressed;
		try {
			const raw = localStorage.getItem(tagsKey(page));
			return raw === null ? null : parseAskTags(raw);
		} catch {
			return null;
		}
	}
	setTags(page: string, next: AskTagState[]): void {
		this.tags[page] = next;
		try {
			localStorage.setItem(tagsKey(page), next.join(','));
		} catch {}
	}
	/** Press or unpress one pill, starting from the pills pressed now (`current`). */
	toggleTag(page: string, current: readonly string[], tag: AskTagState): void {
		this.setTags(page, parseAskTags(toggleAskTag(current, tag).join(',')));
	}
	draft = $state('');
	/** Messages just sent to the Brainstorm session, shown as rows in its chat until the transcript holds them (ui/chat/pending-rows.ts, the Main session chat's mechanism). */
	pendingChats = $state.raw<readonly PendingMessage[]>([]);
	/** The highest row rev the Brainstorm chat has read: a pending message is held only by a row after it. */
	chatRev = 0;
	busy = $state(false);
	status = $state('');
	/** Whether the panel is folded to its heading; kept per dashboard in localStorage. */
	collapsed = $state(readFolded());
	/** Show all asks instead of the first few. */
	showAll = $state(false);
	toggleFold(): void {
		this.collapsed = !this.collapsed;
		try {
			localStorage.setItem(perDashboardKey(FOLD_KEY), this.collapsed ? '1' : '0');
		} catch {}
	}
}

export const brainstorm = new BrainstormState();

/**
 * The Brainstorm box's send, and the Sessions tab chat's (`box`): a plain chat message to the project's Brainstorm session (POST /api/ask/chat; the server starts the
 * session when none runs, on this click) and never a card. The answer shows in the Sessions tab's Brainstorm session chat; a card is made only by Save as card or by
 * the session when the user's words order it.
 */
export async function sendChat(box: { draft: string }): Promise<void> {
	if (!box.draft.trim()) {
		brainstorm.status = 'Write a message first.';
		return;
	}
	await runSend(chatDeps(box));
	askAnswer.kick += 1;
}

/** Retry on a pending Brainstorm chat message that was not sent. */
export async function retryChat(id: string): Promise<void> {
	const failed = brainstorm.pendingChats.find((message) => message.id === id);
	if (!failed || failed.state !== 'failed') return;
	await retrySend(chatDeps(brainstorm), failed);
	askAnswer.kick += 1;
}

/** The Main session chat's send flow over the Brainstorm chat's request: the row shows at the click, the answer's id lets the page read the server's queue for it. */
function chatDeps(box: { draft: string }): SendDeps {
	return {
		getDraft: () => box.draft,
		setDraft: (value) => (box.draft = value),
		getImages: () => [],
		setImages: () => {},
		addPending: (message) => (brainstorm.pendingChats = [...brainstorm.pendingChats, message]),
		updatePending: (id, patch) => (brainstorm.pendingChats = brainstorm.pendingChats.map((message) => (message.id === id ? { ...message, ...patch } : message))),
		setStatus: (text) => (brainstorm.status = text),
		refresh: () => {},
		currentRev: () => brainstorm.chatRev,
		now: () => new Date().toISOString(),
		post: async (text) => {
			const res = await fetch(url('/api/ask/chat'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(pageId), text, clientKey: crypto.randomUUID() }) });
			return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
		},
		statusOf: (result) => (result.ok ? 'Sent. Nothing is saved until you press Save as card.' : `Not sent: ${result.data.error || `HTTP ${result.status}`}`),
	};
}

/** The Brainstorm box's default send: the chat message above while the chat-engine add-on is on; with it off there is no session, so the question becomes an ask card (`addAsk`) the main session answers. */
export const sendFromPanel = (box: { draft: string }): Promise<void> => (askSessionOn() ? sendChat(box) : addAsk(box));

/** The add-on-off Ask button (or any box, `box`): adds the typed question as an ask on this page, through the same two guarded requests. The new card shows with the next snapshot. */
export async function addAsk(box: { draft: string } = brainstorm): Promise<void> {
	const asked = askQuestionOf(box.draft);
	if ('error' in asked) {
		brainstorm.status = `Not asked: ${asked.error}`;
		return;
	}
	brainstorm.busy = true;
	brainstorm.status = 'Adding...';
	try {
		const added = await postJson<{ id: string; trace: string; error?: string }>(url('/api/brainstorm/add'), { ...pageRefOf(pageId), question: asked.question });
		box.draft = '';
		// With the chat-engine add-on on, the same click asks the project's Brainstorm session (started first if it does not run); otherwise the main session answers.
		const relayed = askSessionOn();
		brainstorm.status = askAddedStatus({ relayed, error: relayed ? await relayAsk(pageId, added.id) : '' });
	} catch (err) {
		brainstorm.status = `Not asked: ${errorMessage(err)}`;
	}
	brainstorm.busy = false;
}

/** Move to Brainstorm on a Pending review card of `plan` (a plan id or `project:<id>`); throws the route's error text. */
export async function moveToBrainstorm(plan: string, id: string): Promise<void> {
	await postJson(url('/api/brainstorm/move'), { ...pageRefOf(plan), id });
}

/** The asks whose Turn into a task notice reached the main session, by id, from this page's click (the card itself records only the request). */
export const transformNotified = $state<Record<string, boolean>>({});

/** Turn into a task on an ask of `plan` (a plan id or `project:<id>`): the user's click; the card goes to pickup with the request recorded and the main session is sent the fourth notice. Throws the route's error text. */
export async function requestTransform(plan: string, id: string): Promise<void> {
	const reply = await postJson<{ requestedAt?: string; notified?: boolean; error?: string }>(url('/api/brainstorm/transform'), { ...pageRefOf(plan), id });
	transformNotified[id] = reply.notified === true;
	// The route answered, so the card is in pickup now: show it there in the same moment, without waiting for the next snapshot (which carries the same state).
	const at = reply.requestedAt ?? new Date().toISOString();
	const next = afterTransformRequest({ payload: live.payload, project: live.project }, id, at);
	live.payload = next.payload;
	live.project = next.project;
}

/** Mark ready / Reopen on an ask of `plan`: the user's own click (POST /api/brainstorm/ready; no message goes to any session). The next snapshot carries the new status. Throws the route's error text. */
export async function setAskStatus(plan: string, id: string, status: 'ready' | 'open'): Promise<void> {
	await postJson<{ error?: string }>(url('/api/brainstorm/ready'), { ...pageRefOf(plan), id, status });
}

/**
 * A comment the user just saved on `doc` (`pending:<id>`): when that is a live ask and the chat-engine add-on is on, the same click asks the Brainstorm session
 * about it, and its reply becomes the ask's next answer. The card is looked up in the page's snapshot (the page's own inbox, then each plan's), so the
 * request names the plan that holds it. A refusal shows in the Brainstorm box's line; the comment itself is already saved.
 */
export async function relayFollowUp(doc: string, commentId: string | undefined): Promise<void> {
	if (!commentId || !askSessionOn()) return;
	const found = askCardPage(doc);
	if (found === null) return;
	const refused = await relayAsk(found, doc.slice('pending:'.length), commentId);
	brainstorm.status = refused ? `Comment saved. The Brainstorm session could not take it (${refused}): the main session can still answer it.` : 'Comment saved. The Brainstorm session is answering it.';
}

/** The page (a plan id or `project:<id>`) whose inbox holds the live ask card `doc` (`pending:<id>`), looked up in the page's snapshot (its own inbox, then each plan's); null when `doc` is not an ask card. */
export function askCardPage(doc: string): string | null {
	if (!doc.startsWith('pending:')) return null;
	const id = doc.slice('pending:'.length);
	const own = (live.payload?.pending ?? []).find((item) => item.id === id);
	const inPlan = (live.project?.planInboxes ?? []).find((inbox) => inbox.pending.some((item) => item.id === id));
	const card = own ?? inPlan?.pending.find((item) => item.id === id);
	if (card?.kind !== 'ask') return null;
	return inPlan && !own ? inPlan.plan : pageId;
}
