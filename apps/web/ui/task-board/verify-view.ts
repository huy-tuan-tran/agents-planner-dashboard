// What the page says about verify tasks, decided without the DOM: the Verify the result button on a plan with no verify task, a verify task row's
// chip, and the question "Mark plan done" asks while one is still open. PlanHeader.svelte, TaskBoard.svelte and header-state.svelte.ts read these.

import type { VerifyCardState } from '@agent-planner/core/types/plans.ts';
import type { StatePayload, Task, VerifySummary } from '../lib/types.ts';

/** The words after the round count, per card state. An open card is ready once every task it checks is done. */
export function verifyStateWords(verify: Pick<VerifySummary, 'state' | 'ready'>): string {
	const words: Record<VerifyCardState, string> = { open: verify.ready ? 'ready' : 'waiting for its tasks', running: 'checking', 'waiting-user': 'waiting on you', passed: 'passed', accepted: 'accepted', stopped: 'stopped' };
	return words[verify.state];
}

/** A verify task row's status text: "verify · round 1 of 3 · checking", or null for a task that is not a verify task. */
export function verifyChip(task: Pick<Task, 'kind' | 'verify'>): string | null {
	if (task.kind !== 'verify' || !task.verify) return null;
	const { round, max_rounds: maxRounds } = task.verify;
	return `verify · round ${round} of ${maxRounds} · ${verifyStateWords(task.verify)}`;
}

export interface GatePillView {
	/** "g1 pass". */
	text: string;
	/** The gate's own text, for the pill's title. */
	title: string;
	/** The status look the pill borrows: done for pass, needs-rerun for fail, pending for unsure. */
	look: 'done' | 'needs-rerun' | 'pending';
}

const PILL_LOOK = { pass: 'done', fail: 'needs-rerun', unsure: 'pending' } as const;

/** One pill per gate of the card's last round, or none for a task that is not a card or a card with no round yet. */
export function gatePills(task: Pick<Task, 'kind' | 'verify'>): GatePillView[] {
	if (task.kind !== 'verify') return [];
	return (task.verify?.lastResults ?? []).map((result) => ({ text: `${result.gate} ${result.verdict}`, title: result.text || result.gate, look: PILL_LOOK[result.verdict] }));
}

/** A card the plan can still be waiting for (not passed, accepted or stopped). */
export const isOpenVerifyCard = (verify: Pick<VerifySummary, 'state'> | undefined): boolean => verify !== undefined && (verify.state === 'open' || verify.state === 'running' || verify.state === 'waiting-user');

export interface VerifyRequestView {
	/** `ask`: show the Verify the result button; `requested`: show the note and Undo. */
	kind: 'ask' | 'requested';
	/** The note beside Undo; empty while the button shows. */
	text: string;
}

/** The plan action area's verify part on an active root plan that has no verify task: the button, or the pending request (with Undo). Null everywhere else. */
export function verifyRequestView(payload: Pick<StatePayload, 'plan' | 'isRootPlan' | 'hasVerifyCard' | 'verifyChoice'>): VerifyRequestView | null {
	if (payload.plan.status !== 'active' || !payload.isRootPlan || payload.hasVerifyCard) return null;
	if (payload.verifyChoice?.choice === 'add') return { kind: 'requested', text: 'Verification requested: the main session adds a verify task on its next turn' };
	return { kind: 'ask', text: '' };
}

/** What "Mark plan done" asks first when a card is still open, or null when it can go straight through. */
export function markDoneQuestion(tasks: readonly Pick<Task, 'id' | 'title' | 'kind' | 'verify'>[]): string | null {
	const card = tasks.find((task) => task.kind === 'verify' && isOpenVerifyCard(task.verify));
	if (!card || !card.verify) return null;
	return `Verify task "${card.title || card.id}" is not finished: ${verifyStateWords(card.verify)} (round ${card.verify.round} of ${card.verify.max_rounds}). Mark the plan done anyway?`;
}
