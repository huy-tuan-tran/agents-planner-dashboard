// GET /api/task-trail?plan=<id>|project=<id>&task=<task id>: one task's autopilot trail (apps/server/src/task-trail.ts), read only. The request
// names a page and a task id, never a path: the page is looked up among this server's runtimes, the task id must match the plan id pattern and be
// a task on that page's board before it reaches git, and every folder read comes from the dashboard's context. It sends nothing to any session.

import { readAutopilotSwitch } from '@agent-planner/core/storage/autopilot-switch.ts';
import { PLAN_ID_RE, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { allPeers, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { DashboardContext } from '../context.ts';
import { historyFileOf } from '../history-file.ts';
import { pageFromQuery, unknownPage } from '../page-ref.ts';
import { projectRuntimeOf } from '../shared-view.ts';
import { readTaskTrail, type TaskTrail } from '../task-trail.ts';
import path from 'node:path';

export async function taskTrailReply(ctx: DashboardContext, query: URLSearchParams): Promise<{ status: number; body: TaskTrail | { error: string } }> {
	const page = pageFromQuery(ctx, query);
	if (!page) return { status: 404, body: { error: unknownPage({ plan: query.get('plan'), project: query.get('project') }) } };
	const task = query.get('task') ?? '';
	const row = PLAN_ID_RE.test(task) ? page.state.tasks.find((entry) => entry.id === task) : undefined;
	if (!row) return { status: 404, body: { error: 'unknown task' } };
	const projectId = page.project || projectRuntimeOf(page)?.project || '';
	const historyFile = page.project ? path.join(page.traceRoot, 'history.jsonl') : historyFileOf(page.traceRoot, readPlanMeta(page.traceRoot).historyFile, ctx.repoRoot);
	const trail = await readTaskTrail({
		planId: page.id,
		projectId,
		task,
		...(row.agent ? { agent: row.agent } : {}),
		...(row.agent_kind ? { agentKind: row.agent_kind } : {}),
		// The live cards and the archived cards about this task (chosen by the index's `task`: the other archived cards stay unread).
		items: page.pendingStore.scanWithArchive((entry) => entry.task === task || entry.task === `${page.id}:${task}`),
		takes: projectId ? (readAutopilotSwitch(ctx.stateDir, projectId)?.takes ?? []) : [],
		peers: allPeers(readRegistry(ctx.stateDir)),
		traceRoot: page.traceRoot,
		historyFile,
		repoDir: ctx.repoRoot,
	});
	return { status: 200, body: trail };
}
