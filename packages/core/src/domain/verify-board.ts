// What the task board says about verify tasks, for the hooks and plans.ts: the checked tasks a card sent back, the cards waiting on the user,
// and whether the user asked for a card the main session has not added yet. Pure over a plan.json manifest and the user's choice
// (storage/verify-choice.ts). The wording the hooks print is in apps/hooks/src/verify-lines.ts. specs/core/plans-and-sessions.md "Verify tasks".

import type { ManifestTask, PlanManifest, VerifyCard } from '../types/plans.ts';
import type { VerifyChoice } from '../storage/verify-choice.ts';
import { isOpenCard, isVerifyCard } from './verify-cards.ts';

type BoardTask = ManifestTask & { verify: VerifyCard };
type BoardPlan = Pick<PlanManifest, 'tasks'>;

/** A checked task a card sent back: the outcome `plan.ts verify` gave it when the round failed. */
export interface VerifyFailure {
	card: string;
	task: string;
	round: number;
	max: number;
	reason: string;
	/** Gates of the card that failed in more than one round, with the rounds: the same cause may be coming back. */
	repeated: RepeatedGate[];
}

/** A gate that failed in more than one round of one card. */
export interface RepeatedGate {
	gate: string;
	rounds: number[];
}

export interface VerifyWaiting {
	card: string;
	/** The question item in the plan's Pending review. */
	question: string;
}

/** The gates that failed in two or more of a card's rounds, with those rounds (earliest first). */
export function repeatedGates(card: { verify: Pick<VerifyCard, 'rounds'> }): RepeatedGate[] {
	const rounds = Array.isArray(card.verify.rounds) ? card.verify.rounds : [];
	const byGate = new Map<string, number[]>();
	for (const round of rounds) {
		for (const gate of Array.isArray(round.failing) ? round.failing : []) byGate.set(gate, [...(byGate.get(gate) ?? []), round.round]);
	}
	return [...byGate].filter(([, failed]) => failed.length > 1).map(([gate, failed]) => ({ gate, rounds: failed }));
}

/** The one line that says a gate failed again, shared by `plan.ts verify` and the board's VERIFICATION FAILED line. */
export function repeatedGateLine({ gate, rounds }: RepeatedGate): string {
	const list = rounds.length > 2 ? `${rounds.slice(0, -1).join(', ')} and ${rounds.at(-1)}` : rounds.join(' and ');
	return `${gate} failed in rounds ${list}: the same cause again is a process problem: also add a task for what lets it through (verify-cards skill, "After every verdict")`;
}

const FAILED_OUTCOME = /^failed verification \(card (\S+), round (\d+) of (\d+)\): ([\s\S]*)$/;

// A plan.json a person edited by hand may hold anything in `tasks`.
const tasksOf = (plan: BoardPlan): ManifestTask[] => (Array.isArray(plan.tasks) ? plan.tasks : []).filter((task): task is ManifestTask => typeof task === 'object' && task !== null);

const cardsOf = (plan: BoardPlan): BoardTask[] => tasksOf(plan).filter((task): task is BoardTask => isVerifyCard(task) && typeof task.verify === 'object' && task.verify !== null);

/** Cards still being verified: every state except passed, accepted and stopped. */
export const openCards = (plan: BoardPlan): BoardTask[] => cardsOf(plan).filter((card) => isOpenCard(card.verify));

/**
 * Checked tasks an open card sent back to needs-rerun. A card waiting on the user is left out: its tasks stay as they are until the user's
 * answer reaches the main session, and `verifyWaiting` names the card.
 */
export function verifyFailures(plan: BoardPlan): VerifyFailure[] {
	const rerunnable = openCards(plan).filter((card) => card.verify.state !== 'waiting-user');
	const failures: VerifyFailure[] = [];
	for (const task of tasksOf(plan)) {
		if (task.status !== 'needs-rerun' || typeof task.outcome !== 'string') continue;
		const parsed = FAILED_OUTCOME.exec(task.outcome);
		if (!parsed) continue;
		const [, cardId = '', round = '', max = '', reason = ''] = parsed;
		if (!rerunnable.some((card) => card.id === cardId && Array.isArray(card.verify.checks) && card.verify.checks.includes(task.id))) continue;
		const card = rerunnable.find((entry) => entry.id === cardId);
		failures.push({ card: cardId, task: task.id, round: Number(round), max: Number(max), reason: reason.trim(), repeated: card ? repeatedGates(card) : [] });
	}
	return failures;
}

/** Cards that stopped looping and asked the user a question. */
export const verifyWaiting = (plan: BoardPlan): VerifyWaiting[] =>
	openCards(plan).flatMap((card) => (card.verify.state === 'waiting-user' && typeof card.verify.question === 'string' ? [{ card: card.id, question: card.verify.question }] : []));

/** The user chose Add and the plan has no verify task yet. */
export const verifyRequested = (plan: BoardPlan, choice: VerifyChoice | null | undefined): boolean => choice === 'add' && cardsOf(plan).length === 0;
