// The set of plans: discovering plans/<id>/ folders, starting and stopping their runtimes, looking one up for a request.

import { defaultPlanId } from '@agent-planner/core/storage/locations.ts';
import { PLAN_REMOVED_CLOSE, PLAN_REMOVED_EVENT } from '@agent-planner/core/domain/plan-removed.ts';
import { PLAN_ID_RE, globalPaths, listPlanIds, planPaths, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { DOCS_POLL_MS } from './config.ts';
import type { DashboardContext } from './context.ts';
import { createPlanRuntime } from './plan-runtime.ts';
import path from 'node:path';
import { pushPlansSummary } from './payload.ts';
import type { PlanRuntime } from './types.ts';

export function syncPlans(ctx: DashboardContext): void {
	const ids = listPlanIds(ctx.dataDir);
	let changed = false;
	for (const [id, plan] of ctx.plans) if (!ids.includes(id)) removePlan(plan);
	for (const id of ids) {
		const paths = planPaths(ctx.dataDir, id);
		const meta = readPlanMeta(paths.root);
		// Env overrides exist for tests and only ever apply to the configured default plan (AGENT_PLANNER_PLAN).
		const defaultRoot = (id === defaultPlanId() && process.env.DASHBOARD_ROOT) || '';
		const title = (defaultRoot && process.env.DASHBOARD_PLAN_TITLE) || meta.title || id;
		const known = ctx.plans.get(id);
		if (known) {
			// The CLIs change a plan's status and title on disk (plans.ts status, plan.ts closing a sub plan): follow them.
			if (known.status !== meta.status || known.title !== title) {
				known.status = meta.status;
				known.title = title;
				changed = true;
			}
			continue;
		}
		const runtime = createPlanRuntime({
			ctx,
			id,
			title,
			status: meta.status,
			stateDir: defaultRoot || paths.stateDir,
			docsDir: defaultRoot ? path.join(defaultRoot, 'docs') : paths.docsDir,
			globalDocsDir: globalPaths(ctx.dataDir).docsDir,
			commentsPath: (defaultRoot && process.env.DASHBOARD_COMMENTS_PATH) || paths.commentsPath,
			pendingRoot: defaultRoot || paths.pendingRoot,
			dbPath: (defaultRoot && process.env.DASHBOARD_DB_PATH) || paths.dbPath,
		});
		ctx.plans.set(id, runtime);
		changed = true;
		if (ctx.live.started) startPlanPolling(runtime);
	}
	if (changed) pushPlansSummary(ctx, true);
}

// A plans/<id>/ folder that was deleted: stop its polling, close its database, and drop its viewers (their pages show the plan as missing).

export function removePlan(plan: PlanRuntime): void {
	const { ctx } = plan;
	plan.stop();
	ctx.plans.delete(plan.id);
	// Open pages are told why, so they show the plan as missing instead of reconnecting to it.
	for (const res of ctx.sseClients) if (res.planId === plan.id) res.end(`event: ${PLAN_REMOVED_EVENT}\ndata: {}\n\n`);
	for (const socket of ctx.wsClients) if (socket.planId === plan.id) socket.close(PLAN_REMOVED_CLOSE.code, PLAN_REMOVED_CLOSE.reason);
	pushPlansSummary(ctx, true);
}


export const planFromRequest = (ctx: DashboardContext, value: unknown): PlanRuntime | undefined => {
	const id = typeof value === 'string' && value !== '' ? value : defaultPlanId();
	return id && PLAN_ID_RE.test(id) ? ctx.plans.get(id) : undefined;
};


export function startPlanPolling(plan: PlanRuntime): void {
	plan.watchState();
	plan.refreshPending();
	plan.refreshDocs();
	plan.refreshPlanDoc();
	plan.refreshComments();
	plan.refreshTraces();
	plan.timers.push(
		setInterval(plan.refreshPlanDoc, DOCS_POLL_MS),
		setInterval(plan.refreshTraces, 1000),
		setInterval(plan.refreshAttachments, 2000),
		setInterval(plan.refreshPending, DOCS_POLL_MS),
		setInterval(plan.refreshDocs, DOCS_POLL_MS),
		setInterval(plan.refreshComments, DOCS_POLL_MS),
		setInterval(plan.pollState, DOCS_POLL_MS),
	);
}
