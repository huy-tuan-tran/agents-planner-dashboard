// The few peer facts the core pages read from the payload's `peers` (which the server leaves empty while the peers add-on is off): the Sub chats
// deep link, the count text of a card and the header, and the link from a task's worker label to its peer's window. The tab itself is the add-on's
// (addons/peers/); these helpers are pure and draw nothing.

import type { PeerCounts, PeerSummary } from './types.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** The window a deep link opens: `#chats` (the tab), `#chats/<short>` (that peer's window). Null for any other hash. */
export function chatsRouteOf(hash: string): { peer: string | null } | null {
	const match = /^#chats(?:\/([0-9a-f]{8}))?$/.exec(hash);
	return match ? { peer: match[1] ?? null } : null;
}

/** The hash that opens a peer's window. */
export const peerWindowHref = (short: string): string => `#chats/${short}`;

/** The window of the peer a task's worker label names (a peer task's `agent` is the peer session's id), or null. */
export function peerOfTaskWorker(peers: readonly PeerSummary[], task: { agent?: string; agent_kind?: string }): PeerSummary | null {
	if (task.agent_kind !== 'peer' || !task.agent) return null;
	return peers.find((peer) => peer.sessions.includes(task.agent ?? '')) ?? null;
}

/** "2 peers", "1 peer, 1 waiting": the header's and the plan card's count; '' with none open. */
export function peerCountText(counts: PeerCounts | undefined): string {
	if (!counts?.open) return '';
	return `${plural(counts.open, 'peer')}${counts.waiting ? `, ${counts.waiting} waiting` : ''}`;
}

/** The counts the header shows, from the page's own peers. */
export function countsOf(peers: readonly PeerSummary[]): PeerCounts {
	const open = peers.filter((peer) => peer.unfinished);
	return { open: open.length, waiting: open.filter((peer) => peer.state === 'waiting').length };
}
