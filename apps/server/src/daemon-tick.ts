// ---------------------------------------------------------------------------
// The daemon part of the server: every few seconds it (1) records when a plan's main session goes
// quiet or comes back (activity feed + trace, actor "daemon"), and (2) when the user switched
// auto-nudge on (`daemon.ts set auto-nudge on`), nudges the main session by itself the moment a
// NEW item reaches pickup. Auto-nudge is off by default, uses the same fixed sentence, guards and
// rate limit as the button, and ignores items already in pickup when the server started. (3) While a
// page that shows peer sessions is open, it polls Orca's state of their owner's Run (addons/peers/routes.ts,
// read only, at most every 10 s per owner) and pushes the pages whose peer windows changed.
// ---------------------------------------------------------------------------

import { broadcast, broadcastProject, daemonSettings, mainSessionInfo } from './payload.ts';
import { pagesShowing, pollPeers } from './addons/installed.ts';
import { pushActivity } from './state.ts';
import type { DashboardContext } from './context.ts';
import { backfillCommentBatches } from './routes/pending.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { isStuck } from '@agent-planner/core/domain/working.ts';
import { performNudge } from './routes/terminal.ts';
import { nudgeEnabled } from './switches.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

export const DAEMON_TICK_MS = Number(process.env.DASHBOARD_DAEMON_TICK_MS || 3000);

/** Polls the peers' owners in the background (an Orca call may take seconds), then pushes the pages that show a changed window. */
function pollPeerStates(ctx: DashboardContext): void {
	void pollPeers(ctx)
		.then((owners) => {
			const pages = new Set(owners.flatMap((owner) => pagesShowing(ctx, owner)));
			for (const page of pages) (page.project ? broadcastProject : broadcast)(page);
		})
		.catch((err: unknown) => console.error('[dashboard] polling peer sessions failed:', errorMessage(err)));
}

/** One tick for one dashboard: every value it reads or pushes is that dashboard's. */
export async function daemonTick(ctx: DashboardContext): Promise<void> {
	pollPeerStates(ctx);
	const settings = daemonSettings(ctx);
	for (const plan of ctx.plans.values()) {
		// Once the plan's data has had time to load (comments, inbox, plan document), file orphaned comments.
		if (!ctx.tick.backfilled.has(plan.id) && Date.now() - plan.startedAt > 2500) {
			ctx.tick.backfilled.add(plan.id);
			try {
				backfillCommentBatches(plan);
			} catch (err) {
				console.error('[dashboard] backfilling comment batches failed:', errorMessage(err));
			}
		}
		const main = mainSessionInfo(ctx, plan.id);
		const before = ctx.tick.lastMainState.get(plan.id);
		ctx.tick.lastMainState.set(plan.id, main.state);
		if (before !== undefined && before !== main.state && (before === 'alive' || main.state === 'alive')) {
			const text = `${ctx.plans.size > 1 ? `[${plan.id}] ` : ''}Main session ${main.sessionShort || '(none)'}: ${before} -> ${main.state}`;
			pushActivity(ctx, { kind: 'main', plan: plan.id, text });
			appendTraceEvent(plan.traceRoot, { trace: 'tr_mainhealth', plan: plan.id, actor: 'daemon', session: null, action: `main.${main.state}`, target: `plan:${plan.id}`, detail: text });
		}
		const waiting = plan.pending.filter((item) => item.status === 'pickup' && (!item.working || isStuck(item.working))).map((item) => item.id);
		const seen = ctx.tick.autoNudged.get(plan.id);
		if (!seen) {
			ctx.tick.autoNudged.set(plan.id, new Set(waiting)); // items already waiting at startup are not auto-nudged
			continue;
		}
		const fresh = waiting.filter((id) => !seen.has(id));
		if (fresh.length === 0) continue;
		if (!settings.autoNudge || !nudgeEnabled(ctx)) {
			for (const id of fresh) seen.add(id);
			continue;
		}
		const { status } = await performNudge(plan, { auto: true });
		// Sent, or cannot be sent right now (no live main session): do not retry in a loop.
		if (status !== 429) for (const id of fresh) seen.add(id);
	}
}

// Comments on a document (Plan document, a Decision doc, the Task board, Key findings) are filed as ONE
// review item per document, in Pending review, so the user can send them all to the main session with a
// single move to pickup. The batch is the set of comments sharing the item's trace; while the item is still
// in pending/ new comments join it (its title and body are rewritten), once it has been moved on a new
// comment starts a new batch. The item is written by the dashboard server (session "dashboard-server").
// A batch's comments are those that share its trace, plus `members` (older comments filed into it later).
