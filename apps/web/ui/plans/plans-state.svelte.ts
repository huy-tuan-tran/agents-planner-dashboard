// What the plans page keeps: the plans, projects and global docs of the last /api/plans reply, whether the server answered the last poll, and the
// other dashboards on the machine of the last /api/dashboards reply (polling it is what keeps the server's background scan of them running).

import type { DashboardsResponse, GlobalDocSummary, OtherDashboard, PlanSummary, PlansResponse, ProjectSummary } from '../lib/types.ts';
import { url } from '../lib/base.ts';
import { everyWhileShown } from '../lib/shown-interval.ts';

const POLL_MS = 3000;

class PlanListState {
	plans = $state.raw<PlanSummary[]>([]);
	projects = $state.raw<ProjectSummary[]>([]);
	globalDocs = $state.raw<GlobalDocSummary[]>([]);
	/** null until the first poll answers or fails. */
	reachable = $state<boolean | null>(null);
	/** This dashboard's name on the machine's list, '' until the first /api/dashboards reply. */
	selfName = $state('');
	/** The machine server's home (/): every dashboard, no dashboard's own lists. */
	machineHome = $state(false);
	others = $state.raw<OtherDashboard[]>([]);
}

export const planList = new PlanListState();

let lastReply = '';

async function loadPlans(): Promise<void> {
	try {
		const res = await fetch(url('/api/plans'));
		if (!res.ok) throw new Error(String(res.status));
		const data: PlansResponse = await res.json();
		const globalDocs = data.globalDocs ?? [];
		const projects = data.projects ?? [];
		// Most polls bring the same list: only a changed one replaces it, so the cards are not drawn again every 3 s.
		const reply = JSON.stringify([data.plans, projects, globalDocs]);
		if (reply !== lastReply) {
			lastReply = reply;
			planList.plans = data.plans;
			planList.projects = projects;
			planList.globalDocs = globalDocs;
		}
		planList.reachable = true;
	} catch {
		// An unreachable server keeps the last list on screen; the live indicator says it is stale.
		planList.reachable = false;
	}
}

let lastDashboards = '';

async function loadDashboards(): Promise<void> {
	try {
		const res = await fetch(url('/api/dashboards'));
		if (!res.ok) return;
		const data: DashboardsResponse = await res.json();
		const reply = JSON.stringify(data);
		if (reply === lastDashboards) return;
		lastDashboards = reply;
		planList.selfName = data.self?.name ?? '';
		planList.machineHome = data.self === null;
		planList.others = data.others;
	} catch {
		// the plans poll's live indicator already says the server is unreachable; the last sections stay on screen
	}
}

/** Polls /api/plans and /api/dashboards now and every 3 s; returns the function that stops it. /api/plans is not asked while the tab is hidden. */
export function startPlansPolling(): () => void {
	void loadPlans();
	void loadDashboards();
	const stopPlans = everyWhileShown(() => void loadPlans(), POLL_MS);
	const timer = setInterval(() => void loadDashboards(), POLL_MS);
	return () => {
		stopPlans();
		clearInterval(timer);
	};
}
