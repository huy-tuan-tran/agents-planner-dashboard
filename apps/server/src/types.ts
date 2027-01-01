// The server's own shapes: a plan's runtime (what it keeps in memory about one plan), the connected clients, and the payloads the pages
// receive (GET /api/state, GET /api/plans, the WebSocket frames, the SSE events, the chat). The shapes the pages declare the same way are
// in packages/core/src/types/payloads.ts and re-exported here; where apps/web/ui/lib/types.ts has its own version of one, the two are
// compared by hand, so a change here needs the same change there.

import type { DashboardContext } from './context.ts';
import type { ServerResponse } from 'node:http';
import type { WebSocket } from 'ws';
import type { ImprovementState } from '@agent-planner/core/domain/improvement-state.ts';
import type { SlashCommandKind } from '@agent-planner/core/domain/slash-commands.ts';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { AssetRoots, AttachmentListing, Doc } from '@agent-planner/core/types/docs.ts';
import type { Finding, PlanState, PlanStatus, StateLogEntry, StateMeta, StateTask, SubplanSummary } from '@agent-planner/core/types/plans.ts';
import type { VerifyChoiceRecord } from '@agent-planner/core/storage/verify-choice.ts';
import type { PendingStore } from '@agent-planner/core/types/review-items.ts';
import type { DaemonSettings, MainSessionEntry, SessionState, TerminalTarget, TerminalTransport, TransportMode } from '@agent-planner/core/types/sessions.ts';
import type { TraceNode } from '@agent-planner/core/types/trace.ts';
import type { PlanSummary, GlobalDocSummary, ProjectSummary, ProjectMapPlan, ProjectMapOwn, AutopilotView, InboxItem, VerifySummary, GitSnapshot, PayloadPlanDoc, ChatRow, ChatPrompt, ChatHostStatus, ChatEngineInfo, PeerSummary, ChatPush } from '@agent-planner/core/types/payloads.ts';

export type { MainSessionInfo, TaskCounts, PlanSummary, GlobalDocSummary, WaitingCounts, ProjectPlanSummary, ProjectSummary, ProjectTaskCounts, OtherProjectSummary, OtherDashboard, DashboardsResponse, ProjectsResponse, ProjectMapTask, ProjectMapPlan, ProjectMapOwn, AutopilotTakeView, AutopilotView, InboxItem, VerifySummary, GitSnapshot, PayloadPlanDoc, PlanDeletePreview, ChatImage, ChatPatchHunk, ChatTextRow, ChatThinkingRow, ChatToolRow, ChatStatus, ChatStatusRow, ChatRow, ChatPromptDecision, ChatPromptOption, ChatPromptQuestion, ChatApprovalPrompt, ChatQuestionPrompt, ChatPlanPrompt, ChatPrompt, ChatPromptAnswer, ChatPermissionMode, ChatHostState, ChatModelChoice, ChatCommandHint, ChatAccount, ChatHostStatus, ChatEngineInfo, PeerWindowState, PeerSummary, PeerCounts, PeerChatReply, ChatAgentReply, TrailKind, TrailEntry, TaskTrail, ChatPush } from '@agent-planner/core/types/payloads.ts';

// --- a plan's runtime ----------------------------------------------------------------------------------------------------

/** A doc as a plan runtime lists it: the parsed doc with its body moved to `content`, plus what the lists show. */
export interface ListedDoc extends Omit<Doc, 'body'> {
	/** Always undefined (the body travels as `content`), so it drops out of the JSON. */
	body: undefined;
	content: string;
	assetCount: number;
	updatedAt: string;
	size: number;
	/** The runtime whose docs folder holds it: a plan id, `_global`, or `project:<id>`. */
	storedOn: string;
	/** Past the snapshot's body budget: listed with an empty `content`. */
	bodyOmitted?: true;
}

/** The plan markdown a plan points at, as read from the project. */
export interface PlanDocFile extends PayloadPlanDoc {
	mtimeMs: number;
	size: number;
}

/** What plan.json adds to a task row for the task dialog, clipped to what the page shows. */
export interface TaskDetails {
	dependsOn: string[];
	gates: string[];
	paths: string[];
	outcome: string;
	evidence: string;
	spec: string;
	verified: boolean;
	/** "<card> round <n>" on a task a verify task checked, or ''. */
	verifiedBy: string;
	/** 'verify' on a verify task, 'improvement' on a project task `improve.ts propose` made. */
	kind?: 'verify' | 'improvement';
	/** The manifest status state.json folds away: needs-rerun (shown as running) or ready (shown as pending). */
	manifestStatus?: 'needs-rerun' | 'ready';
	/** A verify task's state, for its row's chip. */
	verify?: VerifySummary;
	/** An improvement task: what its ticket's detail page shows about it. */
	improvement?: { cause: string; source: string; ticket: string; rule: string };
	/** An improvement task's state from its ticket (set when the snapshot is composed, never stored): a rejected one is shown as rejected. */
	improvementState?: ImprovementState;
}

/** What createPlanRuntime is given: the plan's identity and the folders and files it reads. */
export interface PlanRuntimeOptions {
	/** The dashboard the runtime belongs to. */
	ctx: DashboardContext;
	id: string;
	title: string;
	status?: PlanStatus;
	stateDir: string;
	docsDir: string;
	globalDocsDir?: string;
	commentsPath: string;
	pendingRoot: string;
	dbPath: string;
	/** The runtime of the global folder: no board of its own, and a change is announced to every plan page. */
	global?: boolean;
	/** The runtime of a project's folder (projects/<id>/): its id. No board of its own; its docs hold the docs of the project's plans. */
	project?: string;
	/** Called instead of broadcasting this runtime when something changed. */
	notify?: () => void;
}

/**
 * One plan in memory (or the global folder, or a project's folder): the latest copy of its files, and the refreshers that keep it current. A
 * project's runtime has the id `project:<id>` (projectScope), which no plan id can match.
 */
export interface PlanRuntime {
	/** The dashboard whose data folder holds it: every push, activity entry and registry read of the runtime goes through it. */
	ctx: DashboardContext;
	id: string;
	title: string;
	status: PlanStatus;
	state: PlanState;
	global: boolean;
	/** A project's runtime: the project's id. '' for a plan and for the global folder (a plan's project is projectOf, read from disk). */
	project: string;
	docs: ListedDoc[];
	assetRoots: AssetRoots;
	traces: TraceNode[];
	startedAt: number;
	attachments: AttachmentListing;
	planDoc: PlanDocFile | null;
	comments: Comment[];
	pending: InboxItem[];
	/** How many review cards are archived (the archive index's count): the archive itself is read a page at a time through GET /api/archive. */
	archived: number;
	timers: ReturnType<typeof setInterval>[];
	removed: boolean;
	/** Stops it for good: its polling, its state.json watch and its database (a removed plan or project, a dashboard disposed). */
	stop(): void;
	pendingStore: PendingStore;
	commentsPath: string;
	traceRoot: string;
	attachRoot: string;
	commentImagesDir: string;
	/** Task id -> what plan.json adds to it. */
	taskDetails: Record<string, TaskDetails>;
	refreshAttachments(): void;
	refreshTraces(): Promise<void>;
	loadState(): Promise<void>;
	watchState(): Promise<void>;
	pollState(): Promise<void>;
	refreshDocs(): Promise<void>;
	refreshPlanDoc(): Promise<void>;
	refreshComments(options?: { force?: boolean }): Promise<void>;
	refreshPending(): void;
}

// --- shared live state and clients ---------------------------------------------------------------------------------------

/**
 * Shared values other modules read and update. `global` is the runtime of the global folder, once that folder exists; `projects` holds a
 * runtime per project, keyed by its runtime id `project:<id>`.
 */
export interface LiveState {
	git: GitSnapshot;
	started: boolean;
	global: PlanRuntime | null;
	projects: Map<string, PlanRuntime>;
}

/** An open SSE stream, for one plan's page, or a project's page (`planId` is then the project's runtime id, `project:<id>`). */
/** An open event stream of one plan's or project's page; `readOnly` for the read-only network view's (chat pushes then carry no card ids). */
export type SseClient = ServerResponse & { planId: string; readOnly: boolean };

/** An open WebSocket, for one plan's or project's page (as SseClient); `isAlive` is cleared by each ping and set again by the pong. */
export type WsClient = WebSocket & { planId: string; isAlive: boolean; readOnly: boolean };

/** A command run with execFileAsync: its output, and the error message when it failed. */
export type ExecResult = { ok: true; stdout: string; stderr: string } | { ok: false; error: string; stdout: string; stderr: string };

// --- the activity feed ---------------------------------------------------------------------------------------------------

/** A file the repo watcher saw change or disappear. */
export interface FileActivity {
	kind: 'changed' | 'removed';
	/** Relative to its repo. */
	path: string;
	/** The repo's name, when the dashboard's projects list repos (apps/server/src/repo-watch.ts). */
	repo?: string;
}

/** Something that happened in a plan: a new review item, a reply, the main session's health, or one of the user's actions. */
export interface NoteActivity {
	kind: 'pending' | 'reply' | 'main' | 'complete' | 'discard' | 'plan' | 'chat';
	plan: string;
	text: string;
}

export type ActivityInput = FileActivity | NoteActivity;

/** A feed entry as stored and sent: numbered, with its time. */
export type ActivityEntry = ActivityInput & { id: number; at: string };

// --- payloads ------------------------------------------------------------------------------------------------------------

/**
 * One plan's waiting review items on its project's page (Pending review and Ready for pickup, picked up included), drawn as full cards tagged
 * with the plan: their comments and attachments come along, and every action on one names the plan, so it reaches the plan's item and session.
 */
export interface ProjectPlanInbox {
	plan: string;
	title: string;
	pending: PayloadItem[];
	comments: PayloadComment[];
	attachments: AttachmentListing;
}

/** The project page's whole snapshot: GET /api/project?id=, the WebSocket `project` frame, the SSE `event: project`. */
export interface ProjectPayload {
	build: string;
	cliHome: string;
	/** `repos`: the project's repos by name (the home marked), never their paths, for the page's project form (plan j-one-port, j-17). */
	project: ProjectSummary & { created: string; repos: { name: string; home: boolean }[] };
	/** The project's autopilot switch, or null while the autopilot add-on is off (the page then draws no switch). */
	autopilot: AutopilotView | null;
	/**
	 * Every doc in the project's folder (project, plan and task docs, storedOn `project:<id>`; past the body budget listed without its body), then
	 * the global docs any plan of the project can see.
	 */
	docs: ListedDoc[];
	/** The project's own review items (from comments on its project docs), and their comments. */
	pending: PayloadItem[];
	/** How many cards are archived on this page (plan, its project and the global folder; the project's own on a project page): the Archived list reads them a page at a time from GET /api/archive. */
	archived: number;
	comments: PayloadComment[];
	/** Each plan with items in Pending review or Ready for pickup (sub plans included, in the project's order), as full cards. */
	planInboxes: ProjectPlanInbox[];
	/** The project's own tasks (state.json in its folder, with the details plan.json holds), for its Tasks tab. */
	tasks: PayloadTask[];
	/** Every plan of the project (sub plans after their root plan) with its tasks, for the Now strip and the Map tab; the times are the Map add-on's. */
	map: ProjectMapPlan[];
	/** The project's own tasks' times for the Map tab: absent while the Map add-on is off. */
	mapOwn?: ProjectMapOwn;
	traces: TraceNode[];
	attachments: AttachmentListing;
	daemon: DaemonSettings;
	activity: ActivityEntry[];
	/** Every plan session peer and task peer of the project's plans. */
	peers: PeerSummary[];
	serverTime: string;
}

/** GET /api/plans. */
export interface PlansResponse {
	plans: PlanSummary[];
	projects: ProjectSummary[];
	globalDocs: GlobalDocSummary[];
}

/** A review item in a snapshot: `shared` marks the global item every plan that can see its doc shows. */
export interface PayloadItem extends InboxItem {
	shared?: true;
}

/** A comment in a snapshot: `shared` marks a comment of a global doc or of its review item. */
export interface PayloadComment extends Comment {
	shared?: true;
}

/** The view of the global folder a plan page gets (visibleGlobal). */
export interface SharedView {
	docs: ListedDoc[];
	pending: PayloadItem[];
	comments: PayloadComment[];
}

/** A task row in a snapshot: state.json's task, what plan.json adds, and its sub plan when it has one. */
export type PayloadTask = StateTask & Partial<TaskDetails> & { subplan?: SubplanSummary };

/** One plan page's whole snapshot: GET /api/state, the first SSE `data:` line, the WebSocket `snapshot` frame. */
export interface StatePayload {
	/** Changes when the page's files change or the server restarts: open pages offer a reload. */
	build: string;
	/** This code's folder (HOME_DIR), for the commands the page shows. */
	cliHome: string;
	plan: { id: string; title: string; status: PlanStatus };
	/** The autopilot switch of the plan's project (the banner on every page of it), or null for a plan in no project. */
	autopilot: AutopilotView | null;
	/** The user's Add or Skip click for a verify task (verify-choice.json), or null. */
	verifyChoice: VerifyChoiceRecord | null;
	/** Is this a root plan whose verify question applies (not a sub plan)? */
	isRootPlan: boolean;
	/** Does plan.json hold a verify task? */
	hasVerifyCard: boolean;
	/** The project the plan's root plan is in (the breadcrumb), or null. */
	project: { id: string; title: string } | null;
	plans: PlanSummary[];
	projects: ProjectSummary[];
	pending: PayloadItem[];
	/** How many cards are archived on this page (plan, its project and the global folder; the project's own on a project page): the Archived list reads them a page at a time from GET /api/archive. */
	archived: number;
	traces: TraceNode[];
	attachments: AttachmentListing;
	daemon: DaemonSettings;
	activity: ActivityEntry[];
	comments: PayloadComment[];
	docs: ListedDoc[];
	planDoc: PayloadPlanDoc | null;
	meta: StateMeta;
	tasks: PayloadTask[];
	findings: Finding[];
	log: StateLogEntry[];
	live: { git: GitSnapshot };
	/** The plan's peer sessions (a root plan's: its plan session peer and every task peer of it and its sub plans; a sub plan's: its task peers). */
	peers: PeerSummary[];
	serverTime: string;
}

/**
 * Every WebSocket frame the server sends (as JSON). The SSE stream carries the same: `data:` a StatePayload (a plan page), `event: project` a
 * ProjectPayload (a project page), `event: plans` a PlanSummary[], `event: projects` a ProjectSummary[], `event: activity` an ActivityEntry[],
 * `event: chat` a ChatPush.
 */
export type ServerMessage = { type: 'snapshot'; payload: StatePayload } | { type: 'project'; payload: ProjectPayload } | { type: 'plans'; plans: PlanSummary[] } | { type: 'projects'; projects: ProjectSummary[] } | { type: 'activity'; entries: ActivityEntry[] } | ChatPush;

// --- the main session's terminal and chat ---------------------------------------------------------------------------------

/** How a message typed into the main session's terminal ended: submitted (seen in the transcript), typed but not confirmed (with a hint), or failed. */
export type DeliveryState = 'submitted' | 'stuck-in-input' | 'waiting-on-prompt' | 'unknown' | 'failed' | 'menu-open' | ChatDeliveryOutcome;

/** sendAndConfirm(): how it ended, what proved it, whether Enter was pressed again, and the screen's last lines when the screen was read. */
export interface SendOutcome {
	state: DeliveryState;
	verifiedBy: 'transcript' | 'terminal' | 'replay' | null;
	enterRepeated: boolean;
	screenTail?: string[];
	/** Why nothing was typed (`state` is then 'failed'): what the screen showed. */
	blocked?: string;
}

/** The live main session of a plan and the terminal that reaches it. */
export interface MainSessionTarget {
	entry: MainSessionEntry;
	transport: TerminalTransport;
	target: TerminalTarget;
	transcriptFile: string | null;
}

/** What the page shows for a send (deliveryBody). */
export interface DeliveryBody {
	via: string | null;
	submitted: boolean;
	state: DeliveryState;
	verifiedBy: SendOutcome['verifiedBy'];
	enterRepeated: boolean;
	screenTail?: string[];
}

/** The reply of a nudge or a Complete notice: sent (with the delivery), or refused with the status and why. */
export type NoticeReply = { status: number; body: { error: string } } | { status: 200; body: { sent: true; items: number; mainSession: string } & DeliveryBody };

/** A transcript line the chat shows. */
export interface TranscriptMessage {
	uuid: string;
	role: 'user' | 'assistant';
	at: string;
	text: string;
}

/**
 * GET /api/chat. `reset`: the page's copy is from another session or server run, so `rows` is every row kept. Otherwise it holds only the rows
 * stamped after the page's `since` (the highest rev it has seen).
 */
export interface ChatReply {
	enabled: boolean;
	transport: TransportMode;
	session: string | null;
	state: SessionState | 'none';
	epoch: string;
	reset: boolean;
	rows: ChatRow[];
	/** The chat engine's open prompt cards (none for a terminal session). */
	prompts: ChatPrompt[];
	/** Which engine runs the plan's main session, and the chat engine's state. */
	engine: ChatEngineInfo;
}

// --- the chat engine's sessions (apps/server/src/addons/chat-engine/chat-host/, routes in apps/server/src/routes/terminal.ts) ------------------

/** One command of GET /api/chat/commands: what a `/` offers a terminal main session. `origin` and `source` say where it comes from; the text is untrusted. */
export interface ChatSlashCommand {
	/** Without the slash; a plugin's or a nested folder's is namespaced with a colon (`plugin:name`). */
	name: string;
	description: string;
	argumentHint: string;
	/** It runs, opens a menu in the terminal, or starts the session under another id. */
	kind: SlashCommandKind;
	/** A chat session refuses it (`TERMINAL_ONLY_COMMANDS`). */
	terminalOnly: boolean;
	origin: 'built-in' | 'skill' | 'command';
	source: 'built-in' | 'repo' | 'user' | 'plugin';
	plugin?: string;
}

export interface ChatSlashCommandsPayload {
	commands: ChatSlashCommand[];
	/** A folder or the list was cut at its cap. */
	truncated: boolean;
}

/** How a message reached a chat session: `claude` replayed it (delivered), or it waits in the session's queue (queued). */
export type ChatDeliveryOutcome = 'delivered' | 'queued';

/** POST /api/chat/start's reply. */
export interface ChatStartReply {
	started: true;
	session: string;
	status: ChatHostStatus;
}

/** POST /api/chat/control's reply; a stop also says how to continue in a terminal. */
export interface ChatControlReply {
	done: true;
	action: string;
	resumeCommand?: string;
}

/** POST /api/chat/attach's reply: the image waits for the next message until `expiresAt`. */
export interface ChatAttachReply {
	id: string;
	expiresAt: string;
}
