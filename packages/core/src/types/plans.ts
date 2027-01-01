// A plan's files (plans/<id>/: plan-meta.json, state.json, plan.json), the paths of its folder, sub plan links and the drift check.
// The on-disk formats are described in specs/core/data-and-inbox.md ("Editing state.json", "Plan") and specs/core/plans-and-sessions.md.

// --- plan-meta.json --------------------------------------------------------------------------------------------------------

/** active: in use; draft: an idea not started; done: finished (a read-only record). */
export type PlanStatus = 'active' | 'draft' | 'done';

/** "<plan>:<task>" taken apart. */
export interface TaskRef {
	plan: string;
	task: string;
}

/** How a parent task's completion treated a sub plan (`closedBy`: ended with it, `keptBy`: left open on purpose), and when. */
export interface SubplanMark extends TaskRef {
	at: string;
}

/** plan-meta.json as readPlanMeta returns it: every field present and validated, '' or null when missing or invalid. */
export interface PlanMeta {
	title: string;
	/** `.agents/plans/<name>.md`, or ''. */
	planFile: string;
	status: PlanStatus;
	/** Project-relative path of plan.ts's history file, or '' for the default inside plans/<id>/. */
	historyFile: string;
	/** Project-relative path of plan.ts's verify log, or '' for the default inside plans/<id>/. */
	verifyLogFile: string;
	/** The plan this one is a sub plan of, or '' for a root plan. */
	parent: string;
	/** The task of `parent` this sub plan hangs off, or ''. */
	parentTask: string;
	closedBy: SubplanMark | null;
	keptBy: SubplanMark | null;
	/**
	 * The project this plan belongs to (projects/<id>/), or ''. Read as stored: a sub plan's own field is ignored and one that names no project
	 * is drift, so ask projectOf (packages/core/src/storage/projects.ts) who the plan belongs to.
	 */
	project: string;
	/** The plan's autonomy cap (plans.ts cap), every field filled with its default. */
	cap: PlanCap;
}

/** What a plan may run on its own before the user is asked (packages/core/src/domain/plan-cap.ts): rounds only, no money or tokens. */
export interface PlanCap {
	/** Harness eval rounds (`harness-eval.ts run --plan`) that run without asking. */
	evalRounds: number;
	/** The round limit a new verify task on the plan starts with. */
	verifyRounds: number;
	/** Eval rounds counted so far. */
	evalRoundsUsed: number;
	/** The answered question items that already raised a reached cap: one answer raises it once. */
	answeredItems: string[];
}

/** plan-meta.json as the writers store it. Any key can be missing (an old or hand-made file). */
export interface PlanMetaFile {
	title?: string;
	status?: PlanStatus;
	planFile?: string;
	historyFile?: string;
	verifyLogFile?: string;
	kind?: 'subplan';
	parent?: string;
	parentTask?: string;
	closedBy?: SubplanMark;
	keptBy?: SubplanMark;
	/** Written only by projects.ts (one writer), and only on a root plan. */
	project?: string;
	/** Written only by plans.ts cap and harness-eval.ts run --plan; each field may be missing (the default applies). */
	cap?: Partial<PlanCap>;
}

/** What updatePlanMeta merges into plan-meta.json: a key set to undefined is removed from the file. */
export type PlanMetaChange = Partial<PlanMetaFile>;

// --- folders -----------------------------------------------------------------------------------------------------------

/** Every path a plan uses, all inside plans/<id>/ (planPaths). */
export interface PlanPaths {
	id: string;
	root: string;
	stateDir: string;
	docsDir: string;
	commentsPath: string;
	pendingRoot: string;
	dbPath: string;
	specsDir: string;
}

/** The global folder (<data folder>/global/), laid out like a plan's folder; its id is GLOBAL_ID. */
export type GlobalPaths = Omit<PlanPaths, 'specsDir'>;

/** createPlan's input. Id, title, plan file and status are validated there (it throws the reason), so they may come from a command line. */
export interface CreatePlanOptions {
	id: string;
	title: string | undefined;
	/** `.agents/plans/<name>.md`, or '' for none. */
	planFile?: string;
	status?: PlanStatus;
	/** Makes the new plan a sub plan of this task. */
	subplanOf?: TaskRef | null;
}

/** What deleting a plan would move (planFootprint): item counts per inbox folder, comment count, total size in bytes. */
export interface PlanFootprint {
	pending: number;
	pickup: number;
	archived: number;
	comments: number;
	bytes: number;
}

/** A plan under plans/_deleted/: the folder name `<id>-<14 digit stamp>`, its id and the stamp. */
export interface DeletedPlan {
	name: string;
	id: string;
	at: string;
}

// --- state.json (the board the dashboard shows; the main session is its only writer) -------------------------------------

/** state.json's own task vocabulary: plan.json's richer statuses collapse onto it. */
export type StateTaskStatus = 'done' | 'running' | 'waiting-user' | 'pending' | 'blocked' | 'draft';

/** Who works a task: a subagent of the main session (also when absent: tasks written before kinds existed), a peer session, or main itself. */
export type AgentKind = 'subagent' | 'peer' | 'main';

export interface StateMeta {
	phase?: string;
	headline?: string;
	runningNow?: string[];
	nextAction?: string;
	updatedAt?: string;
}

export interface StateTask {
	id: string;
	order?: number;
	phase?: string;
	/** Absent on a row plan.ts mirrors from a plan.json task that has no title (a hand-made plan.json). */
	title?: string;
	owner?: string;
	status: StateTaskStatus;
	note?: string;
	/** YYYY-MM: a done task whose note moved to board-archive/ (storage/board-archive.ts). */
	archived?: string;
	updatedAt?: string;
	agent?: string;
	agent_kind?: AgentKind;
}

export type FindingSeverity = 'blocker' | 'info' | 'win';

/** A Key finding. Findings carry no id: comments address them by list index. */
export interface Finding {
	severity: FindingSeverity;
	title: string;
	detail?: string;
}

/** The log kinds specs/core/data-and-inbox.md names. */
export type StateLogKind = 'iteration' | 'decision' | 'event' | 'lesson';

export interface StateLogEntry {
	at: string;
	/** Meant to be a StateLogKind, but `plan.ts log|note` stores the kind given on its command line without checking it. */
	kind: string;
	text: string;
	/** The trace and the session of the `plan.ts log|note` command that wrote it; absent on an entry written by hand. */
	trace?: string;
	session?: string;
}

/** plans/<id>/state.json. */
export interface PlanState {
	meta: StateMeta;
	tasks: StateTask[];
	findings: Finding[];
	log: StateLogEntry[];
}

// --- plan.json (the task manifest plan.ts edits) ---------------------------------------------------------------------------

export type ManifestTaskStatus = 'done' | 'running' | 'needs-rerun' | 'ready' | 'blocked' | 'pending' | 'waiting-user' | 'draft';

// --- verify tasks (a task of kind 'verify': a fresh subagent checks the gates of the tasks it names) ---------------------

/** One gate's result in a round: pass, fail, or unsure (it could not be checked). */
export type GateVerdict = 'pass' | 'fail' | 'unsure';

/**
 * Where a card stands: `open` (waits for its tasks, or for the next round), `running` (a subagent checks it), `passed`, `waiting-user`
 * (it stopped looping and asks the user), `accepted` or `stopped` (the user's answer closed it).
 */
export type VerifyCardState = 'open' | 'running' | 'passed' | 'waiting-user' | 'accepted' | 'stopped';

/** What `plan.ts start <card>` saw, so `plan.ts verify --results` can refuse results about work that changed since. */
export interface VerifySnapshot {
	at: string;
	/** A hash of the card's gate list (its checked tasks' gates, then its own). */
	gates: string;
	/** Each checked task's updatedAt. */
	tasks: Record<string, string>;
	/** The code fingerprint (verify-loop.ts), or null outside a git checkout. */
	code: string | null;
}

/** One recorded round, kept for the loop rules and the question the user gets. */
export interface VerifyRound {
	round: number;
	at: string;
	verdict: GateVerdict;
	failing: string[];
	unsure: string[];
	gates: string;
	code: string | null;
	/** Why the round counts as unsure as a whole (the tree changed while it ran), when it does. */
	note?: string;
}

/** One gate's verdict in the last round of a card. */
export interface VerifyGateResult {
	gate: string;
	verdict: GateVerdict;
	text: string;
}

/** plan.json `verify` on a verify task; only `plan.ts start <card>` and `plan.ts verify` write it. */
export interface VerifyCard {
	/** The tasks it checks (all of them are in depends_on). */
	checks: string[];
	max_rounds: number;
	/** Rounds recorded since the card was created or reset. */
	round: number;
	state: VerifyCardState;
	snapshot?: VerifySnapshot;
	rounds: VerifyRound[];
	/** The last round's verdict per gate with the gate's text, for the task dialog's pills. */
	last_results?: VerifyGateResult[];
	/** The question item it asked the user when it stopped looping. */
	question?: string;
	/** Set by the user's `--rounds` or `--reset` answer: the next round may run on unchanged code (a flaky check, a new allow rule). */
	allow_unchanged?: boolean;
}

/** The user's decision on an improvement's ticket: a click (Approve = move to pickup, Reject = discard) or their words in chat. */
export interface ImprovementDecision {
	verdict: 'approved' | 'rejected';
	/** `autopilot`: taken while the user's autopilot switch was on (specs/core/data-and-inbox.md, "Autopilot: cap, verify, ticket and review"). */
	by: 'click' | 'chat' | 'autopilot';
	/** The user's own words, for a decision given in chat (checked against their prompts by `improve.ts approve|reject`). */
	words?: string;
	at: string;
}

/**
 * plan.json `improvement` on a project task of kind 'improvement': only `improve.ts` writes it, and `task edit` never changes it.
 * The task cannot start or finish until its ticket is approved (specs/addons/improvement.md).
 */
export interface ImprovementTask {
	/** The ticket item (kind `ticket`) in the same project's Review. */
	ticket: string;
	/** The cause in one line; a new proposal with the same cause as an open or rejected one is refused without new evidence. */
	cause: string;
	/** What found it: a plan id, an eval run id or a verify task (`<plan>:<card>`). */
	source: string;
	/** The harness rule tag it is about, when one applies. */
	rule?: string;
	/** The session that proposed it, its trace, and the repo (project root) it ran in. */
	proposedBy: { session: string; trace: string; repo: string };
	decision?: ImprovementDecision;
}

/** One task of plan.json. Only `id` and `status` are always there; plan.ts fills the rest as flags give them. */
export interface ManifestTask {
	id: string;
	status: ManifestTaskStatus;
	title?: string;
	phase?: string;
	wave?: string | null;
	owner?: string;
	depends_on?: string[];
	owned_paths?: string[];
	/** The project repo the task's work is in (a name from project.json's `repos`); `owned_paths` are relative to it. Absent: the home, or a project with no repos. */
	repo?: string;
	acceptance_gates?: string[];
	outcome?: string;
	evidence?: string;
	spec_file?: string;
	verified_by_coordinator?: boolean;
	/** A task a verify task checked: "<card> round <n>", set when a round passes every gate, cleared when the task leaves done. */
	verified_by?: string;
	agent?: string;
	agent_kind?: AgentKind;
	agent_since?: string;
	updatedAt?: string;
	/** YYYY-MM: a done task kept here as a short row, its outcome, evidence and gates in board-archive/<month>.json (storage/board-archive.ts). */
	archived?: string;
	/** A wildcard task (stored once in <plans>/wildcard-tasks.json) instead of one of this plan's own. */
	scope?: 'wildcard';
	/** A wildcard task only: the plans it shows in ("*" for all). */
	applies_to?: string[];
	/** A verify task: only `plan.ts start` and `plan.ts verify` change its status. An improvement: a project task `improve.ts propose` made. */
	kind?: 'verify' | 'improvement';
	verify?: VerifyCard;
	improvement?: ImprovementTask;
}

/** plans/<id>/plan.json. */
export interface PlanManifest {
	/** `.agents/plans/<name>.md`, when the plan has a markdown document. */
	planFile?: string;
	tasks: ManifestTask[];
}

// --- sub plans -----------------------------------------------------------------------------------------------------------

/** The task counts the plan card shows (state.json, drafts apart). */
export interface PlanProgress {
	total: number;
	done: number;
	running: number;
}

/** One sub plan as subplansOf lists it under its parent task. */
export interface SubplanSummary extends PlanProgress {
	id: string;
	title: string;
	status: PlanStatus;
	closedBy: SubplanMark | null;
	keptBy: SubplanMark | null;
}

/** subplansOf(): parent task id -> its sub plan. */
export type SubplansByTask = Map<string, SubplanSummary>;

/** A sub plan's link with the root plan that owns its main session (describeLink). */
export interface SubplanLink extends TaskRef {
	root: string;
}

/** What finishing a task does with its unfinished sub plan: --close-subplan or --keep-subplan. */
export type SubplanChoice = 'close' | 'keep';

/** One sub plan subplanEffects decided to close or keep, by its parent task. */
export interface SubplanDecision {
	task: string;
	sub: string;
}

/** subplanEffects(): the sub plans to end with their task, the ones left open on purpose, and why the edit must be refused. */
export interface SubplanEffects {
	errors: string[];
	close: SubplanDecision[];
	keep: SubplanDecision[];
}

// --- drift (board vs real work) ------------------------------------------------------------------------------------------

export type DriftKind = 'active-not-running' | 'agent-quiet' | 'stale-running' | 'subplan-finished' | 'subplan-open' | 'project-unknown' | 'project-on-subplan' | 'peer-finished' | 'waiting-no-card';

/** One mismatch between the board and the work, with the exact command that fixes it. */
export interface DriftFinding {
	kind: DriftKind;
	/** The task it is about; '' for a finding about the plan itself (its project field). */
	task: string;
	text: string;
	fix: string;
}

/** A subagent of the main session, read from its transcript folder. `lastActivityAt` is in ms. */
export interface Subagent {
	id: string;
	name: string;
	description: string;
	lastActivityAt: number;
}
