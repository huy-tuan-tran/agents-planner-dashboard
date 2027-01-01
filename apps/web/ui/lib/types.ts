// The JSON the pages receive from the dashboard server: the plan snapshot (GET /api/state, the WebSocket `snapshot` frame and the SSE
// default event, built by apps/server/src/payload.ts composePayload), the plan list (GET /api/plans, the `plans` frames), the activity
// frames, and the replies of the routes the pages call. Types only: every module imports this file with `import type`, so the
// server's per-file transpile drops the import and the browser never requests it.
//
// The server is the page's own origin and builds every one of these, so a parsed body is trusted to have this shape. Text inside it
// (titles, comments, transcripts) is still untrusted and only ever rendered with textContent.
//
// The stored shapes (items, comments, docs, traces, state.json) are packages/core's own types, and the shapes the server declares the
// same way are in core's types/payloads.ts, re-exported here. This file declares what the server builds around them that the page reads
// differently, and the page's own fields. Those imports are type-only as well, so the browser loads nothing from core.

import type { ImprovementState } from '@agent-planner/core/domain/improvement-state.ts';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { AttachmentListing, Doc as ParsedDoc } from '@agent-planner/core/types/docs.ts';
import type { Finding, PlanStatus, StateLogEntry, StateMeta, StateTask, SubplanSummary } from '@agent-planner/core/types/plans.ts';

import type { DaemonSettings, SessionState } from '@agent-planner/core/types/sessions.ts';
import type { TraceNode } from '@agent-planner/core/types/trace.ts';
import type { PlanSummary, GlobalDocSummary, MainSessionInfo, WaitingCounts, ProjectPlanSummary, ProjectSummary, OtherProjectSummary, OtherDashboard, DashboardsResponse, ProjectMapTask, ProjectMapPlan, ProjectMapOwn, AutopilotTakeView, AutopilotView, VerifySummary, GitSnapshot, ChatImage, ChatPatchHunk, ChatThinkingRow, ChatToolRow, ChatStatus, ChatStatusRow, ChatPromptDecision, ChatPromptOption, ChatPromptQuestion, ChatApprovalPrompt, ChatQuestionPrompt, ChatPlanPrompt, ChatPrompt, ChatPromptAnswer, ChatPermissionMode, ChatHostState, ChatModelChoice, ChatAccount, ChatHostStatus, ChatEngineInfo, PeerWindowState, PeerSummary, PeerCounts, ChatAgentReply as SharedChatAgentReply, ChatCommandHint as SharedChatCommandHint, ChatPush as SharedChatPush, ChatTextRow as SharedChatTextRow, InboxItem as SharedInboxItem, PeerChatReply as SharedPeerChatReply, PayloadPlanDoc as PlanDoc } from '@agent-planner/core/types/payloads.ts';

export type { DashboardProjectStats } from '@agent-planner/core/types/dashboards.ts';

// --- the shared shapes, and the page's extensions of them ----------------------------------------------------------------

export type { PlanSummary, GlobalDocSummary, MainSessionInfo, WaitingCounts, ProjectPlanSummary, ProjectSummary, OtherProjectSummary, OtherDashboard, DashboardsResponse, ProjectMapTask, ProjectMapPlan, ProjectMapOwn, AutopilotTakeView, AutopilotView, VerifySummary, GitSnapshot, ChatImage, ChatPatchHunk, ChatThinkingRow, ChatToolRow, ChatStatus, ChatStatusRow, ChatPromptDecision, ChatPromptOption, ChatPromptQuestion, ChatApprovalPrompt, ChatQuestionPrompt, ChatPlanPrompt, ChatPrompt, ChatPromptAnswer, ChatPermissionMode, ChatHostState, ChatModelChoice, ChatAccount, ChatHostStatus, ChatEngineInfo, PeerWindowState, PeerSummary, PeerCounts };
export type { PayloadPlanDoc as PlanDoc, PlanDeletePreview as FootprintReply } from '@agent-planner/core/types/payloads.ts';

/** A review item as the inbox lists it (pending review, pickup or archived). */
export interface InboxItem extends SharedInboxItem {
	/** The one review item of a global doc's comments, shared by every plan that can see the doc. */
	shared?: boolean;
}

export interface ChatTextRow extends SharedChatTextRow {
	/** Page only: a user-role row the project's main session sent (the Brainstorm chat); set from the server's own prompt wrapper, never from a reply. */
	sender?: 'main-session';
	/** Page only: the message you just sent, shown before the transcript has it. */
	pending?: boolean;
	/** Page only: what a pending row says (sending, queued, not seen, not sent: ui/chat/pending-rows.ts). */
	pendingNote?: string;
	/** Page only: the pending message a Retry button sends again (set on a failed one). */
	retryId?: string;
}

export type ChatRow = ChatTextRow | ChatThinkingRow | ChatToolRow | ChatStatusRow;

export interface ChatPush extends Omit<SharedChatPush, 'rows'> {
	rows?: ChatRow[];
}

export interface PeerChatReply extends Omit<SharedPeerChatReply, 'rows'> {
	rows: ChatRow[];
}

export interface ChatAgentReply extends Omit<SharedChatAgentReply, 'rows'> {
	rows: ChatRow[];
}

/** A `/` hint. */
export interface ChatCommandHint extends SharedChatCommandHint {
	/** Only a terminal session's list (GET /api/chat/commands) says what typing it does. */
	kind?: 'runs' | 'menu' | 'session';
}

// --- the plan list ----------------------------------------------------------

export type MainSessionState = SessionState | 'none';

/** GET /api/plans */
export interface PlansResponse {
	plans: PlanSummary[];
	projects?: ProjectSummary[];
	globalDocs?: GlobalDocSummary[];
}

/** One plan's waiting review items on its project's page, with their comments and attachments: drawn as full cards tagged with the plan. */
export interface ProjectPlanInbox {
	plan: string;
	title: string;
	pending: InboxItem[];
	comments: Comment[];
	attachments: AttachmentListing;
}

/** GET /api/project?id=<id>, the WebSocket `project` frame and the SSE `event: project` of /events?project=<id>. */
export interface ProjectPayload {
	build: string;
	cliHome: string;
	project: ProjectSummary & { created: string; repos?: { name: string; home: boolean }[] };
	autopilot?: AutopilotView;
	/** Every doc in the project's folder (storedOn `project:<id>`), then the global docs any plan of the project can see. */
	docs: ListedDoc[];
	/** The project's own review items and their comments. */
	pending: InboxItem[];
	/** How many cards are archived on this page (plan, its project and the global folder; the project's own on a project page): the Archived list reads them a page at a time from GET /api/archive. */
	archived: number;
	comments: Comment[];
	/** Each plan with items in Pending review or Ready for pickup (sub plans included, in the project's order), as full cards. */
	planInboxes: ProjectPlanInbox[];
	/** The project's own tasks, for its Tasks tab. */
	tasks: Task[];
	/** Every plan of the project (sub plans after their root plan) with its tasks, for the Map tab. */
	map: ProjectMapPlan[];
	mapOwn?: ProjectMapOwn;
	traces: TraceNode[];
	attachments: AttachmentListing;
	daemon: DaemonSettings;
	activity: ActivityEntry[];
	/** Every plan session peer and task peer of the project's plans. */
	peers: PeerSummary[];
	serverTime: string;
}

// --- the plan snapshot --------------------------------------------------------

/** A doc the plan can see (its own, a task doc of this (sub) plan, or a global doc shared with it), its body moved to `content`. */
export interface ListedDoc extends Omit<ParsedDoc, 'body'> {
	/** The body; '' when `bodyOmitted`. */
	content: string;
	assetCount: number;
	updatedAt: string;
	size: number;
	/** The runtime whose folder stores the file: a plan id, `_global`, or `project:<id>`. */
	storedOn: string;
	/** Past the snapshot's body budget: listed, but its body is read with `docs.ts show`. */
	bodyOmitted?: boolean;
}

export interface FileActivityEntry {
	id: number;
	at: string;
	kind: 'changed' | 'removed';
	/** Relative to its repo. */
	path: string;
	/** The repo's name, when the dashboard's projects list repos. */
	repo?: string;
}

/** A semantic event: a new item to review, a coordinator reply, the main session's status... */
export interface NoteActivityEntry {
	id: number;
	at: string;
	kind: string;
	text?: string;
	plan?: string;
}

export type ActivityEntry = FileActivityEntry | NoteActivityEntry;

/** What plan.json adds to a state.json task (only for a task plan.json lists). */
export interface TaskDetails {
	dependsOn?: string[];
	gates?: string[];
	paths?: string[];
	outcome?: string;
	evidence?: string;
	spec?: string;
	verified?: boolean;
	/** "<card> round <n>" on a task a verify task checked, or ''. */
	verifiedBy?: string;
	/** 'verify' on a verify task, 'improvement' on a project task `improve.ts propose` made. */
	kind?: 'verify' | 'improvement';
	/** The manifest status state.json folds away: needs-rerun (shown as running) or ready (shown as pending). */
	manifestStatus?: 'needs-rerun' | 'ready';
	verify?: VerifySummary;
	/** An improvement task (a project task `improve.ts propose` made): why it exists, for its ticket's detail page. */
	improvement?: { cause: string; source: string; ticket?: string; rule: string };
	/** An improvement task's state from its ticket: a rejected or withdrawn one is shown as rejected, never as waiting on the user. */
	improvementState?: ImprovementState;
}

/** A task of state.json, with its details from plan.json and its sub plan when it has one. */
export interface Task extends StateTask, TaskDetails {
	subplan?: SubplanSummary;
}

/** GET /api/state?plan=<id>, and every snapshot pushed after it. */
export interface StatePayload {
	/** Changes when the page's scripts were rebuilt or the server restarted. */
	build: string;
	/** The dashboard's home directory, for the CLI commands the page shows. */
	cliHome: string;
	plan: { id: string; title: string; status: PlanStatus };
	/** The autopilot switch of the plan's project, or null for a plan in no project. */
	autopilot?: AutopilotView | null;
	/** The user's Verify the result click, or null. */
	verifyChoice: { choice: 'add'; at: string } | null;
	/** A sub plan has no verify task of its own. */
	isRootPlan: boolean;
	hasVerifyCard: boolean;
	/** The project the plan's root plan is in (the breadcrumb), or null. */
	project: { id: string; title: string } | null;
	plans: PlanSummary[];
	projects: ProjectSummary[];
	pending: InboxItem[];
	/** How many cards are archived on this page (plan, its project and the global folder; the project's own on a project page): the Archived list reads them a page at a time from GET /api/archive. */
	archived: number;
	traces: TraceNode[];
	attachments: AttachmentListing;
	daemon: DaemonSettings;
	activity: ActivityEntry[];
	comments: Comment[];
	docs: ListedDoc[];
	planDoc: PlanDoc | null;
	meta?: StateMeta;
	tasks?: Task[];
	findings?: Finding[];
	log?: StateLogEntry[];
	live: { git: GitSnapshot };
	/** The plan's peer sessions (a root plan's: its plan session peer and every task peer of it and its sub plans). */
	peers: PeerSummary[];
	serverTime: string;
}

/** A WebSocket frame. A project page (/ws?project=<id>) gets `project` frames instead of `snapshot` ones; every page gets `plans` and `projects`. */
export type ServerMessage = { type: 'snapshot'; payload: StatePayload } | { type: 'project'; payload: ProjectPayload } | { type: 'plans'; plans: PlanSummary[] } | { type: 'projects'; projects: ProjectSummary[] } | { type: 'activity'; entries?: ActivityEntry[] } | ChatPush;

// --- replies of the routes the pages call ------------------------------------

/** Any route's error body. */
export interface ErrorReply {
	error?: string;
}

/** GET /api/chat. `reset`: the page's copy is from another session or server run, so `rows` is every row; otherwise only rows newer than `since`. */
export interface ChatReply {
	enabled: boolean;
	transport: string;
	/** The main session id, shortened; null when none is registered. */
	session: string | null;
	state: MainSessionState;
	epoch: string;
	reset: boolean;
	rows: ChatRow[];
	/** The chat engine's open prompt cards (none for a terminal session). */
	prompts: ChatPrompt[];
	/** Which engine runs the plan's main session, and the chat engine's state. */
	engine: ChatEngineInfo;
}

/** POST /api/chat/send */
export interface ChatSendReply extends ErrorReply {
	/** The Brainstorm chat: the id the dashboard recorded for the message (`m_...`). */
	id?: string;
	state?: string;
	via?: string;
}

/** POST /api/chat/key */
export interface ChatKeyReply extends ErrorReply {
	key?: string;
	/** A 409 (the screen changed since the page showed it) carries the screen now and its id. */
	lines?: string[];
	id?: string;
}

/** GET /api/chat/screen */
export interface ChatScreenReply extends ErrorReply {
	lines: string[];
	/** A hash of the lines: a key against a menu names it (POST /api/chat/key). */
	id?: string;
}

/** POST /api/pending/move with `to: 'close'`: 409 with `openComments` while open comments need a second confirm. */
export interface CloseItemReply extends ErrorReply {
	openComments?: number;
	/** A session summary: archived as read, no session told. */
	read?: boolean;
	notified?: boolean;
	notifyError?: string;
}

/** POST /api/pending/move to pickup: `notified` and `notifyError` appear only for an improvement ticket (the Approve notice). */
export interface MoveReply extends ErrorReply {
	notified?: boolean;
	notifyError?: string;
}

/** POST /api/pickup/nudge */
export interface NudgeReply extends ErrorReply {
	submitted?: boolean;
	mainSession?: string;
	via?: string;
	items?: number;
	state?: string;
	enterRepeated?: boolean;
	screenTail?: string[];
}

/** POST /api/session/start and /api/session/stop */
export interface SessionReply extends ErrorReply {
	message?: string;
}

/** POST /api/comment-images: the upload id a comment then names. */
export interface UploadReply extends ErrorReply {
	id: string;
}

// --- page-side shapes shared by several modules ---------------------------------

/** A section of Review's inbox: 'working' holds the pickup items the main session is working on, 'pickup' the ones still waiting for it. */
export type InboxSection = 'pending' | 'pickup' | 'working' | 'done';

/** A plan page's tabs, and the project page's (`plans` is the project page's own). */
export type TabName = 'main' | 'overview' | 'docs' | 'plan' | 'traces' | 'plans' | 'map' | 'tasks' | 'chats';
export type DetailType = 'docs' | 'review';
export type CommentFilter = 'open' | 'resolved' | 'all';

/** POST /api/chat/prompt's reply. */
export interface ChatPromptReply extends ErrorReply {
	answered?: true;
	decision?: ChatPromptDecision;
}

// --- the chat engine's replies (the page's own reading: fields optional, with the error body) ----------------------------------

/** POST /api/chat/start */
export interface ChatStartReply extends ErrorReply {
	started?: true;
	session?: string;
}

/** POST /api/chat/control; a stop also says how to continue in a terminal. */
export interface ChatControlReply extends ErrorReply {
	done?: true;
	action?: string;
	resumeCommand?: string;
}

/** POST /api/chat/attach: the image waits for the next message. */
export interface ChatAttachReply extends ErrorReply {
	id?: string;
	expiresAt?: string;
}

/** GET /api/storage (apps/server/src/storage-usage.ts): sizes in bytes, no path. */
export type StoragePartKey = 'attachments' | 'docs' | 'archive' | 'library' | 'logs' | 'board' | 'brainstorm' | 'plans' | 'global' | 'runtime' | 'deleted' | 'other';
export interface StoragePart {
	key: StoragePartKey;
	bytes: number;
	files: number;
}
export interface StorageRepo {
	name: string;
	home: boolean;
	state: 'ok' | 'measuring' | 'missing';
	checkoutBytes: number;
	gitBytes: number;
	truncated: boolean;
}
export interface StorageProject {
	id: string;
	title: string;
	status: 'active' | 'done';
	bytes: number;
	files: number;
	truncated: boolean;
	parts: StoragePart[];
	growth: { month: string; attachments: number; archive: number }[];
	repos: StorageRepo[];
}
export interface StorageResponse {
	state: 'fresh' | 'stale' | 'measuring';
	measuredAt: string | null;
	name: string;
	dashboard: { bytes: number; files: number; truncated: boolean; parts: StoragePart[] };
	projects: StorageProject[];
	others: { name: string; bytes: number; files: number; truncated: boolean }[];
	canPrune: boolean;
}
