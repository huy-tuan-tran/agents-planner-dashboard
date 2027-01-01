// POST /api/plans/verify-choice {plan, choice: "add"|null}: the user's Verify the result click on an active root plan that has
// no verify task (null is Undo). It only writes plans/<id>/verify-choice.json; the main session learns of it from its hooks, never from a message.

import type { DashboardContext } from '../context.ts';
import { extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { isVerifyChoice, writeVerifyChoice } from '@agent-planner/core/storage/verify-choice.ts';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { guardedJsonBody, sendJson } from '../http.ts';
import { broadcast } from '../payload.ts';
import { planFromRequest } from '../plans.ts';

export async function handleVerifyChoice(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	// No fallback to the default plan: a click always names the plan it is on.
	const plan = typeof body.plan === 'string' ? planFromRequest(ctx, body.plan) : undefined;
	if (!plan) return sendJson(res, 400, { error: 'unknown plan' });
	const choice = body.choice;
	if (choice !== null && !isVerifyChoice(choice)) return sendJson(res, 400, { error: 'choice must be "add" or null' });
	if (rootPlanOf(ctx.dataDir, plan.id) !== plan.id) return sendJson(res, 409, { error: `"${plan.id}" is a sub plan: only a root plan has a verify task` });
	if (plan.status !== 'active') return sendJson(res, 409, { error: `plan "${plan.id}" is ${plan.status}: only an active plan takes a verify task` });
	if (Object.values(plan.taskDetails ?? {}).some((details) => details.kind === 'verify')) return sendJson(res, 409, { error: `plan "${plan.id}" already has a verify task` });
	try {
		const record = writeVerifyChoice(extraPlanDir(ctx.dataDir, plan.id), choice);
		appendTraceEvent(plan.traceRoot, { trace: newTraceId(), plan: plan.id, actor: 'user', session: null, action: 'plan.verify-choice', target: `plan:${plan.id}`, detail: choice ?? 'undo' });
		broadcast(plan);
		return sendJson(res, 200, { plan: plan.id, verifyChoice: record });
	} catch (err) {
		return sendJson(res, 500, { error: errorMessage(err) });
	}
}
