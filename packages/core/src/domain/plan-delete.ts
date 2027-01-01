// Can a plan be deleted right now? What is still in flight, listed so the person can see why not. Shared by the dashboard route and plans.ts.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { foldComments } from '../storage/comments-core.ts';
import { allPeers, mainSessionLiveness, ownerEntry, withOwnerEntry } from '../storage/sessions.ts';
import type { MainSessionEntry, PeerEntry, SessionRegistry } from '../types/sessions.ts';
import { type UnfinishedTasks, peerCounts } from './peer-state.ts';

/** The peers that work on this plan (it is their root plan, or their tasks are in it), whichever owner holds them. */
export const peersOfPlan = (registry: SessionRegistry, id: string): PeerEntry[] => allPeers(registry).filter((peer) => peer.plan === id || peer.taskPlan === id);

/**
 * -> [] when it may be deleted, else short sentences. `mainSession` is the registry entry of the main session that works the plan (for a sub
 * plan, the root plan's); a running chat host blocks like a terminal session with recent activity. `subplans` are the plans hanging under it.
 * `countingPeers` are its peers that still count (domain/peer-state.ts peerCounts): a launch, or tasks not done.
 */
export function deleteBlockers({ dir, mainSession, subplans = [], countingPeers = [] }: { dir: string; mainSession: MainSessionEntry | null | undefined; subplans?: readonly string[]; countingPeers?: readonly PeerEntry[] }): string[] {
	const blockers: string[] = [];
	if (countingPeers.length) {
		const named = countingPeers.slice(0, 3).map((peer) => `${peer.key.slice(0, 8)} ${peer.role === 'plan-session' ? 'plan session' : peer.tasks.join(', ')}`);
		blockers.push(`${countingPeers.length === 1 ? 'a peer still works on it' : `${countingPeers.length} peers still work on it`} (${named.join('; ')}${countingPeers.length > 3 ? '; ...' : ''}): let ${countingPeers.length === 1 ? 'it' : 'them'} finish (peers.ts status) first`);
	}
	if (subplans.length) blockers.push(`it has ${subplans.length === 1 ? 'a sub plan' : `${subplans.length} sub plans`} (${subplans.slice(0, 3).join(', ')}${subplans.length > 3 ? ', ...' : ''}): delete or unlink ${subplans.length === 1 ? 'it' : 'them'} first`);
	if (mainSession?.sessionId && mainSessionLiveness(mainSession) === 'alive') blockers.push('its main session is alive: stop it first');
	try {
		const pickup = readdirSync(path.join(dir, 'pickup')).filter((name) => name.endsWith('.md'));
		if (pickup.length) blockers.push(`${pickup.length} item${pickup.length === 1 ? ' is' : 's are'} in pickup (${pickup.slice(0, 3).map((name) => name.slice(0, -3)).join(', ')}${pickup.length > 3 ? ', ...' : ''}): close them first`);
	} catch {
		// no pickup folder
	}
	try {
		const open = foldComments(readFileSync(path.join(dir, 'comments.jsonl'), 'utf8')).filter((comment) => comment.status === 'open');
		if (open.length) blockers.push(`${open.length} open comment${open.length === 1 ? '' : 's'}: answer them first`);
	} catch {
		// no comments file
	}
	return blockers;
}

/**
 * The registry once the plan is deleted, in one write: without the plan's own entry, its peers that no longer count (all of them once its folder
 * is gone; a delete is refused while one counts) and the early links that name them. Null when nothing changes.
 */
export function withoutDeletedPlan(registry: SessionRegistry, id: string, unfinished: UnfinishedTasks): SessionRegistry | null {
	let next = registry;
	if (next.plans?.[id]) {
		const { [id]: _deleted, ...plans } = next.plans;
		next = { ...next, plans };
	}
	for (const peer of peersOfPlan(next, id)) {
		if (peerCounts(peer, unfinished)) continue;
		const entry = ownerEntry(next, peer.owner);
		if (!entry?.peers) continue;
		const { [peer.key]: _dropped, ...peers } = entry.peers;
		const namesPeer = (link: { orcaTask?: string; terminal?: string }) => (link.orcaTask !== undefined && link.orcaTask === peer.orcaTask) || (link.terminal !== undefined && link.terminal === peer.terminal);
		const peerLinks = Object.fromEntries(Object.entries(entry.peerLinks ?? {}).filter(([, link]) => !namesPeer(link)));
		const { peers: _oldPeers, peerLinks: _oldLinks, ...rest } = entry;
		next = withOwnerEntry(next, peer.owner, { ...rest, ...(Object.keys(peers).length ? { peers } : {}), ...(Object.keys(peerLinks).length ? { peerLinks } : {}) });
	}
	return next === registry ? null : next;
}
