// The set of projects: discovering projects/<id>/ folders, starting and stopping their runtimes, looking one up for a request. A project's runtime
// (ctx.live.projects, keyed by its runtime id `project:<id>`) reads its folder like the global one: docs (those of every plan in the project), comments,
// review items and traces, no board. A change in it reaches its own page, the pages of its plans and the plans page (broadcastProject).
// A request names a project only through apps/server/src/page-ref.ts: an id that matches the pattern and names a project this server knows.

import path from 'node:path';
import { PLAN_REMOVED_CLOSE, PLAN_REMOVED_EVENT } from '@agent-planner/core/domain/plan-removed.ts';
import { projectDir, projectScope } from '@agent-planner/core/storage/locations.ts';
import { globalPaths } from '@agent-planner/core/storage/plans.ts';
import { listProjectIds, readProject } from '@agent-planner/core/storage/projects.ts';
import type { ProjectFile } from '@agent-planner/core/types/projects.ts';
import { broadcastProject, pushPlansSummary } from './payload.ts';
import { createPlanRuntime } from './plan-runtime.ts';
import { startPlanPolling } from './plans.ts';
import { syncRepoWatches } from './repo-watch.ts';
import type { DashboardContext } from './context.ts';
import type { PlanRuntime } from './types.ts';

/** The project.json last read for a project, or undefined for one this server does not know. */
export const projectFileOf = (ctx: DashboardContext, id: string): ProjectFile | undefined => ctx.projectFiles.get(id);

export function syncProjects(ctx: DashboardContext): void {
	const ids = listProjectIds(ctx.dataDir);
	let changed = false;
	for (const runtime of ctx.live.projects.values()) {
		if (!ids.includes(runtime.project)) {
			removeProject(runtime);
			changed = true;
		}
	}
	for (const id of ids) {
		const file = readProject(ctx.dataDir, id);
		if (!file) continue;
		const before = ctx.projectFiles.get(id);
		if (before?.title !== file.title || before.status !== file.status) changed = true;
		ctx.projectFiles.set(id, file);
		const known = ctx.live.projects.get(projectScope(id));
		if (known) {
			known.title = file.title;
			continue;
		}
		const root = projectDir(ctx.dataDir, id);
		const runtime: PlanRuntime = createPlanRuntime({
			ctx,
			id: projectScope(id),
			title: file.title,
			stateDir: root,
			docsDir: path.join(root, 'docs'),
			globalDocsDir: globalPaths(ctx.dataDir).docsDir,
			commentsPath: path.join(root, 'comments.jsonl'),
			pendingRoot: root,
			dbPath: path.join(root, 'ctx.db'),
			project: id,
			notify: () => broadcastProject(runtime),
		});
		ctx.live.projects.set(runtime.id, runtime);
		changed = true;
		if (ctx.live.started) startPlanPolling(runtime);
	}
	if (changed) pushPlansSummary(ctx, true);
	// A repo added to or dropped from a project.json starts or stops its Live activity watch, without a restart.
	syncRepoWatches(ctx);
}

// A projects/<id>/ folder that went away (deleted, which moves it to projects/_deleted/): stop its polling, close its database, and drop its
// viewers (their pages show the project as missing).
function removeProject(runtime: PlanRuntime): void {
	const { ctx } = runtime;
	runtime.stop();
	ctx.live.projects.delete(runtime.id);
	ctx.projectFiles.delete(runtime.project);
	for (const res of ctx.sseClients) if (res.planId === runtime.id) res.end(`event: ${PLAN_REMOVED_EVENT}\ndata: {}\n\n`);
	for (const socket of ctx.wsClients) if (socket.planId === runtime.id) socket.close(PLAN_REMOVED_CLOSE.code, PLAN_REMOVED_CLOSE.reason);
}
