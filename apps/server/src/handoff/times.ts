// The time limits of a handoff. The environment variables are test-only knobs; production never sets them.

import type { Handoff } from '@agent-planner/core/types/handoff.ts';

const knob = (name: string, fallback: number): number => {
	const value = Number(process.env[name]);
	return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** The old session writes its text within this long; with workers to save first it has HANDOFF_WORKERS_MS more. */
export const handoffWriteMs = (): number => knob('DASHBOARD_HANDOFF_WRITE_MS', 5 * 60 * 1000);
export const handoffWorkersMs = (): number => knob('DASHBOARD_HANDOFF_WORKERS_MS', 3 * 60 * 1000);
/** No step that waits for a session still working goes on past this, counted from the step's start. */
export const handoffMaxMs = (): number => knob('DASHBOARD_HANDOFF_MAX_MS', 15 * 60 * 1000);
/** A session asked for its text is taken to have none only once every look found it idle for this long: a queued message is read between turns. */
export const handoffIdleMs = (): number => knob('DASHBOARD_HANDOFF_IDLE_MS', 60 * 1000);
/** Two looks further apart than this are not one unbroken stretch. */
export const HANDOFF_LOOK_GAP_MS = 10 * 1000;
/** How long `/clear` waits for an empty input prompt, and then for the registration to follow. */
export const handoffSwapMs = (): number => knob('DASHBOARD_HANDOFF_SWAP_MS', 3 * 60 * 1000);
/** How long the fresh session has to be told and to confirm. */
export const handoffConfirmMs = (): number => knob('DASHBOARD_HANDOFF_CONFIRM_MS', 3 * 60 * 1000);
/** A handoff no server looked at for this long is not carried on by itself: an old click must not clear a session hours later. */
export const handoffStaleMs = (): number => knob('DASHBOARD_HANDOFF_STALE_MS', 15 * 60 * 1000);
export const handoffPollMs = (): number => knob('DASHBOARD_HANDOFF_POLL_MS', 1000);
/** How long after typing the input box is read again, to press the Enter a paste swallowed. */
export const handoffSettleMs = (): number => knob('DASHBOARD_HANDOFF_SETTLE_MS', 1500);

export function stepLimitMs(handoff: Handoff): number {
	const step = handoff.state.step;
	if (step === 'requested' || step === 'writing') return handoffWriteMs() + (handoff.tasks.length ? handoffWorkersMs() : 0);
	return step === 'written' || step === 'clearing' ? handoffSwapMs() : handoffConfirmMs();
}
