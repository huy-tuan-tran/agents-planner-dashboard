// The Sub chats tab as plain decisions: what each peer window's header says (its name, its tasks, its workspace, its state, its last activity),
// where its transcript is read from, and where the task board's peer label points. No DOM and no state: ChatsTab.svelte, PeerWindow.svelte and
// chats-state.svelte.ts act on these.

import { pageQueryOf } from '../../lib/page-ref.ts';
import type { PeerSummary, PeerWindowState } from '../../lib/types.ts';
import { url } from '../../lib/base.ts';
import { planHref } from '../../lib/links.ts';

export { chatsRouteOf, countsOf, peerCountText, peerOfTaskWorker, peerWindowHref } from '../../lib/peer-refs.ts';

/** The words each window state shows on its chip. */
export const PEER_STATE_TEXT: Record<PeerWindowState, string> = {
	launching: 'launching',
	working: 'working',
	waiting: 'waiting on a prompt',
	done: 'reported done',
	failed: 'failed',
	closed: 'closed',
	exited: 'exited or lost',
	unknown: 'start unknown',
};

/** The chip's text: the state, marked when Orca could not be read on the last poll (the state is then the last known one). */
export const peerStateText = (peer: Pick<PeerSummary, 'state' | 'reachable'>): string => (peer.reachable ? PEER_STATE_TEXT[peer.state] : `${PEER_STATE_TEXT[peer.state]} (Orca not reachable)`);

/** The window's name: `peer ab12cd34`, or `plan session ab12cd34`. */
export const peerName = (peer: Pick<PeerSummary, 'role' | 'short'>): string => `${peer.role === 'plan-session' ? 'plan session' : 'peer'} ${peer.short}`;

/** Where its work happens: the checkout of another project repo, the main session's worktree, or the child worktree's name. */
export const workspaceText = (worktree: string, repo?: string): string => (repo ? `the checkout of repo ${repo}` : worktree === 'current' ? "the main session's worktree" : `worktree ${worktree}`);

/** The links to what a peer works on: a plan session's plan, or each task on its plan's board (a project's Tasks tab for a project's own tasks). */
export function taskLinks(peer: Pick<PeerSummary, 'role' | 'plan' | 'taskPlan' | 'tasks'>): { text: string; href: string }[] {
	if (peer.role === 'plan-session') return [{ text: `plan ${peer.plan}`, href: planHref(peer.plan) }];
	const project = /^project:([a-z0-9][a-z0-9-]{1,39})$/.exec(peer.taskPlan)?.[1];
	if (project) return peer.tasks.map((task) => ({ text: `${project} ${task}`, href: url(`/project/${encodeURIComponent(project)}#tasks/${encodeURIComponent(task)}`) }));
	return peer.tasks.map((task) => ({ text: `${peer.taskPlan} ${task}`, href: url(`/plan/${encodeURIComponent(peer.taskPlan)}#task-${encodeURIComponent(task)}`) }));
}

/** "last activity 10:42", or '' when its transcript was not found. */
export function lastActivityText(iso: string | null, now: Date = new Date()): string {
	if (!iso) return '';
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return '';
	const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	return at.toDateString() === now.toDateString() ? `last activity ${time}` : `last activity ${at.toLocaleDateString()} ${time}`;
}

/** GET /api/chat for one of a peer's sessions, from the page's own reference. */
export const peerChatUrl = (page: string, session: string, since: number, epoch: string): string => url(`/api/chat?${pageQueryOf(page)}&session=${encodeURIComponent(session)}&since=${since}&epoch=${encodeURIComponent(epoch)}`);

/** The anchor of a peer's window (peerWindowHref, in lib/peer-refs.ts, is the hash that opens it). */
export const peerWindowId = (short: string): string => `peer-${short}`;


/** What the tab says with no peer to show. */
export const EMPTY_CHATS_TEXT = 'No peer sessions. The main session opens them with peers.ts open; each one shows here, watch-only.';
