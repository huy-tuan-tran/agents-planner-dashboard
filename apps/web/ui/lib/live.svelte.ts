// The latest plan snapshot as reactive state: ui/lib/connection.ts puts every snapshot here, and components read
// it. Raw state: a snapshot is replaced whole, never changed in place, so it needs no deep proxy.

import type { ProjectPayload, StatePayload } from './types.ts';

class LiveSnapshot {
	payload = $state.raw<StatePayload | null>(null);
	/** A project page's own snapshot (its plans, the rollup, its main session); null on a plan page. */
	project = $state.raw<ProjectPayload | null>(null);
}

export const live = new LiveSnapshot();
