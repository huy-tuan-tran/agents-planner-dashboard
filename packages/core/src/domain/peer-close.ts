// Which peers are finished but still open, and the line that tells their opener to close them (specs/addons/peers.md,
// Cleanup). plans.ts status done, plan.ts drift, the Stop hook and the session-start lines all print it, so a merged peer is closed in the turn
// its branch is merged rather than when the user asks. Only git is read (the worktree list and merge-base): no Orca call, so a hook can use it.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { cliCommand } from './commands.ts';
import { peerCounts, peerTasksLabel, type UnfinishedTasks } from './peer-state.ts';
import type { MainSessionOwner, PeerEntry, WorkerObservation } from '../types/sessions.ts';

export interface OpenPeer {
	peer: PeerEntry;
	/** No task of its plan (a plan session) or of its own (a task peer) is left. */
	finished: boolean;
	/** Its child worktree's branch is in the checkout's HEAD; true when the worktree is gone or the peer worked in the opener's worktree. */
	merged: boolean;
	/** The checkout's branch, for the line. */
	base: string;
}

const git = (cwd: string, args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 5000 });

/** The folders of the checkout's git worktrees by folder name (Orca names a child worktree's folder after it), or null when git cannot say. */
function worktreeFolders(checkout: string): Map<string, string> | null {
	const listed = git(checkout, ['worktree', 'list', '--porcelain']);
	if (listed.status !== 0) return null;
	return new Map(listed.stdout.split('\n').flatMap((line) => (line.startsWith('worktree ') ? [line.slice('worktree '.length)] : [])).map((folder) => [path.basename(folder), folder]));
}

/** Each peer with whether it is finished and, for a child worktree, whether its branch is merged into `checkout`'s HEAD. */
export function openPeers(peers: readonly PeerEntry[], unfinished: UnfinishedTasks, checkout: string, now: number = Date.now()): OpenPeer[] {
	if (!peers.length) return [];
	const folders = peers.some((peer) => peer.worktree !== 'current' && !peerCounts(peer, unfinished, now)) ? worktreeFolders(checkout) : null;
	const base = folders ? git(checkout, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout.trim() || 'this checkout' : 'this checkout';
	return peers.map((peer) => {
		const finished = !peerCounts(peer, unfinished, now);
		if (!finished || peer.worktree === 'current') return { peer, finished, merged: peer.worktree === 'current', base };
		const folder = folders?.get(peer.worktree);
		if (!folders) return { peer, finished, merged: false, base };
		if (!folder) return { peer, finished, merged: true, base };
		const commit = git(folder, ['rev-parse', 'HEAD']).stdout.trim();
		return { peer, finished, merged: Boolean(commit) && git(checkout, ['merge-base', '--is-ancestor', commit, 'HEAD']).status === 0, base };
	});
}

/** The finished peers whose child worktree's branch is merged: each one is left over until its opener runs peers.ts close. */
export const closablePeers = (open: readonly OpenPeer[]): OpenPeer[] => open.filter((entry) => entry.finished && entry.merged && entry.peer.worktree !== 'current');

/**
 * A worker Orca gave up on: its dispatch settled as `abandoned` or `failed` and its terminal no longer live (lost when Orca restarted). It will
 * never send worker_done, so `peers.ts close` treats it as finished and `peers.ts open` for its tasks retries it (--retry-of) in its worktree.
 */
export const lostWorker = (worker: WorkerObservation): boolean => (worker.state === 'abandoned' || worker.state === 'failed') && worker.liveness !== 'live';

/** A worker that does no more work: Orca released its terminal, it reported (succeeded) or failed, or Orca lost it (lostWorker). */
export const finishedWorker = (worker: WorkerObservation): boolean => worker.terminalState === 'released' || worker.state === 'succeeded' || worker.state === 'failed' || lostWorker(worker);

/** How a line names a peer's owner. */
export const ownerName = (owner: MainSessionOwner): string => `${owner.kind} ${owner.id}`;

export function describeOpenPeer(peer: PeerEntry): string {
	if (peer.delegate) return `delegated session for ${peerTasksLabel(peer.taskPlan)} ${peer.tasks.join(', ')} (${peer.key.slice(0, 8)}, worktree ${peer.delegate.folder})`;
	const what = peer.role === 'plan-session' ? `plan session for plan ${peer.plan}` : `peer for ${peerTasksLabel(peer.taskPlan)} ${peer.tasks.join(', ')}`;
	return `${what} (${peer.key.slice(0, 8)}, ${peer.repo ? `the checkout of repo ${peer.repo}` : peer.worktree === 'current' ? "the opener's worktree" : `child worktree ${peer.worktree}`})`;
}

export const closeCommand = (peer: PeerEntry): string => `${cliCommand('peers')} close ${peer.key} --trace new`;

/** The line for a finished peer whose branch is merged: close it now, in this turn, without asking the user. */
export function closeLine(entry: OpenPeer): string {
	return `FINISHED PEER STILL OPEN: the ${describeOpenPeer(entry.peer)} is done and its branch is merged into ${entry.base}. ${ownerName(entry.peer.owner)}'s main session closes it now, in this turn, without asking the user (it releases the Orca worker and removes the worktree): \`${closeCommand(entry.peer)}\``;
}

/** What to do about one peer of a plan just marked done: close it, merge then close it, or let Orca release it. */
export function doneLine(entry: OpenPeer): string {
	const what = describeOpenPeer(entry.peer);
	if (entry.peer.delegate) return `the ${what} is still open: read its report, then close it: \`${closeCommand(entry.peer)}\``;
	if (entry.peer.worktree === 'current') return `the ${what} is still open: Orca releases it about 2 minutes after its worker_done, or close it now: \`${closeCommand(entry.peer)}\``;
	if (entry.merged) return `the ${what} is still open and its branch is merged: close it now, in this turn, without asking the user: \`${closeCommand(entry.peer)}\``;
	return `the ${what} is still open and its branch ${entry.peer.worktree} is not merged into ${entry.base}: merge it, then close it in the same turn: \`${closeCommand(entry.peer)}\``;
}
