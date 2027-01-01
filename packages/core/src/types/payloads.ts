// The shapes the dashboard server sends and the pages read, where both sides declare the same thing: apps/server/src/types.ts and
// apps/web/ui/lib/types.ts re-export them. A shape that differs between the two sides stays in each of those files.

import type { DocFormat, DocKind } from './docs.ts';
import type { PlanFootprint, PlanStatus, StateTask, SubplanMark, VerifyCardState } from './plans.ts';
import type { ScannedItem } from './review-items.ts';
import type { ProjectStatus } from './projects.ts';
import type { DashboardProjectStats, LoosePlanCounts } from './dashboards.ts';
import type { MainSessionOwner, PeerMode, PeerRole, SessionState } from './sessions.ts';
import type { WorkingEntry } from './trace.ts';

/** `waiting`: the user has not decided; `approved` / `rejected`: they have; `withdrawn`: the proposer pulled the ticket; `missing`: no ticket. */
export type ImprovementState = 'waiting' | 'approved' | 'rejected' | 'withdrawn' | 'missing';

// --- plans and main sessions -----------------------------------------------------------------------------

/**
 * A main session as the pages show it: on a plan, the session that handles it (mainSessionFor: its root plan's plan session while alive, else
 * its project's main session); on a project, the project's main session. 'none' when no session is registered.
 */
export interface MainSessionInfo {
	state: SessionState | 'none';
	/** The first 8 characters of the session id, '' with no session. */
	sessionShort: string;
	/** The transcript's last change, rounded down to the minute. */
	lastActivityAt: string | null;
	/** The dashboard's own tmux session runs it (a registered tmux pane). */
	owned: boolean;
	/** A chat session's state ('waiting': a prompt card waits on the user), from its host's record; absent for a terminal session. */
	chatState?: ChatHostState;
	/** Whose session handles the plan (mainSessionFor): its root plan's plan session, or its project's main session. Absent with no session. */
	owner?: MainSessionOwner;
}

/** A plan's task counts on the plan list (drafts counted apart). */
export interface TaskCounts {
	total: number;
	done: number;
	draft: number;
}

/** One plan on the plan list (GET /api/plans, the `plans` event and frame, and inside every snapshot). */
export interface PlanSummary {
	id: string;
	title: string;
	status: PlanStatus;
	tasks: TaskCounts;
	toReview: number;
	openComments: number;
	main: MainSessionInfo;
	/** Present only on a sub plan. */
	parent?: string;
	parentTask?: string;
	closedBy?: SubplanMark | null;
	/** The project its root plan is in; absent for a plan in no project. */
	project?: string;
	/** Its peer sessions (a root plan's include its sub plans'); absent with none open. */
	peers?: PeerCounts;
}

/** A global doc on the plans page, with the plans it relates to ([] = every plan). */
export interface GlobalDocSummary {
	name: string;
	id: string;
	title: string;
	kind: DocKind;
	format: DocFormat;
	related: string[];
	created: string;
	updatedAt: string;
}

// --- projects, other dashboards, the map and autopilot ---------------------------------------------------

/** What waits across a project, or on one of its plans: items in Pending review, items in Ready for pickup, open comments. */
export interface WaitingCounts {
	toReview: number;
	/** Of toReview, the cards that need the user (not a Brainstorm ask, not a summary to mark read): what makes an idle session read "waiting on you". Absent means toReview. */
	needsYou?: number;
	pickup: number;
	openComments: number;
}

/** One root plan of a project: its board counts, what waits on it and its sub plans, and its own plan session. */
export interface ProjectPlanSummary {
	id: string;
	title: string;
	status: PlanStatus;
	tasks: TaskCounts;
	waiting: WaitingCounts;
	/** Its own plan session ('none' when it has none), not the project's main session that handles the plan meanwhile. */
	session: MainSessionInfo;
	/** Its sub plans: they follow it into the project. */
	subplans: string[];
}

/** One project on the plans page (GET /api/projects, GET /api/plans, the `projects` event and frame, and inside every snapshot). */
export interface ProjectSummary {
	id: string;
	title: string;
	status: ProjectStatus;
	plans: ProjectPlanSummary[];
	/** The project's own review items and comments plus every plan's (sub plans included). */
	waiting: WaitingCounts;
	/** The project's main session. */
	main: MainSessionInfo;
	/** How many of its plans have a live plan session. */
	planSessionsAlive: number;
	/** Its unfinished peer sessions (every plan's, and those its main session opened); absent with none. */
	peers?: PeerCounts;
	/** The tasks that live on the project itself (plan.json in its folder); absent when it has none. */
	tasks?: ProjectTaskCounts;
}

/** The counts of a project's own tasks (drafts apart, as on a plan). */
export interface ProjectTaskCounts extends TaskCounts {
	waitingUser: number;
}

/** Another repo's project on the plans page: its summary read from that repo's disk, a link to its own dashboard and the joined numbers. */
export type OtherProjectSummary = ProjectSummary & { href: string; stats: DashboardProjectStats };

/** Another dashboard of the machine server on the plans page: its list name, whether it is loaded now, and its projects as read from its folder. */
export interface OtherDashboard {
	name: string;
	loaded: boolean;
	/** `skipped`: its entry on the list fails a check (dashboards.ts list says why). */
	state: 'ok' | 'skipped';
	projects: OtherProjectSummary[];
	loosePlans: LoosePlanCounts;
	/** When the summary was read. */
	checkedAt: string;
}

/** GET /api/dashboards: the dashboard asked from (null on the machine server's home), then every other on the machine's list. No path, session id, terminal handle or item title. */
export interface DashboardsResponse {
	self: { name: string } | null;
	others: OtherDashboard[];
}

/** GET /api/projects. */
export interface ProjectsResponse {
	projects: ProjectSummary[];
}

/** One task on the project map: just what a chip needs. */
export interface ProjectMapTask {
	id: string;
	title: string;
	status: StateTask['status'];
	phase?: string;
	kind?: 'verify' | 'improvement';
	manifestStatus?: 'needs-rerun' | 'ready';
	improvementState?: ImprovementState;
	/** ISO time the history moved the task into its status; only for done, running and waiting-user tasks, and only when a record is found. */
	at?: string;
	/** Only on a running or waiting-user task, for the project page's Now strip: who works it, its note (at most 200 characters), its last change. */
	agent?: string;
	agentKind?: StateTask['agent_kind'];
	note?: string;
	updatedAt?: string;
}

/** One plan on the project map; `more` counts the tasks past the cap. */
export interface ProjectMapPlan {
	id: string;
	title: string;
	status: PlanStatus;
	/** The root plan a sub plan belongs to. */
	parent?: string;
	/** ISO time of the first record in the plan's history file. */
	startedAt?: string;
	/** ISO time the plan was marked done, from its trace; only on a done plan. */
	doneAt?: string;
	tasks: ProjectMapTask[];
	more: number;
}

/** The project's own tasks on the map: its start and, per task id, the time it entered its status. */
export interface ProjectMapOwn {
	startedAt?: string;
	at: Record<string, string>;
}

/** One choice autopilot took, as the page shows it (the take of the switch file without its hashes). */
export interface AutopilotTakeView {
	item: string;
	plan: string;
	task: string;
	kind: string;
	option: string;
	at: string;
	reopened?: true;
	/** The card's title, joined from its inbox item on the server; absent when the card is gone. */
	title?: string;
}

/** A project's autopilot switch (`ProjectPayload.autopilot`, GET /api/autopilot): `on` is the reader's verdict, `reason` says why it is off when the switch file exists but does not count. */
export interface AutopilotView {
	/** False when DASHBOARD_AUTOPILOT=off: the switch cannot be turned on. */
	enabled: boolean;
	on: boolean;
	/** On: when it expires (ISO), the latest click plus 24 h. */
	endsAt?: string;
	/** Off, when a switch file exists but does not count. */
	reason?: string;
	/** Off: `expired` (24 h ran out), `plan-done`, `switched-off` or `unproven`; none when no switch was ever on. */
	cause?: 'expired' | 'plan-done' | 'switched-off' | 'unproven';
	/** Off by `expired`: when the 24 h ran out (ISO). */
	endedAt?: string;
	since: string;
	plan: string;
	/** The project the switch belongs to: a take whose `plan` is this id is of the project's own card. */
	project?: string;
	takeCount: number;
	/** The newest takes, oldest first. */
	takes: AutopilotTakeView[];
	/** Only in the reply to turning it off: why the summary card could not be written (the switch is off anyway). */
	summaryError?: string;
}

// --- the plan snapshot's parts ---------------------------------------------------------------------------

/** A review item in a runtime's inbox list: one in pickup carries the main session's "working on it" mark (null when there is none). */
export interface InboxItem extends ScannedItem {
	working?: WorkingEntry | null;
}

/** The part of a verify task the board shows. */
export interface VerifySummary {
	state: VerifyCardState;
	round: number;
	max_rounds: number;
	/** The question item the card asked the user, or ''. */
	question: string;
	/** Is every task it checks done, so a fresh subagent can run it now? */
	ready: boolean;
	/** The last round's verdict per gate, with the gate's text. */
	lastResults: { gate: string; verdict: 'pass' | 'fail' | 'unsure'; text: string }[];
}

/** `git status --short` and `git diff --stat` of the project, or the error of the last failed run (the last good output stays). */
export interface GitSnapshot {
	status: string;
	diffStat: string;
	updatedAt: string | null;
	error: string | null;
}

/** The plan markdown in a snapshot. */
export interface PayloadPlanDoc {
	path: string;
	updatedAt: string;
	content: string;
	lineCount: number;
}

/** GET /api/plans/footprint: what deleting the plan would move, and what blocks it. */
export interface PlanDeletePreview {
	id: string;
	title: string;
	footprint: PlanFootprint;
	blockers: string[];
}

// --- chat rows (built by apps/server/src/chat-rows.ts) ---------------------------------------------------

/**
 * An image block in a prompt or a tool result: its type and size, and its bytes (base64) when it is a png, jpeg, webp or gif of at most 5 MB
 * and one of the newest images of the reply that carries it (chat-rows.ts `withImageDataCap`).
 */
export interface ChatImage {
	mediaType: string;
	bytes: number;
	data?: string;
}

/** One hunk of an Edit or Write result (`toolUseResult.structuredPatch`): `lines` start with '+', '-' or ' '. */
export interface ChatPatchHunk {
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	lines: string[];
}

/**
 * Fields every chat row has. `rev` is the source's counter when the row was last inserted or updated, so the page asks for `since=<highest rev
 * seen>`. `replaces` names the streaming draft a final row takes the place of.
 */
interface ChatRowBase {
	id: string;
	rev: number;
	at: string;
	replaces?: string;
}

/** A prompt or a reply, as markdown source. */
export interface ChatTextRow extends ChatRowBase {
	kind: 'text';
	role: 'user' | 'assistant';
	text: string;
	clipped: boolean;
	images: ChatImage[];
	/** A prompt typed while the session was busy, held in Claude Code's queue until its next step. */
	queued?: boolean;
	/** The images the user pasted into the chat with this message: stored names (chat-paste/<hash>.<ext>), shown through GET /api/attachments (src/user-message-rows.ts). */
	pasted?: string[];
	/** The id the dashboard recorded for this message of the user's (`m_...`), set when a row is sent to a page (src/user-message-rows.ts). */
	msgId?: string;
	/** Where the user's text came from, for a label: `web` (a dashboard chat box), `terminal` (Claude Code's own terminal) or `injected` (typed by the dashboard or a CLI, `msgKind` says what). */
	msgSource?: 'web' | 'terminal' | 'injected';
	msgKind?: string;
}

export interface ChatThinkingRow extends ChatRowBase {
	kind: 'thinking';
	text: string;
	clipped: boolean;
}

/**
 * A tool call and its result, keyed by `tool_use_id`. `done` turns true when the result arrives; a result whose call was never seen has an empty
 * `name` and `orphan: true`. `clipped` marks output or a patch cut to the caps.
 */
export interface ChatToolRow extends ChatRowBase {
	kind: 'tool';
	name: string;
	input: string;
	output: string;
	isError: boolean;
	done: boolean;
	orphan: boolean;
	clipped: boolean;
	editPatch: ChatPatchHunk[] | null;
	images: ChatImage[];
	/** The subagent an Agent call ran (the id of its transcript file), once its result says so. */
	agentId?: string;
	/** An AskUserQuestion call: its questions as asked (header chip, question, options with descriptions, multiSelect), checked and capped; the chat draws them as a question block. */
	questions?: ChatPromptQuestion[];
}

/** What a status row reports: a turn interrupted, the conversation compacted, a dashboard hook injection, a message from another session, a usage limit, another API error or a local command with its output. */
export type ChatStatus = 'interrupted' | 'compacted' | 'dashboard-check' | 'peer-message' | 'usage-limit' | 'api-error' | 'command';

/** `resetsAt` (Unix seconds) and `limitType` come with a usage limit; `error` and `apiErrorStatus` with an API error. */
export interface ChatStatusRow extends ChatRowBase {
	kind: 'status';
	status: ChatStatus;
	text: string;
	clipped: boolean;
	resetsAt?: number;
	limitType?: string;
	error?: string;
	apiErrorStatus?: number;
	command?: string;
}

export type ChatRow = ChatTextRow | ChatThinkingRow | ChatToolRow | ChatStatusRow;

// --- chat engine prompt cards ----------------------------------------------------------------------------

/** A card's answer. The host builds the SDK's answer from it and the input it captured; a request never supplies that input or any rule. */
export type ChatPromptDecision = 'allow' | 'allow-session' | 'deny' | 'answer' | 'plan-approve';

export interface ChatPromptOption {
	label: string;
	description: string;
}

/** One AskUserQuestion question as asked. */
export interface ChatPromptQuestion {
	question: string;
	header: string;
	options: ChatPromptOption[];
	multiSelect: boolean;
}

/** Every card: its single-use id (128 random bits, hex), the tool, and the sentence Claude Code wrote for the prompt when it gave one. */
interface ChatPromptBase {
	id: string;
	toolName: string;
	title: string | null;
	displayName: string | null;
	description: string | null;
	at: string;
}

/** A tool call to allow or deny. `detail` is a Bash command, or the whole input as JSON; `sessionRules` the rule texts Allow for this session adds (none: not offered). */
export interface ChatApprovalPrompt extends ChatPromptBase {
	kind: 'approval';
	detail: string;
	/** A Bash call's input fields other than its command, as JSON (null when it has none): they are approved too. */
	extraInput: string | null;
	/** Set only for an input too large to show whole: the card then offers Deny alone. */
	detailClipped: boolean;
	sessionRules: string[];
}

export interface ChatQuestionPrompt extends ChatPromptBase {
	kind: 'question';
	questions: ChatPromptQuestion[];
}

/** ExitPlanMode: the plan, and the file plan mode wrote it to (shown as text). */
export interface ChatPlanPrompt extends ChatPromptBase {
	kind: 'plan';
	plan: string;
	planClipped: boolean;
	planFilePath: string | null;
}

export type ChatPrompt = ChatApprovalPrompt | ChatQuestionPrompt | ChatPlanPrompt;

/** One question's answer: option labels (at most one unless the question is multi-select), and an Other text. */
export interface ChatPromptAnswer {
	labels?: string[];
	other?: string;
}

// --- the chat engine's sessions --------------------------------------------------------------------------

/** The permission modes the page may set (plan decision 2): never bypassPermissions. */
export type ChatPermissionMode = 'default' | 'plan' | 'acceptEdits' | 'auto';

/** working, waiting on you (a prompt is open), idle, then one of the ends: stopped, taken over by a terminal, crashed. */
export type ChatHostState = 'starting' | 'working' | 'waiting' | 'idle' | 'stopped' | 'taken-over' | 'crashed';

/** A model the session may switch to (`supportedModels()`), and whether it supports auto mode. */
export interface ChatModelChoice {
	value: string;
	displayName: string;
	supportsAutoMode: boolean;
}

/** A `/` hint (`supportedCommands()`). */
export interface ChatCommandHint {
	name: string;
	description: string;
	argumentHint: string;
}

/** The login the session runs on (plan decision 6): its provider and subscription only, never the email or the organization. */
export interface ChatAccount {
	apiProvider: string | null;
	subscriptionType: string | null;
}

/** What the host reports about its session. `owner` is the host's key, `plan:<id>` or `project:<id>`. */
export interface ChatHostStatus {
	owner: string;
	sessionId: string;
	epoch: string;
	pid: number;
	state: ChatHostState;
	reason?: string;
	mode: ChatPermissionMode;
	/** Present only while `claude` reports a mode the page may not set (bypassPermissions, dontAsk): shown as reported, never offered. */
	reportedMode?: string;
	model: string | null;
	/** `auto` is offered only when the current model supports it. */
	autoAvailable: boolean;
	models: ChatModelChoice[];
	commands: ChatCommandHint[];
	account: ChatAccount;
	/** Shown only when it is not "none" (an OAuth login reports "none"). */
	apiKeySource: string | null;
	/** The estimated cost since this host started its session. */
	costUsd: number;
	claudeVersion: string | null;
}

/**
 * GET /api/chat's engine part. `engine` is 'chat' while the plan's main session is a chat session, running or parked. `available` says whether
 * a chat session can start here, `reason` why not. `host` is the running host's status; `ended` the last state of one that has stopped, and
 * `resumeCommand` the command that continues the session in a terminal.
 */
export interface ChatEngineInfo {
	engine: 'terminal' | 'chat';
	available: boolean;
	reason: string | null;
	host: ChatHostStatus | null;
	ended: { state: ChatHostState; reason: string | null } | null;
	resumeCommand: string | null;
}

// --- peer sessions and subagents -------------------------------------------------------------------------

/**
 * A peer's window state, from its registry entry and Orca's last answer for its latest dispatch: launching (no receipt yet), working, waiting
 * (on a prompt only a human answers in Orca), done (reported `worker_done`), failed, closed (its terminal released), exited (Orca lost it, or
 * it was closed by hand), unknown (a launch with no receipt after the launch window; its tasks stay held).
 */
export type PeerWindowState = 'launching' | 'working' | 'waiting' | 'done' | 'failed' | 'closed' | 'exited' | 'unknown';

/** One peer as its window shows it (StatePayload.peers, ProjectPayload.peers). Orca's state lives only in the server's memory. */
export interface PeerSummary {
	/** The peer key's first 8 characters: the board's `peer ab12cd34` label and the window's anchor. */
	short: string;
	role: PeerRole;
	owner: MainSessionOwner;
	/** The root plan it works for, and the plan its tasks are in. */
	plan: string;
	taskPlan: string;
	tasks: string[];
	/** `current` (the main session's worktree) or the child worktree's name. */
	worktree: string;
	/** The project repo whose checkout it works in, when that is not the opener's (`worktree` is then `current`). */
	repo?: string;
	mode: PeerMode;
	/** Its linked Claude sessions in order (the window reads each one's transcript: GET /api/chat?...&session=<id>). */
	sessions: string[];
	state: PeerWindowState;
	/** False when Orca could not be read on the last poll: `state` is then the last known one (the window greys it). */
	reachable: boolean;
	/** Its latest transcript's last change, rounded down to the minute. */
	lastActivityAt: string | null;
	/** Whether it still counts: a launch, or one of its tasks not done (a plan session: any task of its plan). */
	unfinished: boolean;
	/** Show in Orca is offered: a terminal-mode peer with a terminal handle. */
	canShow: boolean;
}

/** A peer count on the plan list and the plan header: peers still unfinished, and how many of them wait on a prompt. */
export interface PeerCounts {
	open: number;
	waiting: number;
}

/** GET /api/chat?plan=<id>&session=<peer session>: one linked peer session's transcript, read only. */
export interface PeerChatReply {
	session: string;
	state: SessionState;
	epoch: string;
	reset: boolean;
	rows: ChatRow[];
}

/** GET /api/chat-agent: one subagent's rows and what its meta file says. `cut` says only the last part of a long transcript was read. */
export interface ChatAgentReply {
	agentId: string;
	meta: { agentType: string; description: string; model: string; finished: boolean };
	epoch: string;
	reset: boolean;
	rows: ChatRow[];
	cut: boolean;
}

// --- the task's autopilot trail (apps/server/src/task-trail.ts, GET /api/task-trail) ---------------------

export type TrailKind = 'card' | 'take' | 'reopen' | 'record' | 'status' | 'peer' | 'agent' | 'commit' | 'merge' | 'revert' | 'restart' | 'step';

/** One row of the trail. `title` and `detail` are untrusted text (a card title, a commit subject, a CLI note): the page renders them as text. */
export interface TrailEntry {
	at: string;
	kind: TrailKind;
	title: string;
	detail?: string;
	/** The review card it is about: the page links it to the card's detail page (where Reopen is). */
	item?: string;
	/** A take: the option autopilot took, its kind, and whether the user reopened it since. */
	option?: string;
	takeKind?: string;
	reopened?: boolean;
	/** A commit, a merge, a revert or a restart: the commit's sha. */
	sha?: string;
	/** A merge: the checks its record card carried (`- typecheck: pass`), and whether no card records it (the record was refused). */
	checks?: string[];
	noRecord?: boolean;
	/** A merge: reverted by this sha. A revert: the sha it reverts. */
	revertedBy?: string;
	reverts?: string;
	/** A restart: run with --force. */
	forced?: boolean;
	/** A peer: the first 8 characters of its key (its window is #chats/<short>), and its sessions while the registry keeps it. */
	peer?: string;
	sessions?: string[];
	/** A subagent or a main session on the task: its id or name, and its kind. */
	agent?: string;
	agentKind?: string;
}

export interface TaskTrail {
	task: string;
	entries: TrailEntry[];
	/** What could not be read (git missing, a log over its cap), for the page to say. */
	problems: string[];
}

// --- the chat push ---------------------------------------------------------------------------------------

/**
 * A plan's (or a project's) chat has something new: `plan` is the page's id, a plan id or `project:<id>`. `session` is the main session id,
 * shortened, and `epoch` names the chat source. With no `rows` the page fetches
 * GET /api/chat again since its rev (the terminal engine); with `rows` it applies them directly (the chat engine).
 */
export interface ChatPush {
	type: 'chat';
	plan: string;
	session: string;
	epoch: string;
	rows?: ChatRow[];
	/** The chat engine's open prompt cards, whole, whenever they change (an answered or closed card drops out). */
	prompts?: ChatPrompt[];
}
