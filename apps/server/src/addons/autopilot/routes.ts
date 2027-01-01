// POST /api/autopilot/extend { project } (below) is its Extend click. POST /api/autopilot { project, on, plan? }: the user's switch for a project's autopilot (apps/server/src/addons/autopilot/autopilot.ts writes the switch file and
// the trace event). It sends nothing to any terminal and starts no process. Same guards as every POST; a turn-on waits 3 s per project (turning off never waits);
// DASHBOARD_AUTOPILOT=off refuses turning it on. GET /api/autopilot?project= answers the same view the project snapshot carries.

import { guardedJsonBody, sendJson } from '../../http.ts';
import { gap } from '../../config.ts';
import { autopilotView, extendAutopilot, turnAutopilotOff, turnAutopilotOn } from './autopilot.ts';
import { projectFromRequest } from '../../page-ref.ts';
import { planFromRequest } from '../../plans.ts';
import { broadcastProject } from '../../payload.ts';
import { projectRuntimeOf } from '../../shared-view.ts';
import { autopilotEnabled } from '../../switches.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DashboardContext } from '../../context.ts';

const MIN_GAP_MS = gap(3000);

export async function handleAutopilot(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const project = projectFromRequest(ctx, body.project);
	if (!project) return sendJson(res, 400, { error: 'unknown project' });
	if (typeof body.on !== 'boolean') return sendJson(res, 400, { error: 'on must be true or false' });
	if (body.on && !autopilotEnabled(ctx)) return sendJson(res, 403, { error: 'autopilot is disabled (DASHBOARD_AUTOPILOT=off)' });
	// The plan whose end turns it off again: one of this project's plans, else none.
	let plan = '';
	if (body.on && body.plan !== undefined && body.plan !== '') {
		const named = planFromRequest(ctx, body.plan);
		if (!named || projectRuntimeOf(named)?.id !== project.id) return sendJson(res, 400, { error: 'plan is not a plan of this project' });
		plan = named.id;
	}
	// Already on: nothing to do (a second turn-on would start a new nonce and drop the takes so far).
	if (body.on && autopilotView(ctx, project.project).on) return sendJson(res, 200, autopilotView(ctx, project.project));
	// Turning off is the safe direction and is never rate limited: only a turn-on waits (and it is not held up by an Extend, which has its own bucket).
	if (body.on) {
		const last = ctx.limits.autopilot.get(project.id) ?? 0;
		if (Date.now() - last < MIN_GAP_MS) return sendJson(res, 429, { error: 'wait a few seconds' });
		ctx.limits.autopilot.set(project.id, Date.now());
	}
	let summaryError: string | undefined;
	if (body.on) {
		if (!turnAutopilotOn(project, plan)) return sendJson(res, 500, { error: 'could not record the switch in the trace' });
	} else {
		// Turning off always takes effect; a summary card that could not be written is reported next to the off state.
		const off = turnAutopilotOff(project);
		summaryError = off?.summaryError;
	}
	project.refreshTraces();
	broadcastProject(project);
	return sendJson(res, 200, { ...autopilotView(ctx, project.project), ...(summaryError ? { summaryError } : {}) });
}

/**
 * POST /api/autopilot/extend { project }: the user's Extend click, the 24 hours again from now (extendAutopilot). Exactly as strong as the turn-on click:
 * the same POST guard (Origin, `x-dashboard`, JSON body), the same project check and 3 s limit, DASHBOARD_AUTOPILOT=off refuses it, and the network
 * view lists it as a write. `409` when the switch is not on (an expired one is turned on again, with the confirm step).
 */
export async function handleAutopilotExtend(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const project = projectFromRequest(ctx, body.project);
	if (!project) return sendJson(res, 400, { error: 'unknown project' });
	if (!autopilotEnabled(ctx)) return sendJson(res, 403, { error: 'autopilot is disabled (DASHBOARD_AUTOPILOT=off)' });
	if (!autopilotView(ctx, project.project).on) return sendJson(res, 409, { error: 'autopilot is not on: turn it on again' });
	const last = ctx.limits.autopilotExtend.get(project.id) ?? 0;
	if (Date.now() - last < MIN_GAP_MS) return sendJson(res, 429, { error: 'wait a few seconds' });
	ctx.limits.autopilotExtend.set(project.id, Date.now());
	const extended = extendAutopilot(project);
	if (extended === 'not-on') return sendJson(res, 409, { error: 'autopilot is not on: turn it on again' });
	if (extended === 'trace') return sendJson(res, 500, { error: 'could not record the extension in the trace' });
	project.refreshTraces();
	broadcastProject(project);
	return sendJson(res, 200, autopilotView(ctx, project.project));
}

/** GET /api/autopilot?project=<id>. */
export function autopilotReply(ctx: DashboardContext, projectId: string | null): { status: number; body: unknown } {
	const project = projectFromRequest(ctx, projectId);
	return project ? { status: 200, body: autopilotView(ctx, project.project) } : { status: 404, body: { error: 'unknown project' } };
}
