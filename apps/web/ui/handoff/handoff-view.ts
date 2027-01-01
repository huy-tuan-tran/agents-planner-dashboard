// The words of Refresh and handoff, with no DOM: the button and its hint, the confirm, the step a handoff is at, the card's steps and what a
// refused request says (specs/core/overview.md, "Refresh and handoff").

import { resumeStepOf } from '@agent-planner/core/domain/handoff.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import type { HandoffLiveStep, HandoffSessionKind, HandoffState } from '@agent-planner/core/types/handoff.ts';
import type { HandoffContext, HandoffStatus, HandoffWorker } from '@agent-planner/core/types/handoff-status.ts';

/** From this much of the context used, the button says how full it is. It never starts anything by itself. */
export const HINT_PERCENT = 80;

export const BUTTON_TEXT = 'Refresh and handoff';

export const hintShown = (context: HandoffContext | null): boolean => context !== null && context.percent >= HINT_PERCENT;

export const buttonText = (context: HandoffContext | null): string => (hintShown(context) ? `${BUTTON_TEXT}: ${context?.percent}% full` : BUTTON_TEXT);

const thousands = (tokens: number): string => `${Math.round(tokens / 1000)}k`;

const MEASURED_AGAINST: Record<HandoffContext['basis'], string> = {
	'last-compaction': 'the size at its last automatic compaction',
	learned: 'the size at which a session of this model was last compacted automatically',
	standard: "the model's context window",
};

export function buttonTitle(context: HandoffContext | null): string {
	const what = 'Replace this session with a fresh one that takes over from a handoff card. You are asked to confirm first.';
	if (!context) return what;
	return `${what} Context: ${thousands(context.tokens)} of ${thousands(context.limit)} tokens (${context.percent}%), measured against ${MEASURED_AGAINST[context.basis]}.`;
}

/** How many of the workers the confirm lists before "and N more". */
export const WORKERS_SHOWN = 5;

/** The sentence above the list of workers, or the whole line when none runs. */
export function workersText(workers: readonly HandoffWorker[]): string {
	if (workers.length === 0) return 'No workers are running.';
	return `${plural(workers.length, 'worker')} will save ${workers.length === 1 ? 'its' : 'their'} work and stop:`;
}

/** What the confirm says will happen, above the workers. */
export function confirmText(kind: HandoffSessionKind): string {
	if (kind === 'brainstorm') return 'Refresh and handoff? The Brainstorm session writes where the talk stands on a card in Review. Then it is stopped, and a fresh one starts with that text and your last messages.';
	return 'Refresh and handoff? The main session finishes its step and writes a handoff on a card in Review. Then its conversation is cleared and a fresh session takes over in the same place.';
}

const RUNNING: Record<HandoffLiveStep, string> = {
	requested: 'Asking the session to hand over',
	writing: 'The session is writing its handoff',
	written: 'The handoff is written; the old conversation is ended next',
	clearing: 'Ending the old conversation',
	starting: 'A new session is being told to take over',
	taken: 'The new session is picking up the work',
};

const STEP_NAMES: Record<HandoffLiveStep, string> = {
	requested: 'Ask the session to hand over',
	writing: 'The session writes its handoff',
	written: 'The handoff is on the card',
	clearing: 'The old conversation is ended',
	starting: 'A new session is told to take over',
	taken: 'The new session picks up the work',
};

const STEPS = Object.keys(STEP_NAMES) as HandoffLiveStep[];

/** The one line beside the button and on the card. */
export function stepSentence(state: HandoffState): string {
	if (state.step === 'done') return 'Handed over.';
	if (state.step === 'failed') return `The handoff failed at "${STEP_NAMES[state.failedStep]}": ${state.why}`;
	return `${RUNNING[state.step]}.`;
}

export interface CardStep {
	step: HandoffLiveStep;
	name: string;
	mark: 'done' | 'current' | 'failed' | 'todo';
	/** The mark in words, for a reader who does not see the sign. */
	markText: string;
}

const MARK_TEXT: Record<CardStep['mark'], string> = { done: 'done', current: 'now', failed: 'failed', todo: 'not yet' };

export function cardSteps(state: HandoffState): CardStep[] {
	const at = state.step === 'done' ? STEPS.length : STEPS.indexOf(state.step === 'failed' ? state.failedStep : state.step);
	return STEPS.map((step, index) => {
		const mark: CardStep['mark'] = index < at ? 'done' : index > at ? 'todo' : state.step === 'failed' ? 'failed' : 'current';
		return { step, name: STEP_NAMES[step], mark, markText: MARK_TEXT[mark] };
	});
}

/** What the text beside Complete says on a failed card. */
export function retryText(failed: HandoffLiveStep): string {
	const from = resumeStepOf(failed);
	if (from === 'requested') return 'Complete runs the handoff again: the session is asked for its text.';
	if (from === 'written') return 'Complete runs the handoff again: the old session, if it is still there, is asked to bring its text up to date first.';
	return `Complete runs the handoff again from "${STEP_NAMES[from]}", with the text already on the card.`;
}

export const RETRY_CONFIRM_TEXT = 'Run the handoff again?';

export const DISCARD_TEXT = 'Discard drops this handoff; the running session stays as it is.';
export const DISCARD_CONFIRM_TEXT = 'Discard this handoff? The card goes to Archived as discarded.';

/** The line beside the button: the step, and for a failed handoff both ways out of it. */
export function buttonNote(state: HandoffState): string {
	const step = stepSentence(state);
	return state.step === 'failed' ? `${step.replace(/\.$/, '')}. On its card, Complete runs it again and Discard drops it.` : step;
}

/** Why the button is off, or ''. */
export const offReason = (status: HandoffStatus): string => (status.available ? '' : status.why);

export const NO_START_ROUTE = 'This dashboard cannot start a handoff yet: restart it so it runs the current code.';

/** What a refused POST says: the server's own sentence, or a plain one for a server without the route. */
export function refusalText(status: number, error: string | undefined): string {
	if (error) return error;
	return status === 404 ? NO_START_ROUTE : `Not done: the server answered ${status}.`;
}

/** The server's own words for it (routes/handoff-status.ts), shown until its next read. */
export const UNDER_WAY = 'A handoff is under way.';

export const UNREACHABLE = 'Not done: could not reach the dashboard server.';

export const startedText = (changed: boolean | undefined): string => (changed === false ? 'A handoff is already under way.' : 'Handoff started.');
