// The peers add-on's Stop-hook leftovers (specs/addons/peers.md): the finished peers this session opened whose branch is merged and that are still open;
// each blocks the session's stop until it runs peers.ts close (sessions skipped the steps in the playbook and left them for the user, harness eval
// close-finished-peer).

import { closablePeers, closeLine, openPeers } from '@agent-planner/core/domain/peer-close.ts';
import { unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { projectRoot } from '@agent-planner/core/storage/locations.ts';
import { ownerEntry } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionOwner, SessionRegistry } from '@agent-planner/core/types/sessions.ts';

export function closablePeerLeftovers(registry: SessionRegistry, owner: MainSessionOwner, plansBase: string): { key: string; line: string; warn?: boolean }[] {
	const peers = Object.values(ownerEntry(registry, owner)?.peers ?? {});
	if (!peers.length) return [];
	let checkout: string;
	try {
		checkout = projectRoot();
	} catch {
		return [];
	}
	return closablePeers(openPeers(peers, unfinishedTasksOnDisk(plansBase), checkout)).map((entry) => ({ key: `peer-open:${entry.peer.key}`, line: `- ${closeLine(entry)}` }));
}
