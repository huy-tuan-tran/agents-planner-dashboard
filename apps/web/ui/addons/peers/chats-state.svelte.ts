// What the Sub chats tab keeps between polls: each peer session's rows (read only, GET /api/chat?...&session=<id>) and the Show in Orca status.
// It polls only while the tab is shown, every session of every peer the page shows: a session that did not change answers with no rows.

import { errorMessage } from '../../lib/format.ts';
import { pageRefOf } from '../../lib/page-ref.ts';
import { pageId } from '../../lib/state.svelte.ts';
import type { ChatRow, ErrorReply, PeerChatReply, PeerSummary } from '../../lib/types.ts';
import { highestRev, nextRows } from '../../chat/chat-view.ts';
import { peerChatUrl } from './chats-view.ts';
import { url } from '../../lib/base.ts';
import { JSON_HEADERS } from '../../lib/post.ts';

const POLL_MS = 3000;

/** One peer session's conversation as the page holds it. */
interface SessionChat {
	rows: readonly ChatRow[];
	epoch: string;
	/** Set when the last read failed (the transcript is not found yet, or the server refused). */
	error: string;
}

class ChatsView {
	/** By session id. Replaced whole on each change, so a window re-renders only for its own sessions. */
	sessions = $state.raw<ReadonlyMap<string, SessionChat>>(new Map());
	/** By peer short id: what Show in Orca answered. */
	showStatus = $state.raw<ReadonlyMap<string, string>>(new Map());
}

export const chatsView = new ChatsView();

let timer: ReturnType<typeof setInterval> | undefined;
let fetching = false;
let watched: readonly PeerSummary[] = [];

async function readSession(session: string): Promise<void> {
	const held = chatsView.sessions.get(session);
	const since = held ? highestRev(held.rows) : 0;
	let next: SessionChat;
	try {
		const res = await fetch(peerChatUrl(pageId, session, since, held?.epoch ?? ''));
		if (!res.ok) next = { rows: held?.rows ?? [], epoch: held?.epoch ?? '', error: res.status === 404 ? 'This session is not linked to a peer of this page.' : `HTTP ${res.status}` };
		else {
			const data = (await res.json()) as PeerChatReply;
			if (!data.reset && data.rows.length === 0 && held && !held.error) return;
			next = { rows: nextRows(held?.rows ?? [], data), epoch: data.epoch, error: '' };
		}
	} catch (err) {
		next = { rows: held?.rows ?? [], epoch: held?.epoch ?? '', error: errorMessage(err) };
	}
	chatsView.sessions = new Map([...chatsView.sessions, [session, next]]);
}

async function poll(): Promise<void> {
	if (fetching || document.hidden) return;
	fetching = true;
	try {
		for (const session of watched.flatMap((peer) => peer.sessions)) await readSession(session);
	} finally {
		fetching = false;
	}
}

/** The peers the tab shows now (each snapshot), and whether the tab is shown: it polls only then. */
export function watchPeers(peers: readonly PeerSummary[], shown: boolean): void {
	watched = peers;
	if (shown && !timer) {
		void poll();
		timer = setInterval(() => void poll(), POLL_MS);
	} else if (!shown && timer) {
		clearInterval(timer);
		timer = undefined;
	}
}

/** Show in Orca: switches Orca to the peer's terminal (POST /api/peers/show), on this click only. */
export async function showInOrca(peer: PeerSummary): Promise<void> {
	const session = peer.sessions.at(-1);
	if (!session) return;
	let text: string;
	try {
		const res = await fetch(url('/api/peers/show'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ ...pageRefOf(pageId), session }) });
		text = res.ok ? 'Switched Orca to its terminal.' : ((await res.json()) as ErrorReply).error || `HTTP ${res.status}`;
	} catch (err) {
		text = errorMessage(err);
	}
	chatsView.showStatus = new Map([...chatsView.showStatus, [peer.short, text]]);
}
