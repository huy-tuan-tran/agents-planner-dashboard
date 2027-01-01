// Main sessions and the terminals that reach them: the session registry (.runtime/sessions.json), the daemon's bookkeeping
// (.runtime/daemon.json, .runtime/daemon-settings.json) and the terminal transports (Orca, tmux, herdr).
// See specs/core/plans-and-sessions.md "Main session per plan" and specs/core/terminal-and-chat.md.

import type { Failure } from './results.ts';

// --- the session registry ------------------------------------------------------------------------------------------------

/** A tmux pane the main session registered from ($TMUX_PANE), or the dashboard's own `dashboard-<plan>` session. */
export interface TmuxPane {
	target: string;
	/** The tmux server socket, when not the default one. */
	socket?: string;
}

/** A herdr pane ($HERDR_PANE_ID, "w<workspace>:p<pane>"). */
export interface HerdrPane {
	pane: string;
}

/** How a main session runs: in a terminal the user opened, or as the dashboard's chat host (apps/server/src/addons/chat-engine/chat-host/). */
export type SessionEngine = 'terminal' | 'chat';

/** The main session of one plan, and every way the dashboard may reach its terminal. */
export interface MainSessionEntry {
	sessionId: string;
	/** Absent on a terminal session (and on every entry written before the chat engine). */
	engine?: SessionEngine;
	/** The chat host's pid (engine 'chat' only): the session is alive while this process runs, whatever the transcript's age. */
	hostPid?: number;
	/** The Orca terminal handle (term_<uuid>); only a hint, handles go stale when Orca restarts. */
	terminal: string | null;
	/** The Orca pane id (<tab id>:<leaf id>), stable across Orca runs. */
	pane?: string;
	tmux?: TmuxPane;
	herdr?: HerdrPane;
	/** The folder the session registered from, kept only when it is one of the project's listed repos (a resume starts there). */
	cwd?: string;
	registeredAt: string;
	/** Where Claude Code writes this session's transcript, as its prompt hook was told. */
	transcriptPath?: string;
	/** The stale session this one took the plan (or project) over from. */
	tookOverFrom?: string;
	/**
	 * Another session started in this entry's terminal (its SessionStart hook, in any dashboard on the machine's list): the registered session no
	 * longer runs there, so the entry reads stale and nothing is typed into it. Cleared when the session registers again or resumes elsewhere.
	 */
	displacedBy?: string;
	/** When displacedBy was recorded (ISO). */
	displacedAt?: string;
	/** A plan session only: the project its plan was in when it registered (the project's main session directs it). */
	project?: string;
	/** The Orca orchestration Run this owner's peers run in (`run-create` on the first `peers.ts open`). Kept across a takeover. */
	orcaRun?: string;
	/** The peer sessions this owner's main session opened, by peer key. Kept across a takeover. */
	peers?: Record<string, PeerEntry>;
	/** Sessions that announced themselves as peers before their peer's receipt named them, by session id; the receipt joins them. */
	peerLinks?: Record<string, PeerLink>;
}

// --- peer sessions (Orca workers the main session opens with peers.ts) ----------------------------------------------------

/** A plan session the project's main session opened for one of its plans, or a worker for some tasks of a plan. */
export type PeerRole = 'plan-session' | 'task-peer';

/** launching: reserved, no receipt yet; opened: Orca's receipt is recorded; unknown: no receipt after the launch window, its tasks stay held. */
export type PeerState = 'launching' | 'opened' | 'unknown';

/** How Orca runs the worker: in a terminal tab, or as an Orca chat (its handle is not a terminal). */
export type PeerMode = 'terminal' | 'chat';

export type DelegateHost = 'orca' | 'tmux' | 'herdr' | 'background';

/**
 * A peer that `peers.ts delegate` started: a session that takes over work of the main session, in an existing worktree and in a pane of its own.
 * The peer's `worktree` stays `current`, since it owns no child worktree: nothing merges or removes `folder` for it.
 */
export interface PeerDelegate {
	host: DelegateHost;
	/** The real path of the worktree it works in, and the branch checked out there when it started. */
	folder: string;
	branch: string;
	/** Its `claude --name`, which `close` looks for before it closes a herdr pane. */
	name: string;
	permissionMode: string;
	/** The tmux or herdr pane `close` closes (an Orca terminal is the peer's `terminal`). */
	pane?: string;
	/** tmux: the server's socket, and the pane's process: a pane id is reused after the server restarts. */
	socket?: string;
	panePid?: number;
	/** The detached tmux session of a background host. */
	tmuxSession?: string;
	confirmedAt?: string;
	reportedAt?: string;
}

/** One peer session, stored on the entry of the owner whose main session opened it. Orca's live state is never stored here. */
export interface PeerEntry {
	/** 32 hex characters (128 random bits); the brief's `[agent-planner peer <key>]` marker carries it. */
	key: string;
	/** Whose peer it is: the owner entry it is stored on. */
	owner: MainSessionOwner;
	role: PeerRole;
	/** The root plan it works for (a plan session's own plan). */
	plan: string;
	/** The plan its tasks are in: the root plan or one of its sub plans. */
	taskPlan: string;
	/** Its task ids in `taskPlan`; empty for a plan session. */
	tasks: string[];
	/** Orca's dispatch ids, the first launch first, then each follow-up (`followUpOf`). */
	dispatchIds: string[];
	/** Orca's task id from the receipt (`task_…`). */
	orcaTask?: string;
	/** Orca's request id of a launch whose outcome is unknown: the only retry is `--retry-request <id>`. */
	requestId?: string;
	/** Orca reported the last start failed: the only retry is `--retry-of` its last dispatch. */
	launchFailed?: boolean;
	/** When `peers.ts open` began retrying (or adopting) this peer's start: it reads as launching until then plus the launch window. */
	retryingAt?: string;
	/** `current` (the main session's worktree, or the checkout of `repo`) or the child worktree's name. */
	worktree: string;
	/** The project repo whose checkout the peer works in, when it is not the opener's repo (then `worktree` is `current`); absent: the opener's repo. */
	repo?: string;
	mode: PeerMode;
	/** The session id of the main session that opened it. */
	openedBy: string;
	openedAt: string;
	trace: string;
	state: PeerState;
	/** The Claude sessions linked to it, in order (a follow-up Orca cannot resume adds one). */
	sessionIds: string[];
	/** The worker's terminal handle: the receipt's, then the latest linked session's `$ORCA_TERMINAL_HANDLE`. */
	terminal?: string;
	/** The latest linked session's `$ORCA_AGENT_PANE`. */
	pane?: string;
	/** Each linked session's transcript, as its hook input named it. */
	transcriptPaths: string[];
	delegate?: PeerDelegate;
}

/** A session that announced itself as a peer (by Orca's task id or its terminal) before any peer's receipt matched it. */
export interface PeerLink {
	sessionId: string;
	/** Orca's `Your task ID is: task_…` line from its first prompt. */
	orcaTask?: string;
	terminal?: string;
	pane?: string;
	transcriptPath?: string;
	at: string;
}

/**
 * .runtime/sessions.json: root plan id -> its plan session, project id -> the project's main session, and the session ids recognised as
 * dispatched workers (never reminded). One session holds one role: it is in `plans` or in `projects`, once.
 */
export interface SessionRegistry {
	plans: Record<string, MainSessionEntry>;
	projects: Record<string, MainSessionEntry>;
	workers: string[];
}

/** Whose main session an entry is: a plan's (its plan session) or a project's. */
export interface MainSessionOwner {
	kind: 'plan' | 'project';
	id: string;
}

/** mainSessionFor(): the session that handles a plan, and whose entry it is. */
export interface ResolvedMainSession {
	owner: MainSessionOwner;
	entry: MainSessionEntry;
}

/** How mainSessionFor finds a plan's root plan and that root plan's project ('' for none), each replaceable in tests. */
export interface OwnerLookup {
	rootOf: (plan: string) => string;
	projectOf: (rootPlan: string) => string;
}

/** From the transcript's last change: alive (within STALE_AFTER_MS), stale, or unknown (no transcript found). */
export type SessionState = 'alive' | 'stale' | 'unknown';

/**
 * Why `--register-main` was refused. other-role: the session is a project's main session and asks to be a plan session, or the other way round.
 * peer: the session is a task peer, or a plan session peer asking for another owner than its plan. has-peers: a --force move would leave an
 * owner whose peers still have work left.
 */
export type RegistrationRefusal = 'no-session' | 'already-main' | 'other-role' | 'alive' | 'peer' | 'has-peers';

/** What `--register-main` decided: the new registry (and whether a stale session was taken over), or the refusal. */
export type RegistrationResult = { ok: true; takeover: boolean; registry: SessionRegistry } | (Failure & { code: RegistrationRefusal });

/** What mainSessionLiveness reads, each replaceable in tests: a session's last activity in ms (null when unknown), and whether a pid runs. */
export interface LivenessProbe {
	now?: number;
	lastActivityOf?: (sessionId: string) => number | null;
	hostRunning?: (pid: number) => boolean;
	/** Whether a terminal `claude` holds this session id now (an idle terminal session that still runs). */
	sessionHeld?: (sessionId: string) => boolean;
}

/** Who registers: a terminal session (the default), or a chat host with its own pid. */
export type RegistrationEngine = { engine?: 'terminal'; hostPid?: undefined } | { engine: 'chat'; hostPid: number };

/** What every registration takes, whoever it is for. `lastActivityOf` gives a session's last activity in ms (null when unknown). */
export type RegistrationBase = RegistrationEngine & {
	registry: SessionRegistry;
	sessionId: string | undefined;
	terminal?: string | null;
	pane?: string | null;
	tmux?: TmuxPane | null;
	herdr?: HerdrPane | null;
	cwd?: string | null;
	/** Take over a live session's plan or project, or move this session from the plan or project it is main of. */
	force?: boolean;
	now?: number;
	lastActivityOf: (sessionId: string) => number | null;
	hostRunning?: (pid: number) => boolean;
	/**
	 * Whether a peer of an owner this session would leave (a --force move) still has work left (domain/peer-state.ts peerCounts, given plan.json).
	 * Without it every such peer counts, so a move never drops one that may.
	 */
	peerCounts?: (peer: PeerEntry) => boolean;
};

/** planRegistration's input: a plan session. `project` is the plan's project, recorded on the entry. */
export type RegistrationRequest = RegistrationBase & {
	planId: string;
	project?: string | null;
};

/** projectRegistration's input: a project's main session. */
export type ProjectRegistrationRequest = RegistrationBase & {
	projectId: string;
};

// --- Orca orchestration (packages/core/src/integrations/orca-orchestration.ts) -------------------------------------------

/** Where a worker runs: the main session's worktree, a new child worktree Orca creates (with the repo's setup), or the checkout of another repo of the project. */
/** `terminal`: the worker is an agent already running in that terminal (`peers.ts delegate`), kept open when it finishes. */
export type OrcaWorktree = { kind: 'current' } | { kind: 'new-child'; name: string } | { kind: 'path'; path: string } | { kind: 'terminal'; terminal: string };

/** The only `orca orchestration` commands the dashboard runs. Every id is checked against its pattern before it reaches an argv. */
export type OrchestrationCommand =
	| { command: 'run-create'; objective: string }
	| { command: 'worker-start'; run: string; taskTitle: string; spec: string; worktree: OrcaWorktree; timeoutMs: number; retryRequest?: string; retryOf?: string }
	| { command: 'worker-list'; run: string; cursor?: string }
	| { command: 'worker-show'; dispatch: string; full?: boolean }
	| { command: 'task-list'; run: string }
	| { command: 'worker-release'; dispatch: string };

export type OrchestrationCommandName = OrchestrationCommand['command'];

/** One `orca` process: its exit code (null when it was killed), its output, and its stdout read as JSON (null when it is not). */
export interface OrcaCall {
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	json: unknown;
}

/**
 * What a `worker-start` receipt says. started: the worker is up, or typed in and not yet seen starting (`unobserved`, Orca's exit 0, which counts
 * as launched); unknown: it may have started, so the only retry is `--retry-request <requestId>`; not-sent: Orca refused before running it;
 * failed: it did not start, so the only retry is `--retry-of <dispatchId>`.
 */
export type WorkerStartOutcome =
	| { outcome: 'started'; dispatchId: string; taskId?: string; runId?: string; terminal?: string; mode: PeerMode; unobserved: boolean }
	| { outcome: 'unknown'; requestId?: string; dispatchId?: string; error: string }
	| { outcome: 'not-sent'; error: string }
	| { outcome: 'failed'; dispatchId?: string; error: string };

/** Whether a worker waits on a prompt only a human can answer. unknown: Orca did not look (an absent field), never "not waiting". */
export type WorkerWait = 'waiting' | 'not-waiting' | 'unknown';

/** One worker as `worker-list` or `worker-show` reports it; Orca's own words for its states, each checked to be a short word. */
export interface WorkerObservation {
	dispatchId: string;
	taskId?: string;
	runId?: string;
	/** Orca's dispatch state: ready, succeeded, failed, outcome_unknown, ... */
	state?: string;
	/** live, exited, lost, unverifiable, ... */
	liveness?: string;
	terminal?: string;
	/** active, reclaimable, retained, release_pending, release_unknown, released. */
	terminalState?: string;
	/** The dispatch this one continues (`send` to a finished worker); only the full view says, and null there means none. */
	followUpOf?: string | null;
	/** The worker's worktree folder; only the full view says. */
	worktreePath?: string;
	waiting: WorkerWait;
}

/** One Orca task of a Run, as `task-list` reports it. */
export interface OrcaTaskRow {
	id: string;
	status: string;
	title: string;
}

// --- the daemon ----------------------------------------------------------------------------------------------------------

/** How the dashboard reaches the main session's terminal: auto = Orca first, then tmux, then herdr. */
export type TransportMode = 'auto' | 'orca' | 'tmux' | 'herdr';

/** .runtime/daemon.json: the server a hook or the CLI started. */
export interface DaemonInfo {
	pid: number;
	port: number;
	/** 'hook' (SessionStart) or 'cli'. */
	startedBy: string;
	transport: TransportMode;
	startedAt: string;
	/** The machine server's only: the random nonce it was started with (its network view is on only for this pid and this nonce). */
	nonce?: string;
}

/**
 * A dashboard's own switches on the machine server (plan j-one-port, D7): what each DASHBOARD_* variable says for a server of one data folder.
 * An absent one is the variable's default.
 */
export interface DashboardSwitches {
	headless?: 'on' | 'off';
	chat?: 'on' | 'off';
	nudge?: 'on' | 'off';
	sessionStart?: 'on' | 'off';
	/** An absolute path to the `claude` the chat engine runs. */
	claudeBin?: string;
	peerPollMs?: number;
}

/** .runtime/daemon-settings.json, read with defaults filled in. */
export interface DaemonSettings {
	autoNudge: boolean;
	openBrowser: boolean;
	transport: TransportMode;
	switches: DashboardSwitches;
}

/** ensureRunning(): whether it started a server (false when one already answered), its pid (null or undefined when unknown) and port. */
export interface DaemonStart {
	started: boolean;
	pid: number | null | undefined;
	port: number;
}

/** The names `daemon.ts set` takes. */
export type SettingName = 'auto-nudge' | 'open-browser' | 'transport' | 'headless' | 'chat' | 'nudge' | 'session-start' | 'claude-bin' | 'peer-poll-ms';

// --- terminal transports -------------------------------------------------------------------------------------------------

/** The outcome of one external command (orca, tmux, herdr). Only `ok` and `stdout` are read here; a runner may add more. */
export interface CommandResult {
	ok: boolean;
	stdout: string;
	stderr?: string;
	error?: string;
}

/** Runs the transport's program with these arguments (no shell). */
export type RunCommand = (args: string[]) => Promise<CommandResult>;

export type TransportName = 'orca' | 'tmux' | 'herdr';

/**
 * The keys the chat may press (specs/core/routes-and-security.md, "Type into a terminal session"). Never Shift+Tab, 0, another Ctrl key or free text.
 * Stop and Esc go at any time; the rest only against the screen the page showed.
 */
export type KeyName = 'interrupt' | 'escape' | 'enter' | 'up' | 'down' | 'left' | 'right' | 'space' | 'tab' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

/** A tmux pane resolved for sending: its target and socket ('' for the default server). */
export interface TmuxTarget {
	name: string;
	socket: string;
}

/** What a transport types into: an Orca terminal handle, a tmux pane, or a herdr pane id. */
export type TerminalTarget = string | TmuxTarget;

/** The registry fields a transport reads to find the terminal. Each is checked against a strict pattern before use. */
export type TerminalLookup = Partial<Pick<MainSessionEntry, 'sessionId' | 'terminal' | 'pane' | 'tmux' | 'herdr'>>;

/**
 * One way to reach a terminal. `resolve` finds the target for a registry entry; the other methods act on that target.
 * The methods are written as methods on purpose: their parameters are then checked bivariantly, so a transport for one target type
 * (TerminalTransport<TmuxTarget>) is also a TerminalTransport<TerminalTarget>. That is safe because a target only ever goes back to the
 * transport whose `resolve` produced it (createTransports returns them as a pair).
 */
export interface TerminalTransport<Target extends TerminalTarget = TerminalTarget> {
	readonly name: TransportName;
	/** Narrow the result with `'error' in result`. */
	resolve(entry: TerminalLookup): Promise<{ target: Target } | { error: string }>;
	/** Types the text, then Enter. */
	send(target: Target, text: string): Promise<CommandResult>;
	/** Types the text and leaves it in the input box: no Enter submits it. */
	type(target: Target, text: string): Promise<CommandResult>;
	enter(target: Target): Promise<CommandResult>;
	/** A name missing from the transport's key table is refused (`ok: false`, nothing run), never pressed as Enter. */
	key(target: Target, name: KeyName): Promise<CommandResult>;
	/** The last screen lines, cleaned of escape codes; null when the screen could not be read. */
	screen(target: Target, limit?: number): Promise<ScreenLines | null>;
}

/**
 * The lines of a terminal's screen. `unrendered` marks the terminal's raw accumulated output, given where no screen could be drawn (Orca): it is
 * shown to the user, but it says nothing of an input box, so it is never read for one. `draft` is the unsent text the terminal reports beside it.
 */
export type ScreenLines = string[] & { unrendered?: { draft: string } };

/**
 * createTransports().resolve(): the transport that reached the session's terminal with its target, or every reason none could.
 * Narrow it with `'error' in result` (a success has no `error` key).
 */
export type ResolvedTerminal = { transport: TerminalTransport; target: TerminalTarget } | { error: string };

/** createTransports(): one transport per kind (a missing one is skipped) and the mode that picks among them. */
export interface TransportSet {
	orca?: TerminalTransport<string>;
	tmux?: TerminalTransport<TmuxTarget>;
	herdr?: TerminalTransport<string>;
	mode?: TransportMode;
}

export interface Transports {
	mode: TransportMode;
	resolve(entry: TerminalLookup | null | undefined): Promise<ResolvedTerminal>;
}
