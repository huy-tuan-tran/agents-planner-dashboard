// What the runner gives a driver for one step of one handoff, and what the driver answers.

import type { HandoffCard, HandoffRef } from '@agent-planner/core/integrations/handoff-write.ts';
import type { HandoffEvent } from '@agent-planner/core/types/handoff.ts';
import type { DashboardContext } from '../context.ts';
import type { PlanRuntime } from '../types.ts';
import type { HandoffRun } from './run-store.ts';
import type { Unfinished } from './unfinished.ts';

export interface HandoffStepInput {
	ctx: DashboardContext;
	/** The project's runtime. */
	plan: PlanRuntime;
	run: HandoffRun;
	card: HandoffCard;
	ref: HandoffRef;
	/** The time limit of the step the card is at has passed. */
	overdue: boolean;
	/** The hard limit of a step that waits for a working session has passed. */
	maxed: boolean;
	/** Whether this step's message was claimed for typing already. */
	sent: boolean;
	/** Whether the card is still pending at the step this tick read: asked again right before anything is typed, stopped or started. */
	live(): boolean;
	/** Claims this step's message, the card still live; false when it may not be typed. */
	claim(): boolean;
	/** Records that the session is known to have taken the claimed message. */
	markAsked(): void;
	/** How this step's message shows in the old session's transcript: `submitted` once it took it, `queued` while it waits, null with no sign. */
	arrival(needle: string): 'submitted' | 'queued' | null;
	/** Whether the old session took `needle`, the message that asked it for its text, when its step is past that one. */
	asked(needle: string): boolean;
	/** Why the old session, asked with `needle`, has not finished what it was doing, though it may look idle; null when its transcript shows nothing. `filedAt`: when it filed the text on the card. */
	unfinished(needle: string, filedAt?: string): Unfinished | null;
	/** For how long every look of this step has found the session idle (ms); 0 on a look that does not. */
	idleFor(idle: boolean): number;
	/** Moves the card. -> whether it changed; a move that cannot be saved fails the handoff. */
	advance(event: Exclude<HandoffEvent, { type: 'write' | 'take' | 'finish' }>): boolean;
}

/**
 * `wait`: not ready, and why; past the step's time limit the card fails with these words. `busy`: the session is still working, so it fails only
 * past the hard limit. `fail`: it can never go on, so the card fails at once. null: it moved, or did its part and there is nothing to say.
 */
export type HandoffOutcome = { wait: string } | { busy: string } | { fail: string } | null;

export type HandoffDriver = (input: HandoffStepInput) => Promise<HandoffOutcome>;
