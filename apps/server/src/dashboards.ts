// Every other dashboard on the machine server, for the plans page and the all-dashboards home (GET /api/dashboards). The machine's list
// (packages/core/src/storage/dashboard-list.ts) is written only by the CLI; this server reads it, and each listed dashboard's folder through the
// capped read-only summarizer (domain/dashboard-summary.ts), on the request, with no probe and no worker: every dashboard is served by this one
// process, so its links are same-origin (/d/<name>/...). A server of one data folder lists no other. The reply holds no path, session id,
// terminal handle or item title.
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { summarizeDashboard } from '@agent-planner/core/domain/dashboard-summary.ts';
import type { DashboardEntry, RepoPlanSummary, RepoProjectSummary, RepoSummary } from '@agent-planner/core/types/dashboards.ts';
import type { SessionState } from '@agent-planner/core/types/sessions.ts';
import type { DashboardsResponse, MainSessionInfo, OtherDashboard, OtherProjectSummary, ProjectPlanSummary } from './types.ts';

/** How long one dashboard's summary is reused: the plans page polls every few seconds. */
const SUMMARY_TTL_MS = 2000;
/** Summaries as last read, keyed by the absolute path of the data folder. */
const summaries = new Map<string, { at: number; summary: RepoSummary }>();

export const emptyLoosePlans = (): OtherDashboard['loosePlans'] => ({ count: 0, toReview: 0, waitingUser: 0 });

const sessionInfo = (state: SessionState | 'none'): MainSessionInfo => ({ state, sessionShort: '', lastActivityAt: null, owned: false });

/** One root plan of another repo's project, in the project card's shape. */
function planRow(plan: RepoPlanSummary, members: readonly RepoPlanSummary[]): ProjectPlanSummary {
	const subplans = members.filter((sub) => sub.parent === plan.id);
	const all = [plan, ...subplans];
	return {
		id: plan.id,
		title: plan.title,
		status: plan.status,
		tasks: { total: plan.tasks.total, done: plan.tasks.done, draft: plan.tasks.draft },
		waiting: { toReview: all.reduce((sum, one) => sum + one.items.toReview, 0), pickup: all.reduce((sum, one) => sum + one.items.pickup, 0), openComments: 0 },
		session: sessionInfo(plan.session),
		subplans: subplans.map((sub) => sub.id),
	};
}

const oldest = (times: readonly (string | null)[]): string | null => times.filter((time): time is string => time !== null).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;

/** Another dashboard's project as a card: the project summary shape, its same-origin link (/d/<name>/project/<id>) and the joined numbers. */
export function otherProject(project: RepoProjectSummary, name: string): OtherProjectSummary {
	const roots = project.plans.filter((plan) => !plan.parent);
	const rows = roots.map((plan) => planRow(plan, project.plans));
	const toReview = project.items.toReview + project.plans.reduce((sum, plan) => sum + plan.items.toReview, 0);
	const pickup = project.items.pickup + project.plans.reduce((sum, plan) => sum + plan.items.pickup, 0);
	const planSessionsAlive = roots.filter((plan) => plan.session === 'alive').length;
	return {
		id: project.id,
		title: project.title,
		status: project.status,
		plans: rows,
		waiting: { toReview, pickup, openComments: 0 },
		main: sessionInfo(project.main),
		planSessionsAlive,
		href: `/d/${name}/project/${encodeURIComponent(project.id)}`,
		stats: {
			toReview,
			oldestToReviewAt: oldest([project.items.oldestToReviewAt, ...project.plans.map((plan) => plan.items.oldestToReviewAt)]),
			lastActivityAt: project.lastTraceAt,
			planSessionsAlive,
			planSessionsTotal: roots.filter((plan) => plan.session !== 'none').length,
			taskPeersRunning: project.taskPeersRunning,
			tasksDone: project.plans.reduce((sum, plan) => sum + plan.tasks.done, 0),
			tasksTotal: project.plans.reduce((sum, plan) => sum + plan.tasks.total, 0),
			waitingUser: project.plans.reduce((sum, plan) => sum + plan.tasks.waitingUser, 0),
			blocked: project.plans.reduce((sum, plan) => sum + plan.tasks.blocked, 0),
		},
	};
}

/** One listed dashboard as the page shows it. */
function otherDashboard(entry: DashboardEntry, loaded: boolean, now: number): OtherDashboard {
	const kept = summaries.get(entry.dataDir);
	const summary = kept && now - kept.at < SUMMARY_TTL_MS ? kept.summary : summarizeDashboard(entry);
	summaries.set(entry.dataDir, { at: kept && kept.summary === summary ? kept.at : now, summary });
	return {
		name: entry.name,
		loaded,
		state: 'ok',
		projects: summary.projects.map((project) => otherProject(project, entry.name)),
		loosePlans: {
			count: summary.loosePlans.length,
			toReview: summary.loosePlans.reduce((sum, plan) => sum + plan.items.toReview, 0),
			waitingUser: summary.loosePlans.reduce((sum, plan) => sum + plan.tasks.waitingUser, 0),
		},
		checkedAt: new Date(now).toISOString(),
	};
}

/**
 * GET /api/dashboards on the machine server: `self` is the dashboard the request names (null on the all-dashboards home), `others` every other
 * listed dashboard (`loaded`: in memory now), then the entries the list skips. A server of one data folder answers only itself.
 */
export function dashboardsReply(self: string | null, loadedNames: ReadonlySet<string> | null, now: number = Date.now()): DashboardsResponse {
	if (loadedNames === null) return { self: self === null ? null : { name: self }, others: [] };
	const list = readDashboards();
	const others = list.entries.filter((entry) => entry.name !== self).map((entry) => otherDashboard(entry, loadedNames.has(entry.name), now));
	const skipped = list.skipped.filter((item) => item.name && item.name !== self).map((item): OtherDashboard => ({ name: item.name, loaded: false, state: 'skipped', projects: [], loosePlans: emptyLoosePlans(), checkedAt: new Date(now).toISOString() }));
	return { self: self === null ? null : { name: self }, others: [...others, ...skipped] };
}
