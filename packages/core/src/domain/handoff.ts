// The state machine of a handoff card, with no I/O: which step may follow which, where a retry resumes, what is still not picked up and who
// may run each command. The writer (integrations/handoff-write.ts) applies it under a lock, so no step runs twice.

import type { Handoff, HandoffEvent, HandoffLiveStep, HandoffState, HandoffTransition } from '../types/handoff.ts';

/** Where a card's body turns from the session's own text to what the dashboard read (integrations/handoff-facts.ts). */
export const HANDOFF_FACTS_HEADING = '## Added by the dashboard';

export const HANDOFF_LIVE_STEPS: readonly HandoffLiveStep[] = ['requested', 'writing', 'written', 'clearing', 'starting', 'taken'];

export const isHandoffLiveStep = (value: unknown): value is HandoffLiveStep => HANDOFF_LIVE_STEPS.some((step) => step === value);

/** The steps before the old conversation is ended: only here may the old session report a failure. */
const BEFORE_SWAP: readonly HandoffLiveStep[] = ['requested', 'writing', 'written'];

/**
 * Where a retry resumes. A message that was never answered is sent again (`writing` -> `requested`), and a `/clear` that may not have gone out is
 * sent again (`clearing` -> `written`): both are safe twice. Every other step resumes where it failed, with the text already on the card.
 */
const RESUME: Record<HandoffLiveStep, HandoffLiveStep> = { requested: 'requested', writing: 'requested', written: 'written', clearing: 'written', starting: 'starting', taken: 'taken' };

export const resumeStepOf = (failed: HandoffLiveStep): HandoffLiveStep => RESUME[failed];

/** The text of the state for a message: `failed at writing`. */
export const handoffStateText = (state: HandoffState): string => (state.step === 'failed' ? `failed at ${state.failedStep}` : state.step);

const moved = (step: HandoffLiveStep | 'done'): HandoffTransition => ({ ok: true, state: { step }, changed: true });
const same = (state: HandoffState): HandoffTransition => ({ ok: true, state, changed: false });
const refused = (state: HandoffState, what: string): HandoffTransition => ({ ok: false, error: `the handoff is ${handoffStateText(state)}: ${what}` });

/** The state after `event`, or why it may not happen. An event that already happened answers `changed: false`. */
export function advanceHandoff(state: HandoffState, event: HandoffEvent): HandoffTransition {
	const step = state.step;
	switch (event.type) {
		case 'ask':
			if (step === 'writing') return same(state);
			return step === 'requested' ? moved('writing') : refused(state, 'the old session is asked only from requested');
		case 'write':
			if (step === 'written') return same(state);
			return step === 'requested' || step === 'writing' ? moved('written') : refused(state, 'the text is filed only before the old conversation is ended');
		case 'clear':
			if (step === 'clearing') return same(state);
			return step === 'written' ? moved('clearing') : refused(state, 'the old conversation is ended only once the text is on the card');
		case 'reask':
			if (step === 'requested') return same(state);
			return step === 'written' || step === 'clearing' ? moved('requested') : refused(state, 'the old session is asked again only while it is not yet ended');
		case 'cleared':
			if (step === 'starting') return same(state);
			return step === 'clearing' ? moved('starting') : refused(state, 'only a clearing handoff moves to starting');
		case 'take':
			if (step === 'taken') return same(state);
			// A new session that confirms after its time ran out still took over: nothing is typed by saying so.
			return step === 'starting' || (state.step === 'failed' && state.failedStep === 'starting') ? moved('taken') : refused(state, 'it is taken over only once the new session was started');
		case 'finish':
			if (step === 'done') return same(state);
			return step === 'taken' ? moved('done') : refused(state, 'it is done only after the new session confirmed');
		case 'fail': {
			const why = event.why.replace(/\s+/g, ' ').trim().slice(0, 200);
			if (!why) return { ok: false, error: 'a failure needs a one-line reason' };
			if (state.step === 'failed') return state.failedStep === event.step ? same(state) : refused(state, 'it has failed already');
			const reachable = state.step === event.step || (!event.exact && BEFORE_SWAP.some((entry) => entry === state.step) && BEFORE_SWAP.includes(event.step));
			return reachable ? { ok: true, state: { step: 'failed', failedStep: event.step, why }, changed: true } : refused(state, `it cannot fail at ${event.step} from here`);
		}
		case 'retry':
			if (state.step !== 'failed') return refused(state, 'only a failed handoff is run again');
			return moved(event.ask && resumeStepOf(state.failedStep) === 'written' ? 'requested' : resumeStepOf(state.failedStep));
	}
}

export const isHandoffUnfinished = (handoff: Handoff): boolean => handoff.state.step !== 'done';

/**
 * What keeps `done` from closing the card, each entry naming itself and its fix; empty when everything is picked up. A handed-over task counts as
 * picked up unless the board still has it as pending (saved by the old session and not restarted). `statusOf` gives undefined for a task that is gone.
 */
export function handoffNotPickedUp(handoff: Handoff, statusOf: (taskRef: string) => string | undefined): string[] {
	if (handoff.state.step === 'done') return [];
	const left: string[] = [];
	if (handoff.state.step !== 'taken') left.push(`the new session has not confirmed (handoff.ts take): the handoff is ${handoffStateText(handoff.state)}`);
	for (const ref of handoff.tasks) {
		if (statusOf(ref) === 'pending') left.push(`task ${ref} is still pending: restart it (plan.ts start), or set it waiting or blocked with the reason`);
	}
	return left;
}

export type HandoffCommand = 'write' | 'fail' | 'take' | 'done';

/**
 * Why `session` may not run `command` on this card, or null. `write` and `fail` belong to the session being replaced; `take` and `done` to the
 * project's registered main session once it is another one. A Brainstorm session runs no commands: the dashboard takes over for it.
 */
export function handoffCallerRefusal(command: HandoffCommand, handoff: Handoff, { session, mainSession, project }: { session: string; mainSession: string; project: string }): string | null {
	if (command === 'write' || command === 'fail') {
		return session === handoff.oldSession ? null : `only the session being handed over (${handoff.oldSession.slice(0, 8)}) may ${command} this card, and you are ${session.slice(0, 8)}; a fresh session confirms with handoff.ts take <card> --note "<what you took over>"`;
	}
	if (handoff.kind === 'brainstorm') return `this card hands over the Brainstorm session, which runs no commands: the dashboard does the ${command}; leave the card alone`;
	if (session === handoff.oldSession) return `you are the session being replaced: ${command} belongs to the fresh session; your turn ended with handoff.ts write, so do nothing more`;
	if (session === mainSession) return null;
	return `only the registered main session of project ${project} may ${command} this card (registered: ${mainSession ? mainSession.slice(0, 8) : 'none'}); if you are the fresh session, register first: bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts" --register-main --project ${project}`;
}
