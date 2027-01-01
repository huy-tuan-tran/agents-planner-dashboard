// Plan management writes: switch a plan's status, delete it (a move), and start/stop the plan's main Claude session in a tmux session
// the dashboard owns. Plans and tasks are never created from the page: an agent session does that with plans.ts / plan.ts.
// Everything the request can name is an existing plan id (pattern-checked); the command run for a session is fixed (`apps/cli/session.ts`
// through execFile, never a shell).

import { existsSync } from 'node:fs';
import { cliPath } from '@agent-planner/core/domain/commands.ts';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import { PLAN_STATUSES, deletePlan, extraPlanDir, isPlanStatus, planFootprint, setPlanStatus } from '@agent-planner/core/storage/plans.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import type { PlanDeletePreview, PlanRuntime } from '../types.ts';
import { deleteBlockers, peersOfPlan, withoutDeletedPlan } from '@agent-planner/core/domain/plan-delete.ts';
import { peerCounts } from '@agent-planner/core/domain/peer-state.ts';
import { unfinishedTasksOf } from '../addons/installed.ts';
import { plansOwnedBy, rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { readRegistry, updateRegistry } from '@agent-planner/core/storage/sessions.ts';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { gap } from '../config.ts';
import { guardedJsonBody, sendJson } from '../http.ts';
import { pushPlansSummary } from '../payload.ts';
import { planFromRequest, removePlan, syncPlans } from '../plans.ts';
import { pageFromRequest, unknownPage } from '../page-ref.ts';
import { execFileAsync, pushActivity } from '../state.ts';
import type { DashboardContext } from '../context.ts';
import { dashboardEnv, sessionStartEnabled } from '../switches.ts';
import { sessionPrompt, stopChatSession } from './terminal.ts';

export const MAX_PLANS = 50;
export const TITLE_MAX = 80;
const SESSION_MIN_GAP_MS = gap(3000);
const userTrace = (plan: PlanRuntime, action: string, target: string, detail: string) => appendTraceEvent(plan.traceRoot, { trace: newTraceId(), plan: plan.id, actor: 'user', session: null, action, target, detail });

// POST /api/plans/status {plan, status: "draft"|"active"}
export async function handlePlanStatus(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const plan = planFromRequest(ctx, body.plan);
	if (!plan) return sendJson(res, 400, { error: 'unknown plan' });
	const status = body.status;
	if (!isPlanStatus(status)) return sendJson(res, 400, { error: `status must be one of ${PLAN_STATUSES.join(', ')}` });
	try {
		setPlanStatus(extraPlanDir(ctx.dataDir, plan.id), status);
	} catch (err) {
		return sendJson(res, 500, { error: errorMessage(err) });
	}
	plan.status = status;
	userTrace(plan, 'plan.status', `plan:${plan.id}`, status);
	pushPlansSummary(ctx, true);
	return sendJson(res, 200, { id: plan.id, status: plan.status });
}

// POST /api/session/start {plan | project, resume?} and /api/session/stop {plan | project}: the dashboard's own tmux session "dashboard-<plan>"
// (a project's main session: "dashboard-project_<id>") running `claude` (apps/cli/session.ts does the registration). DASHBOARD_SESSION_START=off
// removes both. The header's Stop on a chat session stops its chat host the same way as the chat's own Stop (stopChatSession).
export async function handleSessionControl(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, action: 'start' | 'stop'): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	if (!sessionStartEnabled(ctx)) return sendJson(res, 403, { error: 'starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)' });
	const plan = pageFromRequest(ctx, body);
	if (!plan) return sendJson(res, 400, { error: unknownPage(body) });
	const owner: MainSessionOwner = plan.project ? { kind: 'project', id: plan.project } : { kind: 'plan', id: plan.id };
	const rootId = plan.project ? plan.id : rootPlanOf(ctx.dataDir, plan.id);
	if (rootId !== plan.id) return sendJson(res, 409, { error: `"${plan.id}" is a sub plan: its main session is the one of "${rootId}"` });
	const last = ctx.limits.sessionAction.get(plan.id) ?? 0;
	if (Date.now() - last < SESSION_MIN_GAP_MS) return sendJson(res, 429, { error: 'wait a few seconds' });
	ctx.limits.sessionAction.set(plan.id, Date.now());
	const registry = readRegistry(ctx.stateDir);
	if (action === 'stop' && (owner.kind === 'plan' ? registry.plans : registry.projects)[owner.id]?.engine === 'chat') {
		const stopped = await stopChatSession(plan, owner);
		return sendJson(res, stopped.status, stopped.body);
	}
	const resume = body.resume === true;
	const ownerArgs = owner.kind === 'project' ? ['--project', owner.id] : ['--plan', owner.id];
	const args = action === 'start' ? ['start', ...(resume ? ['--resume'] : []), ...ownerArgs, ...(resume ? [] : ['--', sessionPrompt(owner)])] : ['stop', ...ownerArgs];
	const result = await execFileAsync(process.execPath, [cliPath('session'), ...args], { cwd: HOME_DIR, timeout: 20000, env: dashboardEnv(ctx) });
	if (!result.ok) return sendJson(res, 409, { error: ((result.stderr || result.error).trim().split('\n')[0] ?? '').slice(0, 300) });
	userTrace(plan, action === 'start' ? 'session.start' : 'session.stop', plan.project ? plan.id : `plan:${plan.id}`, resume ? 'resume' : '');
	pushActivity(ctx, { kind: 'plan', plan: plan.id, text: `You ${action === 'start' ? 'started' : 'stopped'} the main session of ${plan.title}` });
	pushPlansSummary(ctx, true);
	return sendJson(res, 200, { message: result.stdout.trim().split('\n')[0] ?? '' });
}

// GET /api/plans/footprint?plan=<id>: what deleting the plan would move and what blocks it (read-only, for the confirm box).
export function planDeletePreview(plan: PlanRuntime): PlanDeletePreview {
	const { ctx } = plan;
	const registry = readRegistry(ctx.stateDir);
	const countingPeers = peersOfPlan(registry, plan.id).filter((peer) => peerCounts(peer, unfinishedTasksOf(ctx)));
	return { id: plan.id, title: plan.title, footprint: planFootprint(ctx.dataDir, plan.id), blockers: deleteBlockers({ dir: extraPlanDir(ctx.dataDir, plan.id), mainSession: registry.plans[rootPlanOf(ctx.dataDir, plan.id)], subplans: plansOwnedBy(ctx.dataDir, plan.id).slice(1), countingPeers }) };
}

// POST /api/plans/delete {plan, confirm}: moves plans/<id>/ to plans/_deleted/<id>-<timestamp>/ (nothing is erased; plans.ts restore
// moves it back). The person must type the plan id (`confirm`), and it is refused while the main session is alive or anything is
// still in pickup or open.
export async function handlePlanDelete(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const plan = planFromRequest(ctx, body.plan);
	if (!plan) return sendJson(res, 400, { error: 'unknown plan' });
	if (body.confirm !== plan.id) return sendJson(res, 400, { error: `type the plan id (${plan.id}) to confirm` });
	if (!existsSync(extraPlanDir(ctx.dataDir, plan.id))) return sendJson(res, 409, { error: `plan "${plan.id}" has no plans/${plan.id}/ folder to move (old layout)` });
	const preview = planDeletePreview(plan);
	if (preview.blockers.length) return sendJson(res, 409, { error: preview.blockers.join('; '), blockers: preview.blockers });
	try {
		userTrace(plan, 'plan.delete', `plan:${plan.id}`, `moved to plans/_deleted (${preview.footprint.archived} archived items, ${preview.footprint.comments} comments)`);
		removePlan(plan);
		const moved = deletePlan(ctx.dataDir, plan.id);
		// One registry write: the plan's entry, and its peers that no longer count (with the plan gone, none does) with their early links.
		updateRegistry(ctx.stateDir, (registry) => withoutDeletedPlan(registry, plan.id, unfinishedTasksOf(ctx)));
		pushActivity(ctx, { kind: 'plan', plan: plan.id, text: `You deleted plan: ${plan.title} (moved to plans/_deleted)` });
		pushPlansSummary(ctx, true);
		return sendJson(res, 200, { id: plan.id, movedTo: `plans/_deleted/${moved.split('/').pop()}` });
	} catch (err) {
		syncPlans(ctx);
		return sendJson(res, 500, { error: errorMessage(err) });
	}
}
