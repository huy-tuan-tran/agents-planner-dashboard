// The handoff card: a long-running session (a project's main session or its Brainstorm session) hands over to a fresh one.
// The state machine is domain/handoff.ts, the writer integrations/handoff-write.ts (specs/core/data-and-inbox.md, "Handoff cards").

/** Which session is handed over. */
export type HandoffSessionKind = 'main' | 'brainstorm';

/**
 * The steps before the end, in order. `requested`: the card is filed and the old session not yet told. `writing`: told, its text is awaited.
 * `written`: the text is on the card. `clearing`: the old conversation is being ended. `starting`: a fresh session is being told to take over.
 * `taken`: it confirmed.
 */
export type HandoffLiveStep = 'requested' | 'writing' | 'written' | 'clearing' | 'starting' | 'taken';

export type HandoffStep = HandoffLiveStep | 'done' | 'failed';

export type HandoffState = { step: HandoffLiveStep | 'done' } | { step: 'failed'; failedStep: HandoffLiveStep; why: string };

/** Whether the handoff text is the old session's own, or only the facts the dashboard read and the last saved note. */
export type HandoffTextSource = 'session' | 'facts';

/** The `handoff*` front matter fields of a card of kind `handoff`. */
export interface Handoff {
	kind: HandoffSessionKind;
	/** The session being replaced. */
	oldSession: string;
	/** The session that confirmed it took over; '' until then. */
	newSession: string;
	state: HandoffState;
	/** When the state last changed (ISO), for the time limits of a step. */
	stepAt: string;
	/** The new session's note from `take`, one line; '' until then. */
	note: string;
	/** '' until the card is written. */
	textSource: HandoffTextSource | '';
	/** The tasks that were running when the handoff was asked for, as `<plan id or project:<id>>/<task id>`: each must be running again, or waiting, or done. */
	tasks: string[];
}

export type HandoffEvent =
	| { type: 'ask' }
	| { type: 'write' }
	| { type: 'clear' }
	/** The text may be out of date: the old session, still there, is asked again before anything is cleared. */
	| { type: 'reask' }
	| { type: 'cleared' }
	| { type: 'take' }
	| { type: 'finish' }
	/** `exact`: only a card still at `step` (the dashboard's: a write or a take that landed meanwhile wins). */
	| { type: 'fail'; step: HandoffLiveStep; why: string; exact?: boolean }
	/** `ask`: the old session is still there, so a retry past its text asks it again. */
	| { type: 'retry'; ask?: boolean };

/** `changed` is false when the card was already there: a caller that acts on a change (types into a terminal) must not act then. */
export type HandoffTransition = { ok: true; state: HandoffState; changed: boolean } | { ok: false; error: string };
