// `pending.ts add question` and `add review --merged`: the part that lets autopilot answer a card or keep a merge (specs/core/data-and-inbox.md,
// "Autopilot"). It gathers what the pure decisions (apps/cli/src/addons/autopilot/decision.ts) need from disk and git, then runs the check, the archive
// and the take under one lock. Returns data only: pending.ts words everything the session reads.

import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { WAIT_RULES, autopilotDecision, autopilotMergeDecision, autopilotRecordDecision, autopilotTicketDecision, autopilotVerifyDecision, failingKey } from './decision.ts';
import type { AutopilotDecision, AutopilotTaskKind, MergeFacts, WaitRuleId, WaitVerdict } from './decision.ts';
import { dataDir, projectOfScope } from '@agent-planner/core/storage/locations.ts';
import { ASK_TRANSFORM_KIND, autopilotState, readAutopilotSwitch, recordTake, withAutopilotLock } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';
import { improvementState } from '@agent-planner/core/domain/improvement-state.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { readFileCapped, errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { PLAN_ID_RE, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { projectExists, projectOf } from '@agent-planner/core/storage/membership.ts';

/** Why a gate left the card for the user: the reason text, the rule id, the verdict that rule starts with and the text that matched (a stop word). */
export interface WaitFacts {
	reason: string;
	rule: WaitRuleId;
	verdict: WaitVerdict;
	matched: string;
}

/** A wait the gate itself caused (it could not write, archive or run), never a rule of the decision. */
const gateError = (reason: string): WaitFacts => ({ reason, rule: 'gate-error', verdict: WAIT_RULES['gate-error'].verdict, matched: '' });
const factsOf = (decision: Extract<AutopilotDecision, { take: false }>): WaitFacts => ({ reason: decision.reason, rule: decision.rule, verdict: decision.verdict, matched: decision.matched });

export type AutopilotGateResult =
	/** No project, or autopilot is off for it: nothing changes and nothing is printed. */
	| { state: 'off' }
	| ({ state: 'wait'; project: string } & WaitFacts)
	| { state: 'took'; project: string; option: string; kind: string }
	/** Only for a dry run: autopilot would take this option. */
	| { state: 'takeable'; project: string; option: string; kind: string };

const GIT_TIMEOUT_MS = 15000;
const READ_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The task of a card as plan.json has it: a verify task is the user's to unlock, an improvement task is the user's until its ticket is approved
 * (then `improvement-approved`: the normal rules), an unreadable plan is unknown. The ticket is read from the pending store beside plan.json.
 */
export function taskKindOf(planDir: string, taskId: string): AutopilotTaskKind {
	if (!taskId || taskId.startsWith('cap:')) return 'none';
	const read = readFileCapped(path.join(planDir, 'plan.json'), READ_MAX_BYTES);
	if (read.status !== 'read') return 'unknown';
	try {
		const plan = JSON.parse(read.text) as { tasks?: readonly { id?: unknown; kind?: unknown; verify?: unknown; improvement?: { ticket?: unknown } | null }[] | null };
		const task = (plan.tasks ?? []).find((entry) => entry.id === taskId);
		if (!task) return 'unknown';
		if (task.kind === 'improvement' || task.improvement) return ticketApproved(planDir, task.improvement?.ticket) ? 'improvement-approved' : 'improvement';
		if (task.kind === 'verify' || task.verify) return 'verify';
		if (task.kind === 'outward') return 'outward';
		return 'plain';
	} catch {
		return 'unknown';
	}
}

/** Whether the user approved the ticket of an improvement task; an unreadable ticket is not approved. */
function ticketApproved(dir: string, ticketId: unknown): boolean {
	if (typeof ticketId !== 'string' || !ticketId) return false;
	try {
		return improvementState(createPendingStore({ root: dir, useDb: false }).readItem(ticketId)) === 'approved';
	} catch {
		return false;
	}
}

function git(repoRoot: string, args: readonly string[]): string | null {
	// Fixed arguments, no fsmonitor and no hooks: a repo's own config must not run a program for a read.
	const run = spawnSync('git', ['-C', repoRoot, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { timeout: GIT_TIMEOUT_MS, maxBuffer: READ_MAX_BYTES, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
	return run.status === 0 ? run.stdout : null;
}

/** Lines of a JSON-lines file that are records of the history that mean a result: a task finished (`to` done) or a verify result. */
function evidenceCount(historyPath: string): number {
	const read = readFileCapped(historyPath, READ_MAX_BYTES, { part: 'tail' });
	if (read.status !== 'read') return 0;
	let count = 0;
	for (const line of read.text.split('\n')) {
		if (!line.includes('done') && !line.includes('verify')) continue;
		try {
			const record = JSON.parse(line) as { to?: unknown; kind?: unknown; action?: unknown } | null;
			if (record?.to === 'done' || String(record?.kind ?? '').includes('verify') || String(record?.action ?? '').includes('verify')) count += 1;
		} catch {
			// a half-written line
		}
	}
	return count;
}

function lineCount(file: string): number {
	if (!existsSync(file)) return 0;
	const read = readFileCapped(file, READ_MAX_BYTES, { part: 'tail' });
	return read.status === 'read' ? read.text.split('\n').filter((line) => line.trim()).length : 0;
}

/**
 * The progress fingerprint: the card's repo HEAD, a hash of its `git status --porcelain`, how many result records the plan's history holds and how many
 * comments the plan has. Null when git cannot be read (then autopilot waits). Two cards about the same work with the same fingerprint mean the session has
 * not moved since the last take.
 */
export function progressFingerprint({ repoFolder, historyPath, commentsPath }: { repoFolder: string | null; historyPath: string; commentsPath: string }): string | null {
	if (!repoFolder) return null;
	const head = git(repoFolder, ['rev-parse', 'HEAD'])?.trim();
	const status = git(repoFolder, ['status', '--porcelain']);
	if (!head || status === null) return null;
	return `${head}:${createHash('sha256').update(status).digest('hex').slice(0, 16)}:${evidenceCount(historyPath)}:${lineCount(commentsPath)}`;
}

export interface AutopilotGateInput {
	dataBase: string;
	stateDir: string;
	planId: string;
	planDir: string;
	commentsPath: string;
	/** The project root: a plan's history file named in plan-meta.json is relative to it. */
	repoRoot: string;
	/** The folder of the card's repo (null when it is no longer a checkout). */
	repoFolder: string | null;
	itemId: string;
	title: string;
	body: string;
	kind: string | undefined;
	task: string;
	/** `--failing`: the check still failing ('none' when none is). Required for a cap card; the same one twice is a loop. */
	failing?: string;
	now: Date;
	/** Archives the card as taken (outcome autopilot); the gate calls it once, under the lock, and only for a take. */
	archive: (option: string) => { ok: true } | { ok: false; error: string };
}

/** The runtime state folder (DASHBOARD_HOOK_STATE_DIR, else `.runtime/` in the data folder), not created: a card that autopilot is off for leaves nothing behind. */
export function autopilotStateFolder(env: NodeJS.ProcessEnv = process.env): string {
	return env.DASHBOARD_HOOK_STATE_DIR || path.join(dataDir(env), '.runtime');
}

/**
 * The project whose switch covers a scope: a plan's project, or the project itself for its own items and tasks (`project:<id>`, what
 * `--project <id>` points a CLI at). '' for a project-less plan, the global scope, an unknown project or a data folder that cannot be read.
 */
export function projectOfPlan(dataBase: string, planId: string): string {
	const scoped = projectOfScope(planId);
	if (scoped) return projectExists(dataBase, scoped) ? scoped : '';
	if (!PLAN_ID_RE.test(planId)) return '';
	try {
		return projectOf(dataBase, planId);
	} catch {
		return '';
	}
}

/** The project whose switch may act for this caller: none for a delegated session, so autopilot takes nothing for one and its cards wait for the user. */
function takingProject(dataBase: string, stateDir: string, planId: string): string {
	return delegateRefusal('is answered by autopilot', { runtime: stateDir }) ? '' : projectOfPlan(dataBase, planId);
}

/** The `plan` a take records: the plan id, or for a project's own items the project id (what the hooks and plan.ts look the takes up by). */
export const takePlanOf = (planId: string): string => projectOfScope(planId) || planId;

/** What every take needs: where the card is, and the parts of the take the gate does not decide. */
interface TakeScope {
	dataBase: string;
	stateDir: string;
	planId: string;
	planDir: string;
	commentsPath: string;
	repoRoot: string;
	repoFolder: string | null;
	itemId: string;
	task: string;
	now: Date;
	/** Decide only: a card autopilot could take comes back as `takeable` and nothing is recorded or archived (`pending.ts autopilot-check`). */
	dryRun?: boolean;
}

/**
 * Reads the switch, decides under the project's lock (re-reading the switch there), and for a take writes it down before archiving the card.
 * Never throws: any failure is a wait. `decide` gets the takes of this switch-on and the progress fingerprint.
 */
function takeUnderLock(
	scope: TakeScope,
	decide: (takes: readonly AutopilotTake[], progress: string | null) => AutopilotDecision,
	archive: (option: string) => { ok: true } | { ok: false; error: string },
	extra: Partial<AutopilotTake> = {},
): AutopilotGateResult {
	const project = takingProject(scope.dataBase, scope.stateDir, scope.planId);
	if (!project) return { state: 'off' };
	const at = scope.now.getTime();
	if (!autopilotState({ stateDir: scope.stateDir, dataDir: scope.dataBase, projectId: project, now: at }).on) return { state: 'off' };
	try {
		const meta = readPlanMeta(scope.planDir);
		const historyPath = meta.historyFile ? path.join(scope.repoRoot, meta.historyFile) : path.join(scope.planDir, 'history.jsonl');
		const progress = progressFingerprint({ repoFolder: scope.repoFolder, historyPath, commentsPath: scope.commentsPath });
		return withAutopilotLock(scope.stateDir, project, (): AutopilotGateResult => {
			// Read again under the lock: a take or a switch-off since the first read counts.
			const state = autopilotState({ stateDir: scope.stateDir, dataDir: scope.dataBase, projectId: project, now: at });
			if (!state.on) return { state: 'off' };
			const decision = decide(state.file.takes, progress);
			if (!decision.take) return { state: 'wait', project, ...factsOf(decision) };
			if (scope.dryRun) return { state: 'takeable', project, option: decision.option, kind: decision.kind };
			// The take is written first: a card that could not be archived then still counts against the caps and the loop rule (fail closed).
			const recorded = recordTake(
				scope.stateDir,
				project,
				{ item: scope.itemId, plan: takePlanOf(scope.planId), task: scope.task, kind: decision.kind, option: decision.option, optionsHash: decision.optionsHash, progress: progress ?? '', at: scope.now.toISOString(), ...extra },
				{ held: true },
			);
			if (!recorded) return { state: 'wait', project, ...gateError('the take could not be written down') };
			const archived = archive(decision.option);
			if (!archived.ok) return { state: 'wait', project, ...gateError(`it could not be archived (${archived.error})`) };
			return { state: 'took', project, option: decision.option, kind: decision.kind };
		});
	} catch (err) {
		return { state: 'wait', project, ...gateError(`the check could not run (${errorMessage(err)})`) };
	}
}

/** Whether the user's autopilot switch is on for the project of a scope (read only, as every gate reads it). */
export function autopilotOnForScope(dataBase: string, stateDir: string, planId: string, now: Date = new Date()): boolean {
	const project = takingProject(dataBase, stateDir, planId);
	return project !== '' && autopilotState({ stateDir, dataDir: dataBase, projectId: project, now: now.getTime() }).on;
}

/** Whether an `ask-transform` take of this ask exists, reopened or not (read only): after the user's undo, plain words never transform it again. */
export function askTransformTaken(stateDir: string, dataBase: string, planId: string, item: string): boolean {
	const project = projectOfPlan(dataBase, planId);
	return project !== '' && (readAutopilotSwitch(stateDir, project)?.takes ?? []).some((take) => take.item === item && take.kind === ASK_TRANSFORM_KIND);
}

export interface AskTransformTakeInput {
	dataBase: string;
	stateDir: string;
	planId: string;
	/** The ask's id. */
	item: string;
	/** The plan or project that holds the new task: the take's `plan`, which the reopened gate and the hook lines look it up by. */
	taskPlan: string;
	/** The task the ask became. */
	task: string;
	/** The user's words that asked for it (shortened into the take's option). */
	words: string;
	now: Date;
}

/**
 * Records `ask.ts transform` done on the user's plain words while the switch was on: a take of kind `ask-transform`, so it shows in the trail and the summary
 * and Move back to review (the card is archived with outcome `autopilot`) reopens it. False when the switch is off, has no project, or the ask has a take.
 */
export function recordAskTransformTake(input: AskTransformTakeInput): boolean {
	const project = takingProject(input.dataBase, input.stateDir, input.planId);
	if (!project) return false;
	try {
		return withAutopilotLock(input.stateDir, project, () => {
			if (!autopilotState({ stateDir: input.stateDir, dataDir: input.dataBase, projectId: project, now: input.now.getTime() }).on) return false;
			const option = `turned into task ${input.task}: "${input.words.replace(/\s+/g, ' ').slice(0, 80)}"`;
			const optionsHash = createHash('sha256').update(`ask-transform:${input.item}`).digest('hex');
			return recordTake(input.stateDir, project, { item: input.item, plan: input.taskPlan, task: input.task, kind: ASK_TRANSFORM_KIND, option, optionsHash, progress: '', at: input.now.toISOString() }, { held: true });
		});
	} catch {
		return false;
	}
}

/** The rounds of a plan's cap a cap card is about, before the take (Reopen sets it back); undefined when it cannot be read. */
function capBefore(planDir: string, task: string): number | undefined {
	try {
		const cap = readPlanMeta(planDir).cap;
		return task === 'cap:eval' ? cap.evalRounds : task === 'cap:verify' ? cap.verifyRounds : undefined;
	} catch {
		return undefined;
	}
}

/** Decides a just-written question card and, for a take, archives it and records it. Never throws: any failure is a wait. */
export function runAutopilotGate(input: AutopilotGateInput): AutopilotGateResult {
	const taskKind = taskKindOf(input.planDir, input.task);
	const failing = (input.failing ?? '').trim();
	const before = input.kind === 'cap' ? capBefore(input.planDir, input.task) : undefined;
	return takeUnderLock(
		input,
		(takes, progress) => autopilotDecision({ plan: takePlanOf(input.planId), project: projectOfPlan(input.dataBase, input.planId), title: input.title, body: input.body, kind: input.kind, task: input.task, taskKind, failing, progress, takes }),
		input.archive,
		{ ...(failing ? { failing } : {}), ...(before !== undefined ? { capBefore: before } : {}) },
	);
}

export interface AutopilotRecordGateInput extends TakeScope {
	title: string;
	body: string;
	kind: string | undefined;
	/** Archives the review card as kept by autopilot; called once, under the lock, and only for a take. */
	archive: (option: string) => { ok: true } | { ok: false; error: string };
}

/** Decides a just-written review card (not `--merged`): kept as a record, or waiting as always. Never throws. */
export function runAutopilotRecordGate(input: AutopilotRecordGateInput): AutopilotGateResult {
	return takeUnderLock(input, () => autopilotRecordDecision({ project: projectOfPlan(input.dataBase, input.planId), title: input.title, body: input.body, kind: input.kind }), input.archive);
}

export interface AutopilotTicketGateInput extends TakeScope {
	title: string;
	body: string;
	archive: (option: string) => { ok: true } | { ok: false; error: string };
}

/** Decides an improvement ticket still waiting for the user (`improve.ts approve` from the project's main session): approved, or waiting. */
export function runAutopilotTicketGate(input: AutopilotTicketGateInput): AutopilotGateResult {
	return takeUnderLock(input, (takes) => autopilotTicketDecision({ project: projectOfPlan(input.dataBase, input.planId), plan: takePlanOf(input.planId), ticket: input.itemId, title: input.title, body: input.body, takes }), input.archive);
}

export interface AutopilotVerifyGateInput extends TakeScope {
	stopReason: string;
	failing: readonly string[];
	previousFailing: readonly string[];
	archive: (option: string) => { ok: true } | { ok: false; error: string };
}

/** Decides a stopped verify task's question still in Pending review (`plan.ts verify --rounds +1`): unlocked for one more round, or waiting. */
export function runAutopilotVerifyGate(input: AutopilotVerifyGateInput): AutopilotGateResult {
	return takeUnderLock(
		input,
		(takes) => autopilotVerifyDecision({ project: projectOfPlan(input.dataBase, input.planId), plan: takePlanOf(input.planId), card: input.task, stopReason: input.stopReason, failing: input.failing, previousFailing: input.previousFailing, takes }),
		input.archive,
		failingKey(input.failing) ? { failing: failingKey(input.failing) } : {},
	);
}

/** Whether a commit object carries a signature (an ssh or gpg `gpgsig` header). Verifying it needs the user's allowed-signers setup, so presence is what is read. */
function isSigned(repoFolder: string, sha: string): boolean {
	const object = git(repoFolder, ['cat-file', 'commit', sha]);
	if (object === null) return false;
	const header = object.split('\n\n')[0] ?? '';
	return /^gpgsig(-sha256)? /m.test(header);
}

/** What git says about a merge commit in the card's repo, or null when any read fails. Fixed arguments only; the sha was checked as 40 hex first. */
export function mergeFacts(repoFolder: string | null, sha: string): MergeFacts | null {
	if (!repoFolder || !/^[0-9a-f]{40}$/.test(sha)) return null;
	const parentsLine = git(repoFolder, ['rev-list', '--parents', '-n', '1', sha])?.trim();
	if (!parentsLine) return null;
	const parents = parentsLine.split(' ').slice(1);
	if (parents.length !== 2) return { parents: parents.length, onMain: false, unsigned: [], cleanMerge: false };
	const onMain = spawnSync('git', ['-C', repoFolder, '-c', 'core.fsmonitor=false', 'merge-base', '--is-ancestor', sha, 'refs/heads/main'], { timeout: GIT_TIMEOUT_MS, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).status === 0;
	const brought = git(repoFolder, ['rev-list', `${parents[0]}..${sha}`]);
	if (brought === null) return null;
	const unsigned = brought.split('\n').filter(Boolean).filter((commit) => !isSigned(repoFolder, commit));
	const tree = git(repoFolder, ['rev-parse', `${sha}^{tree}`])?.trim();
	const remerged = git(repoFolder, ['merge-tree', '--write-tree', `${parents[0]}`, `${parents[1]}`])?.split('\n')[0]?.trim();
	return { parents: 2, onMain, unsigned, cleanMerge: Boolean(tree) && tree === remerged };
}

export interface AutopilotMergeGateInput extends Omit<TakeScope, 'dryRun'> {
	title: string;
	body: string;
	commit: string;
	/** Archives the review card as merged by autopilot; called once, under the lock, and only when the merge is kept. */
	archive: () => { ok: true } | { ok: false; error: string };
}

export type AutopilotMergeGateResult = { state: 'off' } | ({ state: 'wait'; project: string } & WaitFacts) | { state: 'kept'; project: string };

/** Decides a just-written `review --merged <commit>` card: kept (recorded as a merge take and archived) or waiting for the user. Never throws. */
export function runAutopilotMergeGate(input: AutopilotMergeGateInput): AutopilotMergeGateResult {
	const project = takingProject(input.dataBase, input.stateDir, input.planId);
	if (!project) return { state: 'off' };
	const at = input.now.getTime();
	if (!autopilotState({ stateDir: input.stateDir, dataDir: input.dataBase, projectId: project, now: at }).on) return { state: 'off' };
	try {
		const meta = readPlanMeta(input.planDir);
		const historyPath = meta.historyFile ? path.join(input.repoRoot, meta.historyFile) : path.join(input.planDir, 'history.jsonl');
		const progress = progressFingerprint({ repoFolder: input.repoFolder, historyPath, commentsPath: input.commentsPath });
		const taskKind = taskKindOf(input.planDir, input.task);
		const facts = mergeFacts(input.repoFolder, input.commit);
		return withAutopilotLock(input.stateDir, project, (): AutopilotMergeGateResult => {
			const state = autopilotState({ stateDir: input.stateDir, dataDir: input.dataBase, projectId: project, now: at });
			if (!state.on) return { state: 'off' };
			const decision = autopilotMergeDecision({ plan: takePlanOf(input.planId), project, task: input.task, taskKind, title: input.title, body: input.body, commit: input.commit, git: facts, takes: state.file.takes });
			if (!decision.take) return { state: 'wait', project, ...factsOf(decision) };
			const recorded = recordTake(
				input.stateDir,
				project,
				{ item: input.itemId, plan: takePlanOf(input.planId), task: input.task, kind: decision.kind, option: decision.option, optionsHash: decision.optionsHash, progress: progress ?? '', at: input.now.toISOString(), commit: input.commit },
				{ held: true },
			);
			if (!recorded) return { state: 'wait', project, ...gateError('the merge could not be written down') };
			const archived = input.archive();
			if (!archived.ok) return { state: 'wait', project, ...gateError(`it could not be archived (${archived.error})`) };
			return { state: 'kept', project };
		});
	} catch (err) {
		return { state: 'wait', project, ...gateError(`the check could not run (${errorMessage(err)})`) };
	}
}
