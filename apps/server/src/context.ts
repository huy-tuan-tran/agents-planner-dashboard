// A dashboard's live state: everything this server holds in memory for one data folder. Two data folders served by one process
// (plan j-one-port) each get their own context, so two plans named `alpha` never share a runtime, a client, a rate limit or a cache entry.
// Code reaches the context it serves through its argument or through a runtime's `ctx`, never through a module-level one.
// The few values that belong to the process as a whole (the built page's stamp) live on `processState`.
// Every module keeps its per-dashboard state here, never in a module-level Map, Set or let (test/core/server-state.test.ts).

import { type ActivityLog, createActivityLog } from './activity.ts';
import { dashboardId } from '@agent-planner/core/integrations/daemon.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { homeRepo } from '@agent-planner/core/storage/project-repos.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import type { ClickRecord } from '@agent-planner/core/storage/approval-click.ts';
import type { ProjectFile } from '@agent-planner/core/types/projects.ts';
import type { WorkerObservation } from '@agent-planner/core/types/sessions.ts';
import { createStorageCache, type StorageCache } from './storage-usage.ts';
import type { ContextSizeEntry } from './context-size.ts';
import type { ChatHostPool } from './addons/installed.ts';
import { noRepoWatches, type RepoWatches } from './repo-watch.ts';
import type { createTransports } from '@agent-planner/core/integrations/transports.ts';
import type { ChatImageBlock } from './addons/installed.ts';
import type { AgentLog } from './routes/chat-agent.ts';
import type { AskJob, AskMainResult } from './addons/installed.ts';
import type { OwnerLive, PeerChat } from './addons/installed.ts';
import type { ChatState } from './routes/terminal.ts';
import type { ActivityInput, LiveState, MainSessionInfo, PeerWindowState, PlanRuntime, SseClient, WsClient } from './types.ts';

/** Where a dashboard's files are: its data folder, the folder of its registry and markers, and its home repo. */
export interface DashboardPaths {
	/** The name a request uses for it; the single dashboard of a server started for one data folder has `''`. */
	name: string;
	dataDir: string;
	stateDir: string;
	repoRoot: string;
}

/**
 * The time of the last request of each kind. The nudge, the Complete and Approve notices and direct notes are keyed by the receiving session's
 * owner (chatHostKey), so a project's main session handling several plans gets one per gap, whatever page asked; the others by the page's id.
 */
export interface RateLimits {
	nudge: Map<string, number>;
	completeNotice: Map<string, number>;
	directNote: Map<string, number>;
	chatSend: Map<string, number>;
	chatPrompt: Map<string, number>;
	chatStart: Map<string, number>;
	chatControl: Map<string, number>;
	chatAttach: Map<string, number>;
	sessionAction: Map<string, number>;
	peerShow: Map<string, number>;
	/** The last Brainstorm add per page. */
	askAdd: Map<string, number>;
	/** The one-time tokens a prune preview hands out (routes/data.ts), by token. */
	pruneTokens: Map<string, { project: string; months: number; picturesOnly: boolean; expires: number }>;
	autopilot: Map<string, number>;
	/** The last Extend click per project (its own bucket: Extend never makes Turn off wait). */
	autopilotExtend: Map<string, number>;
}

export interface DashboardContext extends DashboardPaths {
	/** What its health check answers: `dashboardId(dataDir)`. */
	id: string;
	/** Its switches come from this process's environment (single mode) instead of its daemon-settings.json (apps/server/src/switches.ts). */
	switchesFromEnv: boolean;
	live: LiveState;
	plans: Map<string, PlanRuntime>;
	sseClients: Set<SseClient>;
	wsClients: Set<WsClient>;
	activityLog: ActivityLog<ActivityInput>;
	/** project.json of each known project, as last read (apps/server/src/projects.ts). */
	projectFiles: Map<string, ProjectFile>;
	/** The plans summary and the projects list as last pushed, so an unchanged one is not pushed again (apps/server/src/payload.ts). */
	pushed: { summaryJson: string; projectsJson: string };
	/** The pending debounce of a git refresh after a file change (apps/server/src/git.ts). */
	git: { refreshTimer: ReturnType<typeof setTimeout> | null };
	/** The daemon tick's memory, keyed by plan id (apps/server/src/daemon-tick.ts). */
	tick: { lastMainState: Map<string, MainSessionInfo['state']>; backfilled: Set<string>; autoNudged: Map<string, Set<string>> };
	limits: RateLimits;
	/** `<plan>:<item id>` of each Complete request running now, so a second one for the same item is refused (apps/server/src/routes/pending.ts). */
	completing: Set<string>;
	/**
	 * The user's Complete clicks this server process took, `<owner's real folder>\0<item id>` (clickKey) to the time, a digest of the card's words and commits at the click
	 * and whether a merge already used it: the proof `merge.ts --approved` asks for (POST /api/pending/click-proof).
	 * In memory only, so a session cannot write it or forge it from a file; a restart empties it and every approval then fails closed.
	 */
	userClicks: Map<string, ClickRecord>;
	/** The handoff cards the runner is looking at now, so a slow step is never taken twice (apps/server/src/handoff/runner.ts). */
	handoffs: Set<string>;
	/** Since when every look at a handoff's old session has found it idle, by card: never kept across a restart, which saw nothing. */
	handoffIdle: Map<string, { step: string; since: number; seen: number }>;
	/**
	 * The Main session chat (apps/server/src/routes/terminal.ts): transcript reads keyed by session id (a root plan and its sub plans share one main
	 * session, so one cache), the chat hosts, ended epochs already traced, images staged for the next message by owner key.
	 */
	chat: {
		sources: Map<string, ChatState>;
		hosts: ChatHostPool | null;
		tracedEnds: Set<string>;
		attachments: Map<string, Map<string, { image: ChatImageBlock; expiresAt: number }>>;
		/** The Brainstorm session's answers in flight, by `<plan>|<ask>|<comment>`, and each project's queue of them (addons/chat-engine/routes/ask.ts). */
		askJobs: Map<string, AskJob>;
		askChains: Map<string, Promise<void>>;
		/** Per project: what its main session's last message to the Brainstorm session came to (POST /api/ask/main), for `brainstorm.ts last`. */
		askMainLast: Map<string, AskMainResult>;
		/** Per project: the highest row rev of the Brainstorm session chat when "Save as card" last saved (a save takes the messages after it). */
		askSavedRev: Map<string, number>;
		/** Projects whose Brainstorm session was just compacted: its next message goes with a fresh orientation block (its system prompt still holds the cards of its start). */
		askOrient: Set<string>;
	};
	/**
	 * Orca's state of the peers (apps/server/src/addons/peers/routes.ts): each owner's last poll by owner key `plan:<id>` / `project:<id>`, each peer's window
	 * state from the last poll that reached Orca (shown greyed while Orca cannot be read), worker-show's view of dispatches no peer recorded yet
	 * (asked once each), the owners being polled, and peer transcripts by session id.
	 */
	peers: {
		ownerLive: Map<string, OwnerLive>;
		lastKnown: Map<string, PeerWindowState>;
		shownDispatches: Map<string, WorkerObservation>;
		polling: Set<string>;
		chats: Map<string, PeerChat>;
	};
	/** Subagent transcripts as read for Open transcript (apps/server/src/routes/chat-agent.ts); `created` numbers each new log's epoch. */
	agentLogs: { logs: Map<string, AgentLog>; created: number };
	/** Whether its chat engine can start (its switches, the pinned SDK, its `claude --version`), as last checked, and the check running now. */
	engine: { availability: { available: boolean; reason: string | null; checkedAt: number } | null; checking: Promise<void> | null; quickAt: number; quick: { available: boolean; reason: string | null } | null };
	/** Its terminal transports, made on first use with the transport its switches name (apps/server/src/routes/terminal.ts transportsOf). */
	transports: ReturnType<typeof createTransports> | null;
	/** The storage measurement GET /api/storage serves, and the walk running now (apps/server/src/storage-usage.ts). */
	storage: StorageCache;
	/** The context size of each transcript as last read, by file (apps/server/src/context-size.ts). */
	contextSizes: Map<string, ContextSizeEntry>;
	/** What startDashboard started and disposeDashboard stops (apps/server/src/registry.ts): its intervals and its repo watches (apps/server/src/repo-watch.ts). */
	handles: { timers: ReturnType<typeof setInterval>[]; repoWatches: RepoWatches };
}

const rateLimits = (): RateLimits => ({
	nudge: new Map(),
	completeNotice: new Map(),
	directNote: new Map(),
	chatSend: new Map(),
	chatPrompt: new Map(),
	chatStart: new Map(),
	chatControl: new Map(),
	chatAttach: new Map(),
	sessionAction: new Map(),
	peerShow: new Map(),
	askAdd: new Map(),
	pruneTokens: new Map(),
	autopilot: new Map(),
	autopilotExtend: new Map(),
});

export function createDashboardContext(paths: DashboardPaths, { switchesFromEnv = false }: { switchesFromEnv?: boolean } = {}): DashboardContext {
	return {
		...paths,
		id: dashboardId(paths.dataDir),
		switchesFromEnv,
		live: { git: { status: '', diffStat: '', updatedAt: null, error: null }, started: false, global: null, projects: new Map() },
		plans: new Map(),
		sseClients: new Set(),
		wsClients: new Set(),
		activityLog: createActivityLog<ActivityInput>({ max: 100 }),
		projectFiles: new Map(),
		pushed: { summaryJson: '', projectsJson: '' },
		git: { refreshTimer: null },
		tick: { lastMainState: new Map(), backfilled: new Set(), autoNudged: new Map() },
		limits: rateLimits(),
		completing: new Set(),
		userClicks: new Map(),
		handoffs: new Set(),
		handoffIdle: new Map(),
		chat: { sources: new Map(), hosts: null, tracedEnds: new Set(), attachments: new Map(), askJobs: new Map(), askChains: new Map(), askMainLast: new Map(), askSavedRev: new Map(), askOrient: new Set() },
		peers: { ownerLive: new Map(), lastKnown: new Map(), shownDispatches: new Map(), polling: new Set(), chats: new Map() },
		agentLogs: { logs: new Map(), created: 0 },
		engine: { availability: null, checking: null, quickAt: 0, quick: null },
		transports: null,
		storage: createStorageCache(),
		contextSizes: new Map(),
		handles: { timers: [], repoWatches: noRepoWatches() },
	};
}

/** What belongs to the process, whichever dashboards it serves: the stamp of the built page, so the update banner is one value. */
export const processState = { uiBuild: '' };

/**
 * The one dashboard of a server started for one data folder (single mode): its data folder, its `.runtime/` (or DASHBOARD_HOOK_STATE_DIR) and
 * its home repo come from the environment. The only place in the server that reads a folder from the environment.
 */
export const singleModeContext = (): DashboardContext => createDashboardContext({ name: '', dataDir: dataDir(), stateDir: runtimeDir(), repoRoot: homeRepo() }, { switchesFromEnv: true });
