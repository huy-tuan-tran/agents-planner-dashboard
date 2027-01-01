// The disk side of a plan's autonomy cap (the rules are in packages/core/src/domain/plan-cap.ts): reading the user's answer to a question item,
// the verify rounds a plan's cards have used, and writing the cap with its history line and trace event. Shared by plan.ts (a card's answer),
// plans.ts (cap) and harness-eval.ts (run --plan).

import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { evalRoundDecision, verifyRoundsUsed, type CapAnswer, type EvalRoundDecision } from '@agent-planner/core/domain/plan-cap.ts';
import { recommendedRounds } from '@agent-planner/core/domain/question-card.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { ANSWERED_IN_CHAT_OUTCOME } from '@agent-planner/core/domain/user-said.ts';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { withFileLock } from '@agent-planner/core/storage/fs-safe.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { extraPlanDir, planPaths, readPlanMeta, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import type { PlanCap } from '@agent-planner/core/types/plans.ts';
import { appendHistory, loadPlan } from './plan-store.ts';
import type { CallerIds } from './cli-caller.ts';

export type AnsweredQuestion = { ok: true; words: string; kind: string; task: string; outcome: string; reason: string; body: string; commentsOpen: boolean } | { ok: false; message: string };

/**
 * The user's answer to question item `id` in the folder `planDir`: refused while the item is still in Pending review (only the user moves an
 * item out of it, so an agent cannot answer for the user), gone, discarded, withdrawn or answered in chat. `words` are their Complete note and their comments.
 */
export function answeredQuestion(planDir: string, commentsPath: string, id: string, goneHint: string): AnsweredQuestion {
	// Carrying out an answer (a cap raise, a verify unlock) is acting on the user's approval.
	const delegated = delegateRefusal("carries out the user's answer");
	if (delegated) return { ok: false, message: delegated };
	const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
	const item = store.readItem(id);
	store.close();
	if (!item) return { ok: false, message: `question ${id} is gone: ${goneHint}` };
	if (item.status === 'pending') return { ok: false, message: `question ${id} is still in Pending review: the user has not answered it yet. Wait for their answer (it reaches you as a pickup item).` };
	if (item.status === 'done' && (item.outcome === 'discarded' || item.outcome === 'withdrawn')) return { ok: false, message: `question ${id} was ${item.outcome}, not answered by the user` };
	// The session's record of an answer in chat (pending.ts answered) is not the user's answer on the page: it raises no cap and unlocks no verify task.
	if (item.status === 'done' && item.outcome === ANSWERED_IN_CHAT_OUTCOME) return { ok: false, message: `question ${id} was answered in chat, not on the page: ask the user to answer it on the page` };
	const comments = existsSync(commentsPath) ? commentsOfItem(foldComments(readFileSync(commentsPath, 'utf8')), item) : [];
	const words = [item.outcome === 'user-complete' ? item.reason : '', ...comments.map((comment) => comment.text)].filter(Boolean).join(' / ');
	return { ok: true, words, kind: item.kind, task: item.task, outcome: item.outcome, reason: item.reason, body: item.body, commentsOpen: comments.some((comment) => comment.status === 'open') };
}

/** The most rounds any verify task of the plan has run (0 without a plan.json or a card). */
export function planVerifyRoundsUsed(planDir: string): number {
	try {
		const plan = loadPlan(path.join(planDir, 'plan.json'));
		return verifyRoundsUsed((plan?.tasks ?? []).flatMap((task) => (task.verify ? [task.verify.round] : [])));
	} catch {
		return 0;
	}
}

/** The user's answered question item for a cap, with the round count its recommended option names, or the refusal. */
export function capAnswer(base: string, planId: string, item: string): ({ ok: true } & CapAnswer) | { ok: false; message: string } {
	const found = answeredQuestion(extraPlanDir(base, planId), planPaths(base, planId).commentsPath, item, 'ask the user again with a new question item');
	if (!found.ok) return found;
	if (found.kind !== 'question') return { ok: false, message: `${item} is not a question item: the cap is raised only on the user's answer to a question (pending.ts add question ...)` };
	const recommended = recommendedRounds(found.body);
	// A cap card autopilot took (outcome autopilot, while the user's switch was on) picked its recommended option, as a Complete does.
	return { ok: true, item, words: found.words, task: found.task, completed: found.outcome === 'user-complete' || found.outcome === 'autopilot', recommended: recommended.ok ? recommended.rounds : null, recommendedProblem: recommended.ok ? '' : recommended.problem };
}

/** Writes the cap into the plan's plan-meta.json, with a history line and a trace event. */
export function recordCap(base: string, planId: string, cap: PlanCap, { session, trace }: CallerIds, event: { action: string; detail: string }): void {
	const dir = extraPlanDir(base, planId);
	updatePlanMeta(dir, { cap });
	const { historyFile } = readPlanMeta(dir);
	appendHistory(historyFile ? path.join(homeRepo(), historyFile) : path.join(dir, 'history.jsonl'), { at: new Date().toISOString(), plan: planId, op: event.action, detail: event.detail, session, trace });
	appendTraceEvent(dir, { trace, plan: planId, actor: 'agent', session, action: event.action, target: `plan:${planId}`, detail: event.detail });
}

/** Runs `fn` holding the plan's cap lock: every read-modify-write of the cap (a round reserved, a cap set or raised) goes through it. */
export const withCapLock = <T>(planDir: string, fn: () => T): T => withFileLock(path.join(planDir, '.cap.lock'), fn);

/**
 * Reserves one eval round: under the cap lock it re-reads the cap, refuses if the rounds are used, otherwise writes `evalRoundsUsed + 1`
 * (with its history line and trace event) before any session starts, so two runs started together cannot both take the last round.
 */
export function reserveEvalRound(base: string, planId: string, ids: CallerIds, commands: { askUser: string; raise: string }): EvalRoundDecision {
	// The rounds are the ones the user approved.
	const delegated = delegateRefusal("spends the user's eval rounds");
	if (delegated) return { ok: false, message: delegated };
	const dir = extraPlanDir(base, planId);
	return withCapLock(dir, () => {
		const cap = readPlanMeta(dir).cap;
		const decision = evalRoundDecision(cap, planId, commands);
		if (decision.ok) recordCap(base, planId, { ...cap, evalRoundsUsed: decision.used }, ids, { action: 'plan.eval-round', detail: `eval round ${decision.used} of ${cap.evalRounds}` });
		return decision;
	});
}

/** An answered question can serve one purpose: a cap raise or a verify task's answer. The cap's answeredItems is the one record of both. */
export const answerConsumed = (planDir: string, item: string): boolean => readPlanMeta(planDir).cap.answeredItems.includes(item);

/**
 * Claims a question for a card's answer (changeCap claims a cap's under the same lock): true when it was free and is now recorded, false
 * when another use took it first. Check and record happen under one lock, so two uses racing for one answer cannot both win.
 */
export function claimAnswer(planDir: string, item: string): boolean {
	return withCapLock(planDir, () => {
		const cap = readPlanMeta(planDir).cap;
		if (cap.answeredItems.includes(item)) return false;
		updatePlanMeta(planDir, { cap: { ...cap, answeredItems: [...cap.answeredItems, item] } });
		return true;
	});
}
