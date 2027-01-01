// trace.jsonl: one append-only line per thing that happened in a workflow, so a review item, a comment or a plan change can be followed end to
// end. See specs/core/plans-and-sessions.md "Session id and trace id".

/** Who did it: the user in the browser, an agent through a CLI, or the dashboard server on its own (`main-session`: the server acting on a project's main session's `brainstorm.ts` request). */
export type TraceActor = 'user' | 'agent' | 'daemon' | 'ask-session' | 'main-session';

/** What a writer passes to appendTraceEvent (it adds `at` and caps `detail`). */
export interface TraceEventInput {
	/** `tr_<id>`, or a fixed name for events outside a workflow (tr_chat, tr_mainhealth, tr_legacy). */
	trace: string;
	/** The plan it happened in, or null (a daemon setting). */
	plan: string | null;
	actor: TraceActor;
	/** The session that ran the command; null for the user and the daemon. */
	session: string | null | undefined;
	/** e.g. item.add, item.picked-up, comment.resolve, plan.set. */
	action: string;
	/** What it acted on: pending:<item id>, plan:<id>, state:tasks:<id>, doc:<name>, a comment target, ... */
	target: string;
	detail?: string;
	/** item.add only: the trace of the work that led to the new item (its parent in the trace forest). */
	from?: string;
}

/** A line of trace.jsonl. */
export interface TraceEvent extends TraceEventInput {
	at: string;
}

/** The events of one trace, oldest first, with the time of the first and the last. */
export interface TraceGroup {
	trace: string;
	events: TraceEvent[];
	firstAt: string;
	lastAt: string;
}

/** A trace in display order (traceForest): its parent trace, how deep it sits and how many children follow it. */
export interface TraceNode extends TraceGroup {
	/** The `from` of its first event that has one, '' when none does. */
	parent: string;
	/** A root whose parent is not in the list (cut off by the size limits, or a cycle). Only set on roots. */
	parentMissing?: boolean;
	depth: number;
	childCount: number;
}

/** parseCaller(): the arguments left after the caller flags, and those flags. */
export interface Caller {
	args: string[];
	/** --session, else $CLAUDE_CODE_SESSION_ID. */
	session: string | undefined;
	/** --trace as given: a trace id or 'new'. */
	trace: string | undefined;
	/** --from <trace>. */
	from: string | undefined;
	unrelated: boolean;
	root: boolean;
}

/** An item waiting in pickup/ that carries a trace (follow-up work must reuse one of these). */
export interface PickupTrace {
	id: string;
	trace: string;
	title: string;
}

/** An item the main session said it is working on (`pending.ts pickup <id> --note`), from the trace events. */
export interface WorkingEntry {
	at: string;
	note: string;
	session: string;
	trace: string;
	/** The newest event of its trace, or `at`. */
	lastActivityAt: string;
}
