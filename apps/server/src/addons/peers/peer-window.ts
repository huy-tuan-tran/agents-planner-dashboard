// A peer window's state, from the peer's registry entry and Orca's view of its latest dispatch: a pure rule, kept apart from the poll
// (addons/peers/routes.ts) so it is tested without the server.

import { effectivePeerState, isClosedWorker } from '@agent-planner/core/domain/peer-state.ts';
import type { PeerEntry, WorkerObservation } from '@agent-planner/core/types/sessions.ts';
import type { PeerWindowState } from '../../types.ts';

/** A peer's window state from its entry and Orca's view of its latest dispatch. */
export function windowState(peer: PeerEntry, latest: WorkerObservation | undefined, now: number = Date.now()): PeerWindowState {
	const state = effectivePeerState(peer, now);
	if (state === 'launching') return 'launching';
	if (state === 'unknown') return 'unknown';
	if (peer.delegate?.reportedAt) return 'done';
	if (!latest) return 'working';
	if (latest.state === 'failed') return 'failed';
	if (isClosedWorker(latest)) return 'closed';
	if (latest.state === 'succeeded') return 'done';
	if (latest.liveness === 'exited' || latest.liveness === 'lost') return 'exited';
	if (latest.waiting === 'waiting') return 'waiting';
	return 'working';
}
