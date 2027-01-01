// The peer lines the hooks print. A linked task peer gets one line about its own tasks on each prompt. A main session gets the resume line
// while its owner's Orca run has peers with work left: after a shutdown, a takeover or a compaction this line is what tells it, and the hooks
// cannot see the server's memory, so they read plan.json.

import path from 'node:path';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { closablePeers, closeLine, openPeers, ownerName } from '@agent-planner/core/domain/peer-close.ts';
import { peerCounts, peerTasksLabel, unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { projectRoot } from '@agent-planner/core/storage/locations.ts';
import { ownerEntry } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionOwner, PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';

/** The one line a linked task peer gets on each prompt; a delegated session's holds what a compaction must not lose. */
export function peerReminderLine(peer: PeerEntry, base = ''): string {
	if (peer.delegate) {
		return `[agent-planner peer ${peer.key.slice(0, 8)}] You are a delegated session for ${peerTasksLabel(peer.taskPlan)}, task${peer.tasks.length > 1 ? 's' : ''} ${peer.tasks.join(', ')}: your brief is ${path.join(base, '.runtime', 'delegates', peer.key, 'brief.md')}. Work only in ${peer.delegate.folder} on branch ${peer.delegate.branch}; never merge, push or answer for the user. Report with \`${cliCommand('peers')} report ${peer.key} --body-file <path> --trace ${peer.trace}\` before any message to the main session.`;
	}
	return `[agent-planner peer ${peer.key.slice(0, 8)}] You are a peer session of ${peerTasksLabel(peer.taskPlan)}, task${peer.tasks.length > 1 ? 's' : ''} ${peer.tasks.join(', ')}, opened by ${ownerName(peer.owner)}'s main session: work only these and their owned files, report with Orca's worker_done (ask with Orca's ask), and leave the board to that main session.`;
}

/**
 * The resume line for the main session of `owner`, or '' while its Orca run has no peer with work left. It names the Run, the two Orca commands
 * that resume coordinating it, and (for a project) the plan sessions it opened.
 */
export function resumeLine(base: string, registry: SessionRegistry, owner: MainSessionOwner, now: number = Date.now()): string {
	return [orcaRunLine(base, registry, owner, now), delegatedLine(registry, owner)].filter(Boolean).join('\n');
}

const statusCommand = (owner: MainSessionOwner): string => `${cliCommand('peers')} status --${owner.kind} ${owner.id}`;
const ownerTitle = (owner: MainSessionOwner): string => (owner.kind === 'plan' ? `Plan ${owner.id}` : `Project ${owner.id}`);

/** Every delegated session still open, whatever its tasks say: it is closed only by the main session, after its report. */
function delegatedLine(registry: SessionRegistry, owner: MainSessionOwner): string {
	const delegated = Object.values(ownerEntry(registry, owner)?.peers ?? {}).filter((peer) => peer.delegate);
	if (!delegated.length) return '';
	const each = delegated.map((peer) => `delegated session ${peer.key.slice(0, 8)} (${peer.taskPlan} ${peer.tasks.join(', ')}, ${peer.delegate?.reportedAt ? 'reported' : peer.delegate?.confirmedAt ? 'working' : 'not confirmed'})`);
	return `[dashboard] ${ownerTitle(owner)} has ${each.join('; ')}: its tasks and worktree are its own until you close it. \`${statusCommand(owner)}\` is the truth about it, not your memory.`;
}

function orcaRunLine(base: string, registry: SessionRegistry, owner: MainSessionOwner, now: number): string {
	const entry = ownerEntry(registry, owner);
	const run = entry?.orcaRun;
	if (!entry || !run) return '';
	const unfinished = unfinishedTasksOnDisk(base);
	// A delegated session with no dispatch is not in the Run.
	const open = Object.values(entry.peers ?? {}).filter((peer) => (!peer.delegate || peer.dispatchIds.length) && peerCounts(peer, unfinished, now));
	if (open.length === 0) return '';
	const planSessions = open.filter((peer) => peer.role === 'plan-session').map((peer) => peer.plan);
	const taskPeers = open.filter((peer) => peer.role === 'task-peer').map((peer) => `${peer.taskPlan} ${peer.tasks.join(', ')}`);
	const which = [planSessions.length ? `plan sessions: ${planSessions.join(', ')}` : '', taskPeers.length ? `task peers: ${taskPeers.join('; ')}` : ''].filter(Boolean).join('; ');
	const label = ownerTitle(owner);
	const status = statusCommand(owner);
	return `[dashboard] ${label}'s peers run in Orca run ${run} (${which}): run \`orca orchestration run-use --id ${run}\`, then \`orca orchestration worker-list --run ${run}\`, and follow each \`next\`. \`${status}\` is the truth about them, not your memory.`;
}

/**
 * One line per finished peer of `owner` whose branch is merged but that is still open, naming its peers.ts close command ('' for none). Read in
 * the session's checkout, where its child worktrees are.
 */
export function closeLines(base: string, registry: SessionRegistry, owner: MainSessionOwner, now: number = Date.now()): string {
	const peers = Object.values(ownerEntry(registry, owner)?.peers ?? {});
	if (!peers.length) return '';
	let checkout: string;
	try {
		checkout = projectRoot();
	} catch {
		return '';
	}
	return closablePeers(openPeers(peers, unfinishedTasksOnDisk(base), checkout, now)).map((entry) => `[dashboard] ${closeLine(entry)}`).join('\n');
}
