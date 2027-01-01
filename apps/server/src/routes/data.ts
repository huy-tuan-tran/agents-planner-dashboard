// POST /api/data/prune (specs/core/data-lifecycle.md, "Prune"): the user's click on the project page's Prune control. `{ project, months, picturesOnly?, dryRun? }`
// answers what a prune of that project would remove (counts and sizes, nothing removed); only `dryRun: false` WITH `confirm: true` and the one-time `token` of a preview of the same project, months and pictures-only (single use, 10 minutes) removes it: archived review
// cards older than N months with their attachment folders and the rolled log months of the project and each of its plans, or (`picturesOnly`) only those
// attachment folders. It is the one deletion of history the dashboard offers, so it is the user's alone: guarded like every POST (same Origin, the x-dashboard
// header), loopback only (`NETWORK_LOCAL_ONLY`: the network view never reaches it), one real prune per project per 5 seconds, a user trace line per folder that lost
// something, and no message to any session. The request names a project and a number, never a path.

import { pruneProject } from '@agent-planner/core/integrations/data-prune-project.ts';
import { PRUNE_MONTHS_MAX } from '@agent-planner/core/storage/data-prune.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { projectScope } from '@agent-planner/core/storage/locations.ts';
import { PROJECT_ID_RE } from '@agent-planner/core/storage/projects.ts';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gap } from '../config.ts';
import type { DashboardContext } from '../context.ts';
import { guardedJsonBody, sendJson } from '../http.ts';

const PRUNE_MIN_GAP_MS = gap(5000);
const TOKEN_TTL_MS = gap(10 * 60 * 1000);

/** One-time tokens a preview hands out (ctx.limits.pruneTokens): a real prune needs the token of a preview of the same project, months and pictures-only, once, within the expiry. */

function issueToken(previewTokens: DashboardContext['limits']['pruneTokens'], project: string, months: number, picturesOnly: boolean): string {
	const now = Date.now();
	for (const [token, entry] of previewTokens) if (entry.expires <= now) previewTokens.delete(token);
	const token = randomUUID();
	previewTokens.set(token, { project, months, picturesOnly, expires: now + TOKEN_TTL_MS });
	return token;
}

/** Consumes the token whether or not it fits, so a wrong guess cannot be retried. */
function takeToken(previewTokens: DashboardContext['limits']['pruneTokens'], token: unknown, project: string, months: number, picturesOnly: boolean): boolean {
	if (typeof token !== 'string') return false;
	const entry = previewTokens.get(token);
	previewTokens.delete(token);
	return !!entry && entry.expires > Date.now() && entry.project === project && entry.months === months && entry.picturesOnly === picturesOnly;
}

export async function handleDataPrune(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const projectId = typeof body.project === 'string' && PROJECT_ID_RE.test(body.project) ? body.project : '';
	const runtime = projectId ? ctx.live.projects.get(projectScope(projectId)) : undefined;
	if (!runtime) return sendJson(res, 404, { error: 'unknown project' });
	const months = body.months;
	if (typeof months !== 'number' || !Number.isInteger(months) || months < 1 || months > PRUNE_MONTHS_MAX) return sendJson(res, 400, { error: `months is a whole number from 1 to ${PRUNE_MONTHS_MAX}` });
	const picturesOnly = body.picturesOnly === true;
	const dryRun = body.dryRun !== false;
	try {
		if (dryRun) {
			const preview = pruneProject({ dataDir: ctx.dataDir, projectId, months, picturesOnly, dryRun: true, by: 'click' });
			return sendJson(res, 200, { dryRun: true, months, picturesOnly, token: issueToken(ctx.limits.pruneTokens, projectId, months, picturesOnly), total: preview.total, lines: preview.lines });
		}
		// A real prune is the user pressing Confirm after a preview: the request must say so, and it cannot repeat at once.
		if (body.confirm !== true) return sendJson(res, 400, { error: 'a prune is confirmed with confirm: true after its preview' });
		if (!takeToken(ctx.limits.pruneTokens, body.token, projectId, months, picturesOnly)) return sendJson(res, 400, { error: 'the preview token is missing, used, expired or for another prune: preview again' });
		const limitKey = `prune:${projectId}`;
		if (Date.now() - (ctx.limits.askAdd.get(limitKey) ?? 0) < PRUNE_MIN_GAP_MS) return sendJson(res, 429, { error: 'pruning too fast: wait a moment' });
		ctx.limits.askAdd.set(limitKey, Date.now());
		const done = pruneProject({ dataDir: ctx.dataDir, projectId, months, picturesOnly, dryRun: false, by: 'click' });
		// The pages read the folders again: the project's runtime and each plan's.
		for (const { scope } of done.scopes) {
			const target = scope === projectId ? runtime : ctx.plans.get(scope);
			target?.refreshPending();
			target?.refreshTraces();
		}
		return sendJson(res, 200, { dryRun: false, months, picturesOnly, total: done.total, lines: done.lines });
	} catch (err) {
		console.error('[dashboard] prune failed:', errorMessage(err));
		return sendJson(res, 500, { error: 'could not prune' });
	}
}
