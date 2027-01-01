// The dashboards this server serves, and each one's life: startDashboard begins its polling, watches and daemon tick, disposeDashboard stops
// every one of them, closes its databases and, when it was removed, its pages. A server started for one data folder (single mode) holds one
// dashboard, started at once; the machine server (plan j-one-port, j-7) holds one per listed data folder.

import { PLAN_REMOVED_CLOSE, PLAN_REMOVED_EVENT } from '@agent-planner/core/domain/plan-removed.ts';
import { archiveAll } from '@agent-planner/core/storage/archive.ts';
import { ledgerRuntimeFor, pruneUserMessages } from '@agent-planner/core/storage/user-messages.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { DOCS_POLL_MS, GIT_POLL_MS } from './config.ts';
import type { DashboardContext } from './context.ts';
import { DAEMON_TICK_MS, daemonTick } from './daemon-tick.ts';
import { refreshGit } from './git.ts';
import { syncGlobal } from './global.ts';
import { tickHandoffs } from './handoff/runner.ts';
import { handoffPollMs } from './handoff/times.ts';
import { pushPlansSummary } from './payload.ts';
import { startPlanPolling, syncPlans } from './plans.ts';
import { syncProjects } from './projects.ts';
import { closeRepoWatches, startRepoWatches } from './repo-watch.ts';
import { reconnectChatHosts, watchChats } from './routes/terminal.ts';

const LEDGER_PRUNE_MS = 24 * 60 * 60 * 1000;

export interface StartOptions {
	/** The home folder whose file changes feed Live activity, with every other repo the projects list; null for none. */
	watchRoot: string | null;
	/** Whether `git status` is polled (DASHBOARD_NO_POLL=1 turns it off for tests). */
	pollGit: boolean;
}

/** Today's start options from the environment: the home repo watched and git polled, unless a test turned them off. */
export const startOptionsFromEnv = (ctx: DashboardContext): StartOptions => {
	const noPoll = process.env.DASHBOARD_NO_POLL === '1';
	return { watchRoot: process.env.DASHBOARD_WATCH_ROOT || (noPoll ? null : ctx.repoRoot), pollGit: !noPoll };
};

const ARCHIVE_RUN_MS = 24 * 3600 * 1000;

/** One lossless, idempotent archive pass over the data folder, never throwing into the server; a pass that moves something logs one line per group. */
function runArchive(ctx: DashboardContext): void {
	try {
		for (const { group, report } of archiveAll(ctx.dataDir, { board: false })) {
			if (report.moves.length) console.log(`[dashboard] archive of ${group}: moved ${report.moves.length} item(s) to the month of their last change (last activity ${report.lastActivity.slice(0, 10)})`);
		}
	} catch (err) {
		console.error('[dashboard] archive pass stopped (the next one finishes it):', errorMessage(err));
	}
}

/** Loads a dashboard's plans, global folder and projects, and starts everything that keeps it current. */
export function startDashboard(ctx: DashboardContext, { watchRoot, pollGit }: StartOptions): void {
	const every = (work: () => void, ms: number) => ctx.handles.timers.push(setInterval(work, ms));
	reconnectChatHosts(ctx);
	ctx.handles.timers.push(watchChats(ctx));
	// The ledger of the user's words keeps 30 days (storage/user-messages.ts): pruned at start and once a day.
	pruneUserMessages(ledgerRuntimeFor(ctx.dataDir));
	every(() => void pruneUserMessages(ledgerRuntimeFor(ctx.dataDir)), LEDGER_PRUNE_MS);
	syncPlans(ctx);
	syncGlobal(ctx);
	syncProjects(ctx);
	// The archive (storage/archive.ts, specs/core/archive.md) at start and once a day: cards only, since plan.json is the agents' file (`archive.ts run` does the board).
	runArchive(ctx);
	every(() => runArchive(ctx), ARCHIVE_RUN_MS);
	// After the projects are read: their repo lists name the other watches, and each later syncProjects keeps them in step.
	if (watchRoot) startRepoWatches(ctx, watchRoot);
	ctx.live.started = true;
	for (const plan of ctx.plans.values()) startPlanPolling(plan);
	if (ctx.live.global) startPlanPolling(ctx.live.global);
	for (const project of ctx.live.projects.values()) startPlanPolling(project);
	// New plans/<id>/ and projects/<id>/ folders, the global/ folder and main-session changes show up without a restart.
	every(() => syncPlans(ctx), DOCS_POLL_MS);
	every(() => syncGlobal(ctx), DOCS_POLL_MS);
	every(() => syncProjects(ctx), DOCS_POLL_MS);
	every(() => void daemonTick(ctx).catch((err: unknown) => console.error('[dashboard] daemon tick failed:', errorMessage(err))), DAEMON_TICK_MS);
	every(() => pushPlansSummary(ctx), DOCS_POLL_MS);
	every(() => void tickHandoffs(ctx), handoffPollMs());
	if (pollGit) {
		void refreshGit(ctx);
		every(() => void refreshGit(ctx), GIT_POLL_MS);
	}
}

/**
 * Stops everything startDashboard started: its intervals, its repo watches and pending git refresh, each runtime's polling, state.json watch and
 * database, and its connections to chat hosts (the hosts keep running, as they do across a restart). `removed`: its pages are told it is gone,
 * the way a removed plan's are, so they show it missing instead of reconnecting.
 */
export function disposeDashboard(ctx: DashboardContext, { removed = false }: { removed?: boolean } = {}): void {
	for (const timer of ctx.handles.timers) clearInterval(timer);
	ctx.handles.timers.length = 0;
	closeRepoWatches(ctx);
	if (ctx.git.refreshTimer) clearTimeout(ctx.git.refreshTimer);
	ctx.git.refreshTimer = null;
	for (const runtime of [...ctx.plans.values(), ...ctx.live.projects.values(), ...(ctx.live.global ? [ctx.live.global] : [])]) runtime.stop();
	ctx.live.started = false;
	ctx.chat.hosts?.closeAll();
	if (!removed) return;
	for (const res of ctx.sseClients) res.end(`event: ${PLAN_REMOVED_EVENT}\ndata: {}\n\n`);
	for (const socket of ctx.wsClients) socket.close(PLAN_REMOVED_CLOSE.code, PLAN_REMOVED_CLOSE.reason);
	ctx.sseClients.clear();
	ctx.wsClients.clear();
}

/** The dashboards one server serves, by name; single mode's one dashboard is named ''. */
export interface DashboardRegistry {
	get(name: string): DashboardContext | undefined;
	list(): DashboardContext[];
	/** Adds a dashboard and starts it. A name already served is refused (the caller removes the old one first). */
	add(ctx: DashboardContext, options: StartOptions): DashboardContext;
	/** Disposes a dashboard and closes its pages (it was dropped from the machine's list). -> whether it was served. */
	remove(name: string): boolean;
	/** Disposes every dashboard, keeping their pages for the reconnect after a restart. */
	disposeAll(): void;
}

export function createRegistry(): DashboardRegistry {
	const contexts = new Map<string, DashboardContext>();
	return {
		get: (name) => contexts.get(name),
		list: () => [...contexts.values()],
		add(ctx, options) {
			if (contexts.has(ctx.name)) throw new Error(`dashboard "${ctx.name}" is already served`);
			contexts.set(ctx.name, ctx);
			startDashboard(ctx, options);
			return ctx;
		},
		remove(name) {
			const ctx = contexts.get(name);
			if (!ctx) return false;
			contexts.delete(name);
			disposeDashboard(ctx, { removed: true });
			return true;
		},
		disposeAll() {
			for (const ctx of contexts.values()) disposeDashboard(ctx);
			contexts.clear();
		},
	};
}
