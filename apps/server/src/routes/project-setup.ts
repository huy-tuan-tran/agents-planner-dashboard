// The project form's create and attach (plan j-one-port, j-17, the user's option B). GET /api/projects/found lists the git repos the form may
// name: those next to the repos already known (core integrations/found-repos.ts), by name, with where it looked shown under `~`. POST
// /api/projects/setup {action: create|attach, ...} names repos by those names, never by a path, and runs init.ts --project's own checks and steps
// (core integrations/project-setup.ts): without `apply` it answers the preview (the refusals, or one line per step as a dry run says it) and a
// token; with `apply` it plans again and writes only when the preview is the same. Every line reaches the page with its folders named, not shown.

import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { type FoundRepo, foundRepos, repoRoots, shownRoot, withoutPaths } from '@agent-planner/core/integrations/found-repos.ts';
import { type SetupPlan, planProjectSetup, realOr, repoNameFrom, runSetupSteps } from '@agent-planner/core/integrations/project-setup.ts';
import { DEFAULT_PORT } from '@agent-planner/core/integrations/daemon.ts';
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { listProjectIds, MAX_PROJECT_REPOS, PROJECT_ID_RE, REPO_NAME_RE, readProject } from '@agent-planner/core/storage/projects.ts';
import type { DashboardContext } from '../context.ts';
import { guardedJsonBody, sendJson } from '../http.ts';
import { pushPlansSummary } from '../payload.ts';
import { syncPlans } from '../plans.ts';
import { syncProjects } from '../projects.ts';
import { pushActivity } from '../state.ts';

const TITLE_MAX = 80;

/** The repos known to this dashboard: every listed dashboard's repo, this one's, and every repo of this dashboard's projects. */
function knownRepos(ctx: DashboardContext): string[] {
	const listed = readDashboards().entries.map((entry) => entry.projectRoot);
	const ofProjects = listProjectIds(ctx.dataDir).flatMap((id) => (readProject(ctx.dataDir, id)?.repos ?? []).map((repo) => repo.path));
	return [ctx.repoRoot, ...listed, ...ofProjects];
}

const foundFor = (ctx: DashboardContext): { roots: string[]; repos: FoundRepo[] } => {
	const roots = repoRoots(knownRepos(ctx));
	return { roots, repos: foundRepos(roots) };
};

// GET /api/projects/found: the names the form offers and where it looked.
export function projectsFound(ctx: DashboardContext): { looked: string[]; repos: { name: string }[]; cap: number } {
	const { roots, repos } = foundFor(ctx);
	return { looked: roots.map(shownRoot), repos: repos.map((repo) => ({ name: repo.name })), cap: MAX_PROJECT_REPOS };
}

type SetupRequest = { action: 'create'; project: string; title: string; home: string; repos: string[] } | { action: 'attach'; project: string; repo: string };

function requestOf(body: Record<string, unknown>): SetupRequest | { error: string } {
	const project = typeof body.project === 'string' ? body.project : '';
	if (!PROJECT_ID_RE.test(project)) return { error: `the project id must match ${PROJECT_ID_RE.source}` };
	const name = (value: unknown) => (typeof value === 'string' && REPO_NAME_RE.test(value) ? value : null);
	if (body.action === 'create') {
		const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
		if (title.length > TITLE_MAX) return { error: `the title is at most ${TITLE_MAX} characters` };
		const home = name(body.home);
		if (!home) return { error: 'pick the home repo from the found repos' };
		const repos = Array.isArray(body.repos) ? body.repos.map(name) : [];
		if (repos.some((repo) => repo === null) || repos.length >= MAX_PROJECT_REPOS) return { error: 'name each repo by its name in the found repos' };
		return { action: 'create', project, title: title || project, home, repos: repos as string[] };
	}
	if (body.action === 'attach') {
		const repo = name(body.repo);
		if (!repo) return { error: 'pick the repo to attach from the found repos' };
		return { action: 'attach', project, repo };
	}
	return { error: 'action must be create or attach' };
}

/** The setup a request stands for, planned with init's own checks; the repos a line may name, for withoutPaths. */
function planFor(ctx: DashboardContext, request: SetupRequest, found: readonly FoundRepo[]): { plan: SetupPlan; names: { dir: string; label: string }[] } | { error: string } {
	const byName = new Map(found.map((repo) => [repo.name, repo.dir]));
	const missing = (want: string) => ({ error: `no repo named "${want}" was found next to the known ones: set it up once with init.ts --project ... --repo ${want}=<dir>` });
	const caller = { session: 'user', actor: 'user' as const };
	if (request.action === 'create') {
		const homeDir = byName.get(request.home);
		if (!homeDir) return missing(request.home);
		const members: string[] = [];
		for (const repo of request.repos) {
			const dir = byName.get(repo);
			if (!dir) return missing(repo);
			members.push(`${repo}=${dir}`);
		}
		const names = [{ dir: path.join(homeDir, '.agents', 'dashboard'), label: `${request.home}'s data folder` }, ...[request.home, ...request.repos].map((repo) => ({ dir: byName.get(repo) as string, label: repo }))];
		return { plan: planProjectSetup({ project: request.project, home: `${request.home}=${homeDir}`, repos: members, context: [], title: request.title, ...caller }), names };
	}
	const project = readProject(ctx.dataDir, request.project);
	if (!project) return { error: `project "${request.project}" is not a project of this dashboard` };
	const dir = byName.get(request.repo);
	if (!dir) return missing(request.repo);
	const listed = project.repos ?? [];
	const home = listed.find((repo) => repo.home) ?? { name: repoNameFrom(ctx.repoRoot), path: ctx.repoRoot };
	if (realOr(path.join(home.path, '.agents', 'dashboard')) !== realOr(ctx.dataDir)) return { error: `project "${request.project}" keeps its data folder in another repo: attach from that dashboard` };
	const members = listed.filter((repo) => !repo.home).map((repo) => `${repo.name}=${repo.path}`);
	const names = [{ dir: ctx.dataDir, label: 'the data folder' }, { dir: home.path, label: home.name }, ...listed.map((repo) => ({ dir: repo.path, label: repo.name })), { dir, label: request.repo }];
	// The list entry keeps a port of its own when it has one (a server of one data folder): attaching a repo never moves it.
	const entry = readDashboards().entries.find((candidate) => realOr(candidate.dataDir) === realOr(ctx.dataDir));
	const port = entry && entry.port !== DEFAULT_PORT ? String(entry.port) : undefined;
	return { plan: planProjectSetup({ project: request.project, home: `${home.name}=${home.path}`, repos: [...members, `${request.repo}=${dir}`], context: [], port, ...caller }), names };
}

/** Every folder a line may name, with what the page shows instead: each found repo and its data folder, each listed dashboard's data folder. */
function folderNames(ctx: DashboardContext): { dir: string; label: string }[] {
	const names = foundFor(ctx).repos.flatMap((repo) => [{ dir: repo.dir, label: repo.name }, { dir: path.join(repo.dir, '.agents', 'dashboard'), label: `${repo.name}'s data folder` }]);
	for (const entry of readDashboards().entries) names.push({ dir: entry.dataDir, label: `${entry.name}'s data folder` }, { dir: entry.projectRoot, label: entry.name });
	return names;
}

const previewToken = (request: SetupRequest, lines: readonly string[]): string => createHash('sha256').update(JSON.stringify({ request, lines })).digest('hex').slice(0, 24);

export async function handleProjectSetup(ctx: DashboardContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
	const body = await guardedJsonBody(req, res);
	if (!body) return;
	const request = requestOf(body);
	if ('error' in request) return sendJson(res, 400, { error: request.error });
	const planned = planFor(ctx, request, foundFor(ctx).repos);
	if ('error' in planned) return sendJson(res, 409, { error: planned.error, refusals: [planned.error] });
	const clean = (text: string) => withoutPaths(text, [...planned.names, ...folderNames(ctx)]);
	if (planned.plan.refusals.length) {
		const refusals = planned.plan.refusals.map(clean);
		return sendJson(res, 409, { error: refusals[0], refusals });
	}
	const preview = runSetupSteps(planned.plan.steps, true).lines.map((line) => clean(line.text));
	const token = previewToken(request, preview);
	if (body.apply !== true) return sendJson(res, 200, { lines: preview, token });
	if (body.token !== token) return sendJson(res, 409, { error: 'the repos changed since the preview: look at the new preview and confirm again', lines: preview, token });
	const { status, lines } = runSetupSteps(planned.plan.steps, false);
	syncProjects(ctx);
	syncPlans(ctx);
	pushActivity(ctx, { kind: 'plan', plan: request.project, text: request.action === 'create' ? `You set up project ${request.project}` : `You attached ${request.repo} to project ${request.project}` });
	pushPlansSummary(ctx, true);
	const texts = lines.map((line) => clean(line.text));
	return status === 0 ? sendJson(res, 200, { lines: texts }) : sendJson(res, 500, { error: texts.at(-1) ?? 'failed', lines: texts });
}
