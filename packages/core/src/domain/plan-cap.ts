// A plan's autonomy cap: how many rounds it may run on its own before the user is asked. It counts rounds only (harness eval rounds and verify
// card rounds), never money or tokens. The plan's main session sets it (plans.ts cap, default 3 and 3); raising a cap already reached needs the
// user's answered question item: their words checked with the same rule as a verify task's answer (answerRefusal), or, with no words, the
// round count the card's recommended option names. Pure: the CLIs read and write the plan's plan-meta.json (storage/plans.ts) around these
// functions.

import { capQuestionMarker } from './cap-markers.ts';
import { MAX_VERIFY_ROUNDS, answerRefusal } from './verify-cards.ts';
import type { PlanCap } from '../types/plans.ts';

/** The most eval rounds a cap can allow. */
export const MAX_EVAL_ROUNDS = 20;

/** The user's answered question item, as the CLI read it: its id and the user's words (their Complete note and comments). */
export interface CapAnswer {
	item: string;
	words: string;
	/** The item's task marker: a question asked for a cap carries `cap:eval` or `cap:verify`. */
	task: string;
	/** The round count the card's recommended option names (recommendedRounds in question-card.ts): what a Complete with no note gives; null when it names none. */
	recommended?: number | null;
	/** Why recommendedRounds gave no count (its refusal line), '' when it gave one: the refusal names it so the session sees what to fix. */
	recommendedProblem?: string;
	/** The user pressed Complete (outcome user-complete): only that picks the recommended option; a Move to pickup with no comment picks nothing. */
	completed?: boolean;
}

export { capQuestionMarker };

/** What `plans.ts cap <plan>` asks for: the values to set (each may be missing) and the answer that backs a raise. */
export interface CapRequest {
	evalRounds?: number;
	verifyRounds?: number;
	answer?: CapAnswer | null;
}

export type CapChange = { ok: true; cap: PlanCap; lines: string[] } | { ok: false; message: string };

/** The eval round that would start now, or the refusal that tells the session to ask the user. */
export type EvalRoundDecision = { ok: true; used: number; left: number } | { ok: false; message: string };

/** A cap is reached when its rounds are all used. */
export const evalCapReached = (cap: PlanCap): boolean => cap.evalRoundsUsed >= cap.evalRounds;

/** The highest round any verify task of the plan has run: what the verify cap is measured against. */
export const verifyRoundsUsed = (cardRounds: readonly number[]): number => Math.max(0, ...cardRounds);

/** `plans.ts cap <plan>` with no flag: the cap and what is used. */
export function capSummary(cap: PlanCap, verifyUsed: number): string[] {
	return [
		`eval rounds: ${cap.evalRoundsUsed} of ${cap.evalRounds} used${evalCapReached(cap) ? ' (reached: ask the user)' : ''}`,
		`verify task rounds: new verify tasks start with a limit of ${cap.verifyRounds}; the most any verify task has run is ${verifyUsed}${verifyUsed >= cap.verifyRounds ? ' (reached)' : ''}`,
	];
}

/** Counts one eval round against the cap, or refuses with what the session does next. */
export function evalRoundDecision(cap: PlanCap, plan: string, commands: { askUser: string; raise: string }): EvalRoundDecision {
	if (!evalCapReached(cap)) return { ok: true, used: cap.evalRoundsUsed + 1, left: cap.evalRounds - cap.evalRoundsUsed - 1 };
	return {
		ok: false,
		message: [
			`plan ${plan} has used its ${cap.evalRounds} eval round(s): the cap is reached, so this run needs the user's answer.`,
			`Ask them with a question item (${commands.askUser}; keep --task ${capQuestionMarker('eval')}) naming the next round and what you expect from it, and wait for their answer.`,
			`Raise the cap only with their answered item: ${commands.raise}`,
		].join('\n'),
	};
}

/**
 * Why the user's answer does not back raising the cap to `rounds`, or null. With their own words (a Complete note or a comment), the same words
 * rule as a card's --rounds answer: they must name more rounds. With none, Complete picked the card's recommended option, so it gives exactly the
 * round count that option names, and nothing when it names none (an older card): ask again rather than guess.
 */
export function capAnswerRefusal(answer: CapAnswer, flag: string, rounds: number): string | null {
	if (answer.words.trim()) return answerRefusal(answer.words, 'rounds', undefined);
	if (!answer.completed) return `the user moved question ${answer.item} to pickup with no comment, not Complete: it picks no option. Ask them again, or send it back with pending.ts review`;
	const recommended = answer.recommended ?? null;
	if (recommended === null) return `the user completed question ${answer.item} with no note, and its recommended option names no single round count the page shows, so the answer gives none: ask again with a new question whose recommended option names the total (pending.ts add question ... --task ${answer.task})${answer.recommendedProblem ? `\n  ${answer.recommendedProblem}` : ''}`;
	if (recommended !== rounds) return `the user completed question ${answer.item} with no note, which picks its recommended option: ${recommended} rounds. Run it with ${flag} ${recommended}, or ask again`;
	return null;
}

/** Applies a request to the cap. Setting is free until a cap is reached; raising a reached cap needs the user's answered item, once per item. */
export function changeCap(cap: PlanCap, verifyUsed: number, request: CapRequest): CapChange {
	const { evalRounds, verifyRounds } = request;
	if (evalRounds !== undefined && (!Number.isInteger(evalRounds) || evalRounds < 0 || evalRounds > MAX_EVAL_ROUNDS)) return { ok: false, message: `--eval-rounds takes a whole number from 0 to ${MAX_EVAL_ROUNDS}` };
	if (verifyRounds !== undefined && (!Number.isInteger(verifyRounds) || verifyRounds < 1 || verifyRounds > MAX_VERIFY_ROUNDS)) return { ok: false, message: `--verify-rounds takes a whole number from 1 to ${MAX_VERIFY_ROUNDS}` };

	const evalRaise = evalRounds !== undefined && evalRounds > cap.evalRounds && evalCapReached(cap) ? evalRounds - cap.evalRounds : 0;
	const verifyRaise = verifyRounds !== undefined && verifyRounds > cap.verifyRounds && verifyUsed >= cap.verifyRounds ? verifyRounds - cap.verifyRounds : 0;
	const raise = Math.max(evalRaise, verifyRaise);
	if (evalRaise > 0 && verifyRaise > 0) return { ok: false, message: 'the cap is reached for both kinds of rounds: raise one at a time, each on its own question (--eval-rounds first, then --verify-rounds)' };
	const next: PlanCap = { ...cap, evalRounds: evalRounds ?? cap.evalRounds, verifyRounds: verifyRounds ?? cap.verifyRounds };
	const lines: string[] = [];
	if (raise > 0) {
		const { answer } = request;
		const marker = capQuestionMarker(evalRaise > 0 ? 'eval' : 'verify');
		if (!answer) return { ok: false, message: `the cap is already reached: raising it needs the user's answer. Ask them with a question item (pending.ts add question "<title>" --body-file <file> --task ${marker} --trace <id|new>), wait until they answer it, then add --item <that question>` };
		if (answer.task !== marker) return { ok: false, message: `question ${answer.item} was not asked for this cap (its task is "${answer.task || 'none'}", not ${marker}): ask the user with pending.ts add question "<title>" --body-file <file> --task ${marker} --trace <id|new>. An answer given to a verify task or another question is never reused for a cap` };
		if (cap.answeredItems.includes(answer.item)) return { ok: false, message: `question ${answer.item} already raised this cap once: ask the user again with a new question` };
		const refusal = evalRaise > 0 ? capAnswerRefusal(answer, '--eval-rounds', next.evalRounds) : capAnswerRefusal(answer, '--verify-rounds', next.verifyRounds);
		if (refusal) return { ok: false, message: refusal };
		next.answeredItems = [...cap.answeredItems, answer.item];
		lines.push(`raised on the user's answer (question ${answer.item})`);
	}
	if (next.evalRounds !== cap.evalRounds) lines.push(`eval rounds: ${cap.evalRounds} -> ${next.evalRounds}`);
	if (next.verifyRounds !== cap.verifyRounds) lines.push(`verify task rounds: ${cap.verifyRounds} -> ${next.verifyRounds} (verify tasks added from now on start with it; one already on the plan keeps its own limit)`);
	return { ok: true, cap: next, lines };
}
