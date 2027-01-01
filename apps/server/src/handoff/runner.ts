// Carries a handoff card through its steps (specs/core/terminal-and-chat.md, "Handoff"). It acts only on the runs the user's click recorded
// (run-store.ts); the state is on the card, so each tick reads it again and a restarted server carries on from there. Messages are claimed before
// they are typed, so none is typed twice. A step past its time limit marks the card failed, and only the user's Complete runs it again.

import { advanceHandoffCard, finishHandoff, readHandoffCard, type HandoffCard } from '@agent-planner/core/integrations/handoff-write.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import { transcriptPath } from '@agent-planner/core/storage/sessions.ts';
import { brainstormDriver, chatMainDriver } from '../addons/installed.ts';
import type { DashboardContext } from '../context.ts';
import { chatEnabled } from '../switches.ts';
import { promptArrival, readTranscriptLines, transcriptSize } from '../transcript.ts';
import { unfinished } from './unfinished.ts';
import { claimSend, dropRun, readRuns, saveRun, updateRun, type HandoffRun } from './run-store.ts';
import { terminalDriver } from './terminal-driver.ts';
import { HANDOFF_LOOK_GAP_MS, handoffMaxMs, handoffStaleMs, stepLimitMs } from './times.ts';
import type { HandoffStepInput } from './types.ts';

const BY = { actor: 'daemon', session: null } as const;
const SEEN_EVERY_MS = 30_000;

/** Records the run of a card the user clicked for, ready to be carried out. */
export function recordRun(ctx: DashboardContext, card: HandoffCard, engine: HandoffRun['engine']): void {
	saveRun(ctx.stateDir, { card: card.id, project: card.project, kind: card.handoff.kind, oldSession: card.handoff.oldSession, engine, sent: '', asked: '', from: 0, textAt: '', seenAt: Date.now() });
}

/** Forgets a run: the card is finished, failed or discarded, and nothing more is done for it. */
export function endRun(ctx: DashboardContext, card: string): void {
	dropRun(ctx.stateDir, card);
	ctx.handoffIdle.delete(card);
}

/** For how long every look at this step of the card found the session idle. */
function idleFor(ctx: DashboardContext, card: string, step: string, idle: boolean): number {
	const now = Date.now();
	const last = ctx.handoffIdle.get(card);
	if (!idle) {
		ctx.handoffIdle.delete(card);
		return 0;
	}
	const since = last && last.step === step && now - last.seen <= HANDOFF_LOOK_GAP_MS ? last.since : now;
	ctx.handoffIdle.set(card, { step, since, seen: now });
	return now - since;
}

async function stepRun(ctx: DashboardContext, run: HandoffRun): Promise<void> {
	const ref = { base: ctx.dataDir, project: run.project, id: run.card };
	const card = readHandoffCard(ref);
	const plan = ctx.live.projects.get(projectScope(run.project));
	if (card && !plan) return;
	const step = card?.handoff.state.step;
	// Discarded or archived, finished, failed, or not the card of the click. A main session's card at `taken` waits for that session's `done`.
	if (!card || !plan || card.status !== 'pending' || card.handoff.kind !== run.kind || card.handoff.oldSession !== run.oldSession || !step || step === 'done' || step === 'failed' || (step === 'taken' && run.kind === 'main')) return endRun(ctx, run.card);
	const refresh = () => {
		plan.refreshPending();
		plan.refreshTraces();
	};
	// Only the step this look read is failed: a write or a take that landed meanwhile wins, and the next look carries on from it.
	const fail = (why: string) => {
		const result = advanceHandoffCard(ref, { type: 'fail', step, why, exact: true }, BY);
		if (result.ok || result.status !== 409) endRun(ctx, run.card);
		refresh();
	};
	try {
		const now = Date.now();
		if (!chatEnabled(ctx)) return fail('chat was turned off on this dashboard');
		if (now - run.seenAt > handoffStaleMs()) return fail('the dashboard was not running long enough to finish this: Complete runs it again');
		if (now - run.seenAt > SEEN_EVERY_MS) updateRun(ctx.stateDir, run.card, { seenAt: now });
		if (step === 'taken') {
			const finished = finishHandoff(ref, BY);
			if (!finished.ok) return fail(finished.error);
			return refresh();
		}
		if (step === 'written' && run.textAt !== card.handoff.stepAt) {
			run.textAt = card.handoff.stepAt;
			updateRun(ctx.stateDir, run.card, { textAt: run.textAt });
		}
		const key = `${step}|${card.handoff.stepAt}`;
		const age = now - Date.parse(card.handoff.stepAt);
		let unsaved = '';
		const live = () => {
			const current = readHandoffCard(ref);
			return current?.status === 'pending' && current.handoff.state.step === step && current.handoff.stepAt === card.handoff.stepAt && readRuns(ctx.stateDir).some((entry) => entry.card === run.card);
		};
		const input: HandoffStepInput = {
			ctx,
			plan,
			run,
			card,
			ref,
			overdue: age > stepLimitMs(card.handoff),
			maxed: age > handoffMaxMs(),
			sent: run.sent === key,
			live,
			claim: () => {
				const file = transcriptPath(run.oldSession);
				return live() && claimSend(ctx.stateDir, run.card, key, file ? transcriptSize(file) : 0);
			},
			markAsked: () => updateRun(ctx.stateDir, run.card, { asked: key }),
			arrival: (needle) => {
				if (run.asked === key) return 'submitted';
				const file = run.sent === key ? transcriptPath(run.oldSession) : null;
				const found = file ? promptArrival(file, needle, run.from) : null;
				// Remembered, so a transcript that grows past what one read takes cannot lose it.
				if (found === 'submitted') updateRun(ctx.stateDir, run.card, { asked: key });
				return found;
			},
			asked: (needle) => {
				// The record of the last claim: the ask's, until `/clear` is claimed.
				if (!run.sent.startsWith('writing|')) return false;
				if (run.asked === run.sent) return true;
				const file = transcriptPath(run.oldSession);
				if (!file || promptArrival(file, needle, run.from) !== 'submitted') return false;
				run.asked = run.sent;
				updateRun(ctx.stateDir, run.card, { asked: run.sent });
				return true;
			},
			unfinished: (needle, filedAt) => {
				const file = transcriptPath(run.oldSession);
				return unfinished(file ? readTranscriptLines(file).lines : [], needle, filedAt);
			},
			idleFor: (idle) => idleFor(ctx, run.card, key, idle),
			advance: (event) => {
				const result = advanceHandoffCard(ref, event, BY);
				// A 409 means the card moved meanwhile, which the next look reads; anything else is a card that cannot be saved.
				if (!result.ok && result.status !== 409) unsaved = result.error;
				return result.ok && result.changed;
			},
		};
		const driver = run.kind === 'brainstorm' ? brainstormDriver : run.engine === 'chat' ? chatMainDriver : terminalDriver;
		const outcome = await driver(input);
		if (unsaved) return fail(unsaved);
		if (outcome && 'fail' in outcome) return fail(outcome.fail);
		if (outcome && 'wait' in outcome && input.overdue) return fail(outcome.wait);
		if (outcome && 'busy' in outcome && input.maxed) return fail(outcome.busy);
		const after = readHandoffCard(ref)?.handoff;
		if (after && `${after.state.step}|${after.stepAt}` !== key) refresh();
	} catch (err) {
		console.error('[dashboard] handoff step failed:', errorMessage(err));
		try {
			fail('the dashboard hit an error while handing over');
		} catch {
			endRun(ctx, run.card);
		}
	}
}

/** One look at every run of a dashboard; a run already being looked at is left to that look. */
export async function tickHandoffs(ctx: DashboardContext): Promise<void> {
	await Promise.all(
		readRuns(ctx.stateDir).map(async (run) => {
			if (ctx.handoffs.has(run.card)) return;
			ctx.handoffs.add(run.card);
			try {
				await stepRun(ctx, run);
			} catch (err) {
				console.error('[dashboard] handoff step failed:', errorMessage(err));
			} finally {
				ctx.handoffs.delete(run.card);
			}
		}),
	);
}
