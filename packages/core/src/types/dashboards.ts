// The machine's list of dashboards (storage/dashboard-list.ts) and what one repo's data folder says about itself, read from disk
// (domain/dashboard-summary.ts). The server's GET /api/dashboards reply is built from these (apps/server/src/types.ts).

import type { PlanStatus } from './plans.ts';
import type { ProjectStatus } from './projects.ts';
import type { SessionState } from './sessions.ts';

/** One repo on the list: an index entry only; counts and state are read fresh from its data folder. */
export interface DashboardEntry {
	name: string;
	/** Absolute, normalized and equal to its own real path. */
	dataDir: string;
	/** The data folder's grandparent for the two layouts; the folder `dashboards.ts add <dir> --data` named otherwise. */
	projectRoot: string;
	port: number;
	addedAt: string;
	/** Added with `dashboards.ts add --data <dir>`: a data folder outside the two layouts. */
	custom?: true;
}

/** An entry the list holds but nothing reads, and why. */
export interface SkippedDashboard {
	/** Its place in the file's list, from 0. */
	index: number;
	/** Its name when it had a readable one. */
	name: string;
	reason: string;
}

/** The list as read: the entries that passed every check, the ones skipped, and why the whole file was unreadable (empty when it read). */
export interface DashboardList {
	file: string;
	entries: DashboardEntry[];
	skipped: SkippedDashboard[];
	problem: string;
}

/** A repo's server as seen from outside: its own server answers, another one holds the port, or nothing does. */
export type DashboardServerState = 'running' | 'port-taken' | 'stopped';

/** The caps a summary keeps to. Past one, the summary is marked `truncated`. */
export interface SummaryLimits {
	maxPlans: number;
	maxItemsPerFolder: number;
	maxJsonBytes: number;
	/** How many item files are opened to find the oldest one's `created`. */
	maxItemsDated: number;
	/** How much of the end of a trace.jsonl is read for its newest event. */
	traceTailBytes: number;
}

/** What waits in one folder that holds pending/ and pickup/. */
export interface ItemCounts {
	/** Items in pending/: the user's to review. */
	toReview: number;
	/** Items in pickup/: the agent's to pick up. */
	pickup: number;
	/** The oldest dated pending/ item's `created`, or null. */
	oldestToReviewAt: string | null;
}

/** One plan of another repo, read from its folder. */
export interface RepoPlanSummary {
	id: string;
	/** Cleaned to one line. */
	title: string;
	status: PlanStatus;
	/** The root plan it hangs off, '' for a root plan. */
	parent: string;
	/** The project its root plan names, '' for none. */
	project: string;
	tasks: { total: number; done: number; draft: number; waitingUser: number; blocked: number };
	items: ItemCounts;
	/** The newest event of its trace.jsonl, or null. */
	lastTraceAt: string | null;
	/** Its own plan session (a root plan only). */
	session: SessionState | 'none';
}

/** One project of another repo, with its plans' numbers joined. */
export interface RepoProjectSummary {
	id: string;
	title: string;
	status: ProjectStatus;
	/** Its plans, sub plans included (they follow their root plan), sorted. */
	plans: RepoPlanSummary[];
	/** The project's own items. */
	items: ItemCounts;
	lastTraceAt: string | null;
	main: SessionState | 'none';
	/** Task peers in the launching or opened state, across the project's main session and its plans' sessions. */
	taskPeersRunning: number;
}

/** Everything one repo's data folder says about itself, read only. */
export interface RepoSummary {
	projects: RepoProjectSummary[];
	/** Plans in no project (sub plans of such plans included). */
	loosePlans: RepoPlanSummary[];
	/** Review items in global/. */
	globalItems: ItemCounts;
	/** A cap was reached: some plans, items or files were left out. */
	truncated: boolean;
}

/** What the plans page shows on another repo's project card, beside the project summary. */
export interface DashboardProjectStats {
	/** Review items waiting on the user (the project's own and its plans'). */
	toReview: number;
	oldestToReviewAt: string | null;
	/** The newest trace event across the project and its plans. */
	lastActivityAt: string | null;
	planSessionsAlive: number;
	planSessionsTotal: number;
	taskPeersRunning: number;
	tasksDone: number;
	tasksTotal: number;
	/** Tasks in the waiting-user state. */
	waitingUser: number;
	blocked: number;
}

/** Another repo's plans in no project: a count and what of them needs the user. */
export interface LoosePlanCounts {
	count: number;
	toReview: number;
	waitingUser: number;
}
