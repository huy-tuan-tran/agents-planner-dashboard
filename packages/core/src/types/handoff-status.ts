// GET /api/handoff: what the page needs to draw Refresh and handoff (specs/core/overview.md, "Refresh and handoff"). Read only.

import type { HandoffState } from './handoff.ts';

/** A task running on the board that another agent than the main session works on: it saves its work and stops before the swap. */
export interface HandoffWorker {
	/** `<plan id or project:<id>>/<task id>`. */
	ref: string;
	title: string;
	agent: string;
}

/** How full the session's context is, from its transcript. */
export interface HandoffContext {
	/** The newest reply of the main conversation: input, cache read and cache creation tokens. */
	tokens: number;
	limit: number;
	percent: number;
	/** `last-compaction`: the size at that session's last automatic compaction; `learned`: the size another session of its model last compacted at;
	 * `standard`: the model's context window. */
	basis: 'last-compaction' | 'learned' | 'standard';
}

export interface HandoffStatus {
	available: boolean;
	/** The sentence the page shows when `available` is false; '' otherwise. */
	why: string;
	workers: HandoffWorker[];
	context: HandoffContext | null;
	/** The unfinished handoff of this session, a failed one included. */
	live: { id: string; state: HandoffState } | null;
}

/** null when the project has no such session. */
export interface HandoffStatusReply {
	main: HandoffStatus | null;
	brainstorm: HandoffStatus | null;
}
