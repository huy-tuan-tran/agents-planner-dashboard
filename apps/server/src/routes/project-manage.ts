// POST /api/projects/manage: the page's project form (plan j-one-port, j-17). The user renames a project, detaches one of its repos or removes
// it; the request names the project by id and a repo by its name in the project, never a path. Without `apply` it answers the preview (the
// refusals, or one line per step as a dry run says it) and a token for it; with `apply` it plans again, applies only when the plan still gives
// that same preview (the token), and answers the lines it wrote. The checks and the steps are core's (integrations/project-manage.ts), the
// ones projects.ts runs.

import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { newTraceId } from '@agent-planner/core/domain/trace.ts';
import { type ProjectChange, planProjectChange } from '@agent-planner/core/integrations/project-manage.ts';
import { runSetupSteps } from '@agent-planner/core/integrations/project-setup.ts';
import { PROJECT_ID_RE, REPO_NAME_RE } from '@agent-planner/core/storage/projects.ts';
import type { DashboardContext } from '../context.ts';
import { guardedJsonBody, sendJson } from '../http.ts';
import { pushPlansSummary } from '../payload.ts';
import { syncPlans } from '../plans.ts';
import { syncProjects } from '../projects.ts';
import { pushActivity } from '../state.ts';

const TITLE_MAX = 80;

/** The change a request asks for, checked against the patterns, or why it is not one. */
function changeOf(body: Record<string, unknown>): ProjectChange | { error: string } {
	const project = typeof body.project === 'string' ? body.project : '';
	if (!PROJECT_ID_RE.test(project)) return { error: 'name a project by its id' };
	if (body.action === 'rename') {
		const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
		if (!title || title.length > TITLE_MAX) return { error: `the new title must be 1 to ${TITLE_MAX} characters` };
		return { action: 'rename', project, title };
	}
	if (body.action === 'detach') {
		const repo = typeof body.repo === 'string' ? body.repo : '';
		if (!REPO_NAME_RE.test(repo)) return { error: 'name the repo by its name in the project' };
		return { action: 'detach', project, repo };
	}
	if (body.action === 'remove') return { action: 'remove', project };
	return { error: 'action must be rename, detach or remove' };
}

/** A token for one preview: the change and the exact lines it would print, so Confirm applies only what the user saw. */
const previewToken = (change: ProjectChange, lines: readonly string[]): string => createHash('sha256').update(JSON.stringify({ change, lines })).digest('hex').slice(0, 24);

export async function handleProjectManage(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const change = changeOf(body);
	if ('error' in change) return sendJson(res, 400, { error: change.error });
	const caller = { session: 'user', trace: newTraceId(), actor: 'user' as const };
	const plan = planProjectChange(ctx.dataDir, ctx.stateDir, change, caller);
	if (plan.refusals.length) return sendJson(res, 409, { error: plan.refusals[0], refusals: plan.refusals });
	const preview = runSetupSteps(plan.steps, true).lines.map((line) => line.text);
	const token = previewToken(change, preview);
	if (body.apply !== true) return sendJson(res, 200, { lines: preview, token });
	if (body.token !== token) return sendJson(res, 409, { error: 'the project changed since the preview: look at the new preview and confirm again', lines: preview, token });
	const { status, lines } = runSetupSteps(plan.steps, false);
	syncProjects(ctx);
	syncPlans(ctx);
	pushActivity(ctx, { kind: 'plan', plan: change.project, text: `You ${change.action === 'rename' ? 'renamed' : change.action === 'detach' ? `detached ${change.repo} from` : 'removed'} project ${change.project}` });
	pushPlansSummary(ctx, true);
	const texts = lines.map((line) => line.text);
	return status === 0 ? sendJson(res, 200, { lines: texts, trace: caller.trace }) : sendJson(res, 500, { error: texts.at(-1) ?? 'failed', lines: texts });
}
