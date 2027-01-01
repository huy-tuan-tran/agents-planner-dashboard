#!/usr/bin/env bun
// The main session's CLI for a plan's task manifest (plan.json, in the plan's own folder), so a restarted session can rebuild its picture of
// the plan from disk alone. plan.json is the source of truth for task state; this CLI is the only writer (no HTTP route does this).
//
//   bun $AGENT_PLANNER_HOME/apps/cli/plan.ts --plan <id> status | drift | rework | ready | spec <id> | show <id> | tasks [...]
//   (status, tasks, show, spec) --dashboard <name>: read another dashboard on the machine's list instead (src/dashboard-flag.ts; refused on a command that changes something)
//   bun $AGENT_PLANNER_HOME/apps/cli/plan.ts --plan <id> set <id>... <status> '<evidence>' --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/plan.ts --plan <id> start <id>... [--agent <agent id|name> | --peer <session id> | --main] ['<note>'] --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/plan.ts --plan <id> finish <id>... '<evidence>' --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/plan.ts --plan <id> log '<kind>' '<text>' --trace <id|new>
//   bun $AGENT_PLANNER_HOME/apps/cli/plan.ts --plan <id> task add|edit|split|remove|rename|move ... | apply <file.json> | markers init|sync
//   bun $AGENT_PLANNER_HOME/apps/cli/plan.ts --project <id> task add|edit|remove | start | finish | set | status | tasks | show | log | drift   (tasks on the project itself; drift also covers every plan in the project)
//   bun $AGENT_PLANNER_HOME/apps/cli/plan.ts --plan <id> verify <card> --results <file.json> | --accept|--stop '<why>' --item <q> | --rounds +N --item <q> | --reset --item <q>
//
// A verify task (task add --verify <task ids>) is the one task whose status `set`, `finish`, `task edit` and `apply` never change: a fresh
// subagent checks it (`start <card> --agent <name>`, brief from `spec <card>`), `verify --results` records the round, and only the user's
// answer to the question a looping card asks closes or reopens it (packages/core/src/domain/verify-cards.ts).
//
// `set` and `log` touch several places in one call: plan.json, an append-only history line (plans/<id>/history.jsonl, or the project file named
// by historyFile in plan-meta.json), the mirrored row in state.json (so the Task board stays correct), the plan markdown's task table row (if
// one exists for that id) plus one Progress Log line, and the verify log (plans/<id>/verify-log.md or verifyLogFile) / state.json log
// respectively. `set` also regenerates the plan's docs/plan-status.md, which the dashboard serves through its docs channel.
//
// `done` is meant to be set only by the main session, never by a dispatched subagent (subagents report back in their final message and the main
// session runs `set` for them). The CLI cannot check who calls it: it is a process rule (specs/core/plans-and-sessions.md).
//
// Env: DASHBOARD_ROOT overrides this folder, DASHBOARD_COMMENTS_PATH overrides
// the comments file (both used by the tests).

import './src/dashboard-flag.ts';
import { activeCommentsPath, activePlanDir, activePlanId, activeProjectId, activeRepoRoot } from './src/plan-arg.ts';
import { improvementGateRefusals, improvementStartLines, reopenedCardsOf, reopenedGateRefusals, runAutopilotVerifyGate, ticketLookup } from './src/addons/installed.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { handedOverLine, takenReason } from '@agent-planner/core/domain/autopilot-wait.ts';
import { type CardAnswer, type CardGate, answerRefusal, cardBrief, cardGates, checkResults, gatesHash, isVerifyCard, recordRound, stopBeforeStart, stopQuestionBody, verifiedByLabel } from '@agent-planner/core/domain/verify-cards.ts';
import { docsHomeOf } from '@agent-planner/core/storage/doc-store.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { repoPath, resolveRepoFlag } from '@agent-planner/core/storage/project-repos.ts';
import { projectOf } from '@agent-planner/core/storage/projects.ts';
import { projectDocLines } from '@agent-planner/core/domain/project-doc-lines.ts';
import { repeatedGateLine, repeatedGates } from '@agent-planner/core/domain/verify-board.ts';
import { MAX_VERIFY_ROUNDS } from '@agent-planner/core/domain/verify-cards.ts';
import { codeFingerprint } from './src/verify-fingerprint.ts';
import { answerConsumed, answeredQuestion, claimAnswer } from './src/plan-cap-io.ts';
import { REWORK_OP, lastReworkAt, reworkLines, reworkOf } from './src/plan-rework.ts';
import { readLogText } from '@agent-planner/core/storage/log-roll.ts';
import { applyBoardArchive, boardPlanFor } from '@agent-planner/core/storage/archive.ts';
import { hydrateTask, shortState, shortTask } from '@agent-planner/core/storage/board-archive.ts';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { namesSecret } from '@agent-planner/core/domain/secret-names.ts';
import path from 'node:path';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { errorMessage, withFileLock, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { jsonObject, objectFields } from '@agent-planner/core/storage/json-fields.ts';
import type { AgentKind, ManifestTask, PlanManifest, SubplanChoice, SubplanEffects, SubplanSummary, SubplansByTask, VerifyCard } from '@agent-planner/core/types/plans.ts';
import { type EditResult, type OpView, type PlanOp, type TaskFields, PlanEditError, applyOps, initPhaseMarkers, jsonCopy, lineDiff, mirrorState, mirrorWildcardRows, regenerateMarkedTables } from './src/plan-edit.ts';
import { copySpecFiles, describeSpecCopy, importSpecPaths } from './src/spec-import.ts';
import { type TaskList, type TaskMatch, type Workspace, WILDCARD_PHASE, WILDCARD_PLAN, appliesTo, candidates, crossCycles, expandSelector, globToRegExp, isGlob, loadWildcards, loadWorkspace, parseRef, planIds, saveWildcards, validateScopeRefs } from './src/plan-scope.ts';
import { dataDir, projectScope } from '@agent-planner/core/storage/locations.ts';
import { extraPlanDir, planFileRel, planPaths, readPlanMeta, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { SESSION_ID_RE } from '@agent-planner/core/storage/sessions.ts';
import { subplanEffects, subplansOf } from '@agent-planner/core/storage/subplans.ts';
import { type CallerIds, requireCaller } from './src/cli-caller.ts';
import { teardownScope } from './src/worktree-run.ts';
import { unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import { worktreeDriftLines } from '@agent-planner/core/domain/worktree-line.ts';
import { underAskRefusal } from './src/ask-guard.ts';
import { driftLines, loadDrift, loadProjectDrift } from '@agent-planner/core/domain/plan-drift.ts';
import { appendTraceEvent, checkFollowUp, parseCaller, waitingPickupTraces } from '@agent-planner/core/domain/trace.ts';
import { historyText } from '@agent-planner/core/domain/plan-rework.ts';
import {
	type StateFile,
	STATUS_VALUES,
	appendHistory,
	appendProgressLogLine,
	appendVerifyLogRow,
	computeReady,
	LOG_KINDS,
	findTask,
	isLogKind,
	isManifestStatus,
	loadPlan,
	loadState,
	saveState,
	savePlan,
	summarize,
	syncStateTask,
	updatePlanMarkdown,
	writePlanStatusDoc,
} from './src/plan-store.ts';

const planDir = activePlanDir;
/** `--project <id>`: the tasks live on the project (plan.json and state.json in projects/<id>/), a subset of the commands, no sub plans, wildcards or verify tasks. */
const projectMode = activeProjectId !== '';
const repoRoot = activeRepoRoot;
const PLAN_PATH = path.join(planDir, 'plan.json');
const STATE_PATH = path.join(planDir, 'state.json');
const COMMENTS_PATH = activeCommentsPath;
// Every plan writes to its own folder and to the plan markdown named in its plan.json / plan-meta.json; plan-meta.json can also name
// the project files that hold its history and verify log (historyFile, verifyLogFile), else they live in the plan's folder.
const PLAN_FILE = planFileRel(planDir);
const META = readPlanMeta(planDir);
const HISTORY_PATH = META.historyFile ? path.join(repoRoot, META.historyFile) : path.join(planDir, 'history.jsonl');
const PLAN_MD_PATH = PLAN_FILE ? path.join(repoRoot, PLAN_FILE) : '';
const VERIFY_LOG_PATH = META.verifyLogFile ? path.join(repoRoot, META.verifyLogFile) : path.join(planDir, 'verify-log.md');

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

function usage(): never {
	console.error("usage: plan.ts status | drift | ready | spec <id> | show <id> | archive [--dry-run] | tasks [--phase P] [--status S] [--owner O] [--json] | set <id>... <status> '<evidence>' | start <id>... [--agent <name> | --peer <session id> | --main] ['<note>'] | finish <id>... '<evidence>' [--close-subplan | --keep-subplan] | log '<kind>' '<text>' | note '<kind>' '<text>' | task add|edit|split|remove|rename|move ... | apply <file.json> | markers init --phase P|sync | verify <card> --results <file.json> | --accept|--stop '<why>' --item <q> | --rounds +N --item <q> | --reset --item <q>   (with --project <id>: task add|edit|remove, start, finish, set, status, tasks, show, log, drift only; changes need --trace <id|new>; session: $CLAUDE_CODE_SESSION_ID or --session <id>; most take --dry-run)");
	process.exit(2);
}

function readPlanOrExit(): PlanManifest {
	const plan = existsSync(PLAN_PATH) ? loadPlan(PLAN_PATH) : null;
	// A project starts with no tasks and no plan.json: its first `task add` creates it.
	return plan ?? (projectMode ? { tasks: [] } : fail(`no plan.json at ${PLAN_PATH}`));
}

// A plan's status doc (docs/plan-status.md) is a doc of that plan; a project's tasks are read on its Tasks tab, so its docs folder gets none.
function refreshStatusDoc(plan: PlanManifest): void {
	if (!projectMode) writePlanStatusDoc(planDir, activePlanId, plan, wildcardsForPlan(activePlanId));
}

function readStateOrEmpty(): StateFile {
	return (existsSync(STATE_PATH) ? loadState(STATE_PATH) : null) ?? { meta: {}, tasks: [], findings: [], log: [] };
}

const [command, ...rawArgs] = process.argv.slice(2);

// What `--project <id>` runs: the commands on the project's own tasks. Everything else works on a plan (sub plans, verify tasks, the plan's cap and markdown).
const PROJECT_COMMANDS = ['task add|edit|remove', 'start', 'finish', 'set', 'status', 'tasks', 'show', 'log', 'drift', 'archive'];
if (projectMode && command !== undefined) {
	const allowed = command === 'task' ? ['add', 'edit', 'remove'].includes(rawArgs[0] ?? '') : ['start', 'finish', 'set', 'status', 'tasks', 'show', 'log', 'drift', 'archive'].includes(command);
	if (!allowed) {
		const named = command === 'task' && rawArgs[0] ? `task ${rawArgs[0]}` : command;
		console.error(`plan.ts --project ${activeProjectId} runs ${PROJECT_COMMANDS.slice(0, -1).join(', ')} and ${PROJECT_COMMANDS.at(-1)}; ${named} works on a plan only`);
		process.exit(2);
	}
}
const caller = parseCaller(rawArgs);
const args = caller.args;

// `set` and `log` change the dashboard: they need a session id and a trace id (see packages/core/src/domain/trace.ts).
// A write under the trace of a live ask (Brainstorm) is refused: an ask is read only until `ask.ts transform` makes it a task. `log` and `note` only
// record what the session saw and stay allowed (`allowUnderAsk`).
function callerOrFail({ allowUnderAsk = false }: { allowUnderAsk?: boolean } = {}): CallerIds {
	try {
		checkFollowUp({ explicit: caller.trace, unrelated: caller.unrelated, pickup: waitingPickupTraces(planDir) });
	} catch (err) {
		console.error(errorMessage(err));
		process.exit(2);
	}
	const ids = requireCaller(caller);
	const refusal = allowUnderAsk ? null : underAskRefusal({ base: dataDir(), scope: activePlanId, planDir, trace: ids.trace, task: command === 'task' && args[0] === 'add' ? args[args.indexOf('--id') + 1] : undefined, what: `plan.ts ${command ?? ''}`.trim() });
	if (refusal) {
		console.error(refusal);
		process.exit(1);
	}
	return ids;
}

function runStatus(): void {
	const plan = readPlanOrExit();
	const counts = summarize(plan);
	const ready = computeReady(plan);
	const needsRerun = plan.tasks.filter((task) => task.status === 'needs-rerun');
	const running = plan.tasks.filter((task) => task.status === 'running');
	const openTaskComments = existsSync(COMMENTS_PATH)
		? foldComments(readFileSync(COMMENTS_PATH, 'utf8')).filter((comment) => comment.status === 'open' && comment.doc.startsWith('state:tasks:'))
		: [];

	console.log(projectMode ? `Project tasks: ${activeProjectId}` : `Plan: ${META.title || activePlanId}${plan.planFile ? ` (${plan.planFile})` : ''}`);
	console.log(
		`Tasks: ${plan.tasks.length} total -- done ${counts.done}, running ${counts.running}, ready ${counts.ready}, needs-rerun ${counts['needs-rerun']}, blocked ${counts.blocked}, pending ${counts.pending}${counts['waiting-user'] ? `, waiting-user ${counts['waiting-user']}` : ''}${counts.draft ? `, draft ${counts.draft}` : ''}`,
	);
	// A session that acts on a plan in a project sees the project's decisions here, registered as its main session or not.
	for (const line of projectDocLines(PLANS_BASE, projectMode ? activeProjectId : projectOf(PLANS_BASE, activePlanId) ?? '')) console.log(line);
	console.log('');
	console.log(`Running now (${running.length}):`);
	for (const task of running) console.log(`  ${task.id}  ${task.title}  [${task.owner}]`);
	console.log('');
	console.log(`Needs rerun (${needsRerun.length}):`);
	for (const task of needsRerun) console.log(`  ${task.id}  ${task.title}  -- ${task.outcome ?? ''}`);
	console.log('');
	console.log(`Ready to dispatch (${ready.length}):`);
	for (const task of ready) {
		const repoHint = task.repo ? `  repo: ${task.repo}` : '';
		const cardHint = isVerifyCard(task) ? `  (verify task: brief with ${cliCommand('plan', activePlanId)} spec ${task.id}, then ${cliCommand('plan', activePlanId)} start ${task.id} --agent <name> in a fresh subagent)` : '';
		console.log(`  ${task.id}  ${task.title}  [${task.owner}]  spec: ${task.spec_file ?? '(none)'}${repoHint}${cardHint}`);
	}
	console.log('');
	console.log(`Open coordinator comments on tasks (${openTaskComments.length}):`);
	for (const comment of openTaskComments) console.log(`  ${comment.id}  ${comment.doc}  "${comment.text.slice(0, 80)}"`);
	// Drift compares a plan's board with its sub agents and review items: a project's tasks have no board of that kind.
	if (projectMode) return;
	console.log('');
	printDrift();
}

// The task board against the real work (subagents, open review items, how long a task has run): packages/core/src/domain/plan-drift.ts. `plan.ts drift` prints only this and
// exits 1 when there is any, so a script can gate on it.
// With --project <id> it covers the project's own tasks and every plan in the project (and their sub plans).
function printDrift(): boolean {
	const leftover = worktreeDriftLines(dataDir(), unfinishedTasksOnDisk(dataDir()), projectMode ? projectScope(activeProjectId) : activePlanId);
	const lines = [...driftLines(projectMode ? loadProjectDrift({ projectId: activeProjectId, base: dataDir() }) : loadDrift({ planId: activePlanId, planDir })), ...(leftover ?? [])];
	console.log(lines.length ? `Board drift (${lines.length / 2}), fix before going on:` : 'Board drift: none');
	for (const line of lines) console.log(line);
	return lines.length === 0;
}

// The look back before the plan is done: what had to be redone, read from the history, the review items and the comments (src/plan-rework.ts).
// It happens once per plan: a run with a session and trace leaves a `plan.rework` history line, and a later run lists only what came after it
// (`--all` lists everything). Without a trace the report is the same but nothing is recorded, and the next run lists it all again.
function runRework(): void {
	return locked(() => {
		const history = readLogText(HISTORY_PATH).split('\n').flatMap((line) => jsonLine(line));
		// Every card, archived ones too (the look back reads the plan's whole inbox: the archive index and the month folders).
		const items = createPendingStore({ root: planDir, dbPath: '', useDb: false }).scanWithArchive();
		const comments = existsSync(activeCommentsPath) ? foldComments(readFileSync(activeCommentsPath, 'utf8')) : [];
		const since = args.includes('--all') ? undefined : lastReworkAt(history);
		for (const line of reworkLines(activePlanId, reworkOf(history, items, comments, { since }), { since })) console.log(line);
		if (caller.trace === undefined) {
			console.log('This look back is not recorded (no --trace): add --trace new and run it once more to record it, so the next run lists only what comes after.');
			return;
		}
		const { session, trace } = requireCaller(caller);
		const now = new Date().toISOString();
		appendHistory(HISTORY_PATH, { at: now, plan: activePlanId, op: REWORK_OP, session, trace });
		appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: REWORK_OP, target: `plan:${activePlanId}`, detail: since ? `looked back again (after ${since})` : 'looked back' });
		console.log(`recorded the look back (trace ${trace}); a later run lists only what comes after ${now} (--all for everything)`);
	});
}

function jsonLine(line: string): Record<string, unknown>[] {
	if (!line.trim()) return [];
	try {
		const value: unknown = JSON.parse(line);
		return value !== null && typeof value === 'object' && !Array.isArray(value) ? [value as Record<string, unknown>] : [];
	} catch {
		return [];
	}
}

function runReady(): void {
	const plan = readPlanOrExit();
	for (const task of computeReady(plan)) console.log(`${task.id}\t${task.title}\t${task.owner}\t${task.spec_file ?? ''}`);
}

function runSpec(id: string | undefined): void {
	if (!id) usage();
	const plan = readPlanOrExit();
	const task = findTask(plan, id);
	if (!task) fail(`unknown task id: ${id}`);
	if (isVerifyCard(task)) {
		console.log(cardBrief({ planId: activePlanId, card: task, gates: cardGates(plan, task), tasks: plan.tasks, resultsCommand: `${cliCommand('plan', activePlanId)} verify ${id} --results "\${TMPDIR:-/tmp}/${id}-results.json" --trace <trace> (saved outside the project)` }));
		if (!task.spec_file) return;
	}
	if (!task.spec_file) fail(`task ${id} has no spec_file`);
	const specsDir = path.join(planDir, 'specs');
	const specPath = path.resolve(specsDir, task.spec_file);
	// A spec_file names a file in the plan's specs folder: a climb out, an absolute path or a symlink out is refused, never read.
	const inside = (folder: string, file: string) => {
		const relative = path.relative(folder, file);
		return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
	};
	if (!inside(specsDir, specPath)) fail(`spec file ${task.spec_file} is outside the plan's specs folder`);
	if (!existsSync(specPath)) fail(`spec file missing on disk: ${specPath}`);
	if (!inside(realpathSync(specsDir), realpathSync(specPath))) fail(`spec file ${task.spec_file} is outside the plan's specs folder`);
	// A secret's name (packages/core/src/domain/secret-names.ts) is never printed, even inside specs/: the Brainstorm session may run this command.
	if (namesSecret(task.spec_file) || namesSecret(path.relative(realpathSync(specsDir), realpathSync(specPath)))) fail(`spec file ${task.spec_file} has a secret file's name: it is not printed`);
	console.log(readFileSync(specPath, 'utf8'));
}

// plan.json, state.json and the plan markdown are read-modify-written, and the coordinator runs
// several of these at once (parallel subagent reports): one lock per plan folder serialises them.
const locked = <T>(fn: () => T): T => withFileLock(path.join(planDir, '.plan.lock'), fn);

function runSet(id: string | undefined, status: string | undefined, evidence: string | undefined): void {
	return locked(() => runSetLocked(id, status, evidence));
}

function runSetLocked(id: string | undefined, status: string | undefined, evidence: string | undefined): void {
	if (!id || !status || evidence === undefined) usage();
	if (!isManifestStatus(status)) fail(`invalid status "${status}"; expected one of ${STATUS_VALUES.join(', ')}`);
	const { session, trace } = callerOrFail();
	const plan = readPlanOrExit();
	const task = findTask(plan, id);
	if (!task) fail(`unknown task id: ${id}`);
	if (isVerifyCard(task)) usageError(`task ${id} is a verify task: its status changes only through ${cliCommand('plan', activePlanId)} start ${id} --agent <subagent> and ${cliCommand('plan', activePlanId)} verify ${id}`);

	// Finishing a task whose sub plan is still open needs --close-subplan or --keep-subplan: that is `set ... --close-subplan`, the multi-task path.
	const sub = projectMode ? undefined : subplansOf(PLANS_BASE, activePlanId).get(id);
	const effects = subplanEffects({ subplans: new Map<string, SubplanSummary>(sub ? [[id, sub]] : []), before: [task], after: [{ ...task, status }] });
	if (effects.errors.length) usageError(effects.errors.join('\n'));

	const gate = [...improvementGateRefusals([task], [{ id, status }], ticketOf), ...reopenedGateRefusals([task], [{ id, status }], reopenedCards())];
	if (gate.length) usageError(gate.join('\n'));
	const from = task.status;
	const now = new Date().toISOString();
	task.status = status;
	task.outcome = evidence;
	task.evidence = evidence;
	task.updatedAt = now;
	if (status === 'pending') {
		delete task.agent;
		delete task.agent_kind;
		delete task.agent_since;
	}
	savePlan(PLAN_PATH, plan);

	appendHistory(HISTORY_PATH, { at: now, plan: activePlanId, id, from, to: status, evidence: status === 'done' ? historyText(evidence) : evidence, session, trace });

	const state = readStateOrEmpty();
	syncStateTask(state, task);
	saveState(STATE_PATH, state);

	const { tableUpdated } = PLAN_MD_PATH ? updatePlanMarkdown(PLAN_MD_PATH, task, now) : { tableUpdated: false };
	refreshMarkedTables(plan);
	refreshStatusDoc(plan);
	appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'plan.set', target: `state:tasks:${id}`, detail: `${from} -> ${status}: ${evidence}` });

	console.log(`${id}: ${from} -> ${status} (trace ${trace})${tableUpdated ? ' (plan.md table row updated)' : ' (no matching plan.md table row; Progress Log line still appended)'}`);
}

function runLog(kind: string | undefined, text: string | undefined): void {
	return locked(() => runLogLocked(kind, text));
}

function runLogLocked(kind: string | undefined, text: string | undefined): void {
	if (!kind || !text) usage();
	if (!isLogKind(kind)) usageError(`invalid kind "${kind}"; expected one of ${LOG_KINDS.join(', ')}`);
	const { session, trace } = callerOrFail({ allowUnderAsk: true });
	const now = new Date().toISOString();
	const state = readStateOrEmpty();
	state.log = state.log ?? [];
	state.log.unshift({ at: now, kind, text, trace, session });
	saveState(STATE_PATH, state);
	appendVerifyLogRow(VERIFY_LOG_PATH, { date: now.slice(0, 10), task: '-', iteration: '-', verdict: kind, notes: text });
	appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'plan.log', target: 'log', detail: `${kind}: ${text}` });
	console.log(`logged (${kind}): ${text}  (trace ${trace})`);
}

// --- structural edits: task add/edit/split/remove/rename/move, apply <file>, markers, note ----------------
//
// Every one of these computes the new plan.json, state.json, plan markdown, history and status doc in
// memory, validates the result (unknown dependency, duplicate id, cycle, empty title, bad status, scope
// rules: exit 2, message on stderr) and only then writes, so a bad edit leaves every file unchanged.
// --dry-run prints what would change (a line diff per file) and writes nothing.
//
// Scope and selectors (see apps/cli/src/plan-scope.ts): a task is strict (belongs to this plan, the default) or
// wildcard (--scope wildcard: stored once in <plans>/wildcard-tasks.json, shown in every applicable plan's
// Plan view and Task board). Wherever a task id is expected a glob (* and ?) is accepted; globs print the
// ids they matched, can be --dry-run, zero matches is an error unless --allow-empty, and a glob remove needs
// --yes. Unqualified selectors only ever see this plan's own tasks.

const VALUE_FLAGS = ['id', 'phase', 'title', 'owner', 'repo', 'depends', 'spec', 'status', 'note', 'agent', 'peer', 'into', 'before', 'after', 'rewire-to', 'scope', 'applies-to', 'verify', 'rounds', 'results', 'accept', 'stop', 'item', 'weeks'] as const;
const REPEAT_FLAGS = ['gate', 'path'] as const;
const BOOLEAN_FLAGS = ['dry-run', 'json', 'allow-cross-plan', 'yes', 'allow-empty', 'unrelated-ok', 'main', 'close-subplan', 'keep-subplan', 'reset'] as const;

/** The flags of the commands below: each value flag's value, every value of a repeatable flag, and the switches given. */
type PlanFlags = { [Name in (typeof VALUE_FLAGS)[number]]?: string } & { [Name in (typeof REPEAT_FLAGS)[number]]: string[] } & { [Name in (typeof BOOLEAN_FLAGS)[number]]?: true };

// Flags of wildcard tasks, verify tasks, specs, sub plans and splits: a project's tasks have none of them.
const PLAN_ONLY_FLAGS = ['scope', 'applies-to', 'verify', 'rounds', 'spec', 'into', 'results', 'accept', 'stop', 'item', 'allow-cross-plan', 'close-subplan', 'keep-subplan', 'reset'];

const isFlagOf = <Name extends string>(names: readonly Name[], name: string): name is Name => names.some((flag) => flag === name);

function parseFlags(argv: readonly string[]): { flags: PlanFlags; positional: string[] } {
	const flags: PlanFlags = { gate: [], path: [] };
	const positional: string[] = [];
	// One iterator for the loop and the flag values: a value taken with next() is not seen again as an argument.
	const items = argv.values();
	for (const arg of items) {
		if (!arg.startsWith('--')) {
			positional.push(arg);
			continue;
		}
		const name = arg.slice(2);
		if (isFlagOf(BOOLEAN_FLAGS, name)) flags[name] = true;
		else if (isFlagOf(REPEAT_FLAGS, name) || isFlagOf(VALUE_FLAGS, name)) {
			const next = items.next();
			if (next.done) usageError(`--${name} needs a value`);
			if (isFlagOf(REPEAT_FLAGS, name)) flags[name].push(next.value);
			else flags[name] = next.value;
		} else usageError(`unknown flag --${name}`);
		if (projectMode && PLAN_ONLY_FLAGS.some((flag) => flag === name)) usageError(`--${name} works on a plan only: plan.ts --project ${activeProjectId} runs the plain task commands`);
	}
	return { flags, positional };
}

function usageError(message: string): never {
	console.error(message);
	process.exit(2);
}

const PLANS_BASE = dataDir();
// An improvement task exists only on a project: its ticket is one of that project's review items, found only when a gate asks.
const ticketOf = ticketLookup(planDir);

/** The tasks of this plan (or of a project's own tasks) with a reopened autopilot choice still waiting in Pending review, read when a gate asks (never for a global or a project-less plan). */
function reopenedCards(): Map<string, string[]> {
	return reopenedCardsOf(PLANS_BASE, activePlanId, planDir);
}

/**
 * A verify task whose unlock by autopilot the user moved back to review: it is locked again (waiting on that question) before anything runs it.
 * -> the question id when it was locked again, or null. Written by the caller with the card's other changes.
 */
function relockIfReopened(card: Card): string | null {
	if (card.verify.state === 'waiting-user') return null;
	const question = reopenedCards().get(card.id)?.[0];
	if (!question) return null;
	card.verify.state = 'waiting-user';
	card.verify.question = question;
	card.status = 'waiting-user';
	card.outcome = card.evidence = `locked again: the user reopened autopilot's unlock (question ${question}). Waiting on the user`;
	clearWorker(card);
	return question;
}

// The tasks selectors and scope rules see: every plan's and the wildcard tasks, or just the project's own (a selector that names a plan finds nothing).
function loadTaskWorkspace(): Workspace {
	return projectMode ? { plans: new Map([[activePlanId, { tasks: readPlanOrExit().tasks }]]), wildcards: { tasks: [] } } : loadWorkspace(PLANS_BASE);
}

/** Who works a task (an empty agent clears it). */
interface Worker {
	agent?: string;
	agent_kind?: AgentKind;
}

// Who works a task, from --agent <subagent> | --peer <session id> | --main: { agent, agent_kind } (nothing when none is given).
function workerOf(flags: PlanFlags): Worker {
	const given = [flags.agent !== undefined, flags.peer !== undefined, flags.main === true].filter(Boolean).length;
	if (given > 1) usageError('give one of --agent <name>, --peer <session id> or --main');
	if (flags.agent !== undefined) return { agent: flags.agent, agent_kind: 'subagent' };
	if (flags.peer !== undefined) {
		if (!SESSION_ID_RE.test(flags.peer)) usageError('--peer takes the peer session\'s id (a UUID)');
		return { agent: flags.peer, agent_kind: 'peer' };
	}
	return flags.main ? { agent: 'main', agent_kind: 'main' } : {};
}

// What happens to a sub plan whose task is finished: --close-subplan ends it with the task, --keep-subplan leaves it open on purpose.
function subplanChoiceOf(flags: PlanFlags): SubplanChoice | undefined {
	if (flags['close-subplan'] && flags['keep-subplan']) usageError('--close-subplan and --keep-subplan exclude each other');
	return flags['close-subplan'] ? 'close' : flags['keep-subplan'] ? 'keep' : undefined;
}

/** Which tasks an edit works on: this plan's own, or the wildcard tasks. */
type EditScope = 'plan' | 'wildcard';

/** The tasks a selector names (at least one), their scope and whether the selector was a glob. */
interface Targets {
	kind: EditScope;
	ids: [string, ...string[]];
	matches: TaskMatch[];
	glob: boolean;
	workspace: Workspace;
}

// A selector -> the tasks it names. Mutating commands stay inside one scope: this plan, or the wildcard tasks.
function resolveTargets(selector: string, flags: PlanFlags, { mutating }: { mutating: boolean }): Targets {
	const workspace = loadTaskWorkspace();
	const matches = expandSelector(selector, workspace, activePlanId);
	const glob = isGlob(parseRef(selector).id) || isGlob(parseRef(selector).plan ?? '');
	const [first] = matches;
	if (first === undefined) {
		if (flags['allow-empty']) {
			console.log(`no task matches "${selector}" (allowed by --allow-empty)`);
			process.exit(0);
		}
		usageError(`no task matches "${selector}"${glob ? ' (globs use * and ?, match the whole id, case sensitive, and only see this plan unless qualified: alpha:5-*, wildcard:smoke-*, *:smoke-*)' : ''}`);
	}
	if (mutating) {
		const foreign = matches.filter((match) => match.plan !== activePlanId && match.plan !== WILDCARD_PLAN);
		if (foreign.length) usageError(`"${selector}" matches tasks of plan ${[...new Set(foreign.map((match) => match.plan))].join(', ')}: change them with --plan <that plan> (qualified selectors read across plans, they do not write across them)`);
		const scopes = new Set(matches.map((match) => (match.plan === WILDCARD_PLAN ? 'wildcard' : 'plan')));
		if (scopes.size > 1) usageError(`"${selector}" mixes this plan's tasks with wildcard tasks: select one scope (wildcard:<id> for wildcard tasks)`);
	}
	if (glob) console.log(`"${selector}" matched ${matches.length} task${matches.length === 1 ? '' : 's'}: ${matches.map((match) => (match.plan === activePlanId ? match.id : `${match.plan}:${match.id}`)).join(', ')}`);
	return { kind: first.plan === WILDCARD_PLAN ? 'wildcard' : 'plan', ids: [first.id, ...matches.slice(1).map((match) => match.id)], matches, glob, workspace };
}

// --depends 'a,5-*,alpha:6-*': globs expand now and the expanded ids are stored.
function expandDepends(value: string | undefined, flags: PlanFlags, { owner, selfId }: { owner?: EditScope | undefined; selfId?: string | undefined }): string | undefined {
	if (value === undefined) return undefined;
	const workspace = loadTaskWorkspace();
	const base = owner === 'wildcard' ? WILDCARD_PLAN : activePlanId;
	const out: string[] = [];
	for (const token of value.split(',').map((item) => item.trim()).filter(Boolean)) {
		if (!isGlob(token)) {
			out.push(token);
			continue;
		}
		const matches = expandSelector(token, workspace, base).filter((match) => !(match.plan === base && match.id === selfId));
		if (matches.length === 0 && !flags['allow-empty']) usageError(`--depends "${token}" matches no task (use --allow-empty to allow it)`);
		console.log(`--depends "${token}" expanded to: ${matches.map((match) => (match.plan === base ? match.id : `${match.plan}:${match.id}`)).join(', ') || '(nothing)'}`);
		for (const match of matches) out.push(match.plan === base ? match.id : `${match.plan}:${match.id}`);
	}
	return [...new Set(out)].join(',');
}

// Task fields that were given as flags (undefined = leave alone). An empty --gate/--path/--depends clears the list.
const COPIED_FIELDS = ['title', 'owner', 'repo', 'phase', 'status', 'spec', 'note', 'verify', 'rounds'] as const;

function fieldsFromFlags(flags: PlanFlags, { owner, selfId }: { owner?: EditScope; selfId?: string | undefined } = {}): TaskFields {
	const fields: TaskFields = {};
	for (const key of COPIED_FIELDS) {
		const value = flags[key];
		if (value !== undefined) fields[key] = value;
	}
	Object.assign(fields, workerOf(flags));
	if (flags.depends !== undefined) fields.depends = expandDepends(flags.depends, flags, { owner, selfId });
	if (flags.gate.length) fields.gates = flags.gate.filter((value) => value !== '');
	if (flags.path.length) fields.paths = flags.path.filter((value) => value !== '');
	if (flags['applies-to'] !== undefined) fields.applies_to = flags['applies-to'];
	return fields;
}

function readJsonArg(value: string, label: string): unknown {
	const text = value.trim().startsWith('[') || value.trim().startsWith('{') ? value : readFileSync(value, 'utf8');
	try {
		return JSON.parse(text);
	} catch (err) {
		return usageError(`${label}: not valid JSON (${errorMessage(err)})`);
	}
}

const isList = (value: unknown): value is unknown[] => Array.isArray(value);

function readMarkdown(): string | null {
	return PLAN_MD_PATH && existsSync(PLAN_MD_PATH) ? readFileSync(PLAN_MD_PATH, 'utf8') : null;
}

const wildcardsForPlan = (planId: string): ManifestTask[] => (projectMode ? [] : loadWildcards(PLANS_BASE).tasks.filter((task) => appliesTo(task, planId)));

// The scope rules on top of validatePlan: qualified references, applies_to, and cross-plan cycles.
// Only the tasks this edit touched are checked for qualified references, so a cross-plan dependency
// that was allowed once (--allow-cross-plan) does not have to be re-allowed on every later edit.
function validateScope(kind: EditScope, docTasks: ManifestTask[], { allowCrossPlan, touched }: { allowCrossPlan: boolean; touched: readonly string[] }): void {
	const workspace = loadTaskWorkspace();
	const knownPlans = new Set(workspace.plans.keys());
	if (kind === 'plan') workspace.plans.set(activePlanId, { tasks: docTasks });
	else workspace.wildcards = { tasks: docTasks };
	const checked = docTasks.filter((task) => touched.includes(task.id));
	const errors = validateScopeRefs({ owner: kind === 'plan' ? activePlanId : WILDCARD_PLAN, tasks: checked, workspace, allowCrossPlan });
	if (kind === 'wildcard') {
		for (const task of checked) {
			if (task.scope !== 'wildcard') errors.push(`task ${task.id}: wildcard tasks must have scope "wildcard"`);
			for (const target of task.applies_to ?? []) if (target !== '*' && !knownPlans.has(target)) errors.push(`task ${task.id}: applies_to names an unknown plan "${target}"`);
		}
	}
	errors.push(...crossCycles(workspace));
	if (errors.length) throw new PlanEditError([...new Set(errors)].join('\n'));
}

/** What an edit does to the sub plans: subplanEffects()'s, plus the sub plans that follow a renamed task. */
type EditEffects = SubplanEffects & { renamed: { from: string; to: string; sub: string }[] };

/** Everything a structural edit changes: the files before, the edited plan and what it changed, the files after. */
interface StructuralEdit {
	kind: EditScope;
	plan: TaskList;
	state: StateFile;
	markdown: string | null;
	now: string;
	result: EditResult;
	nextState: StateFile;
	nextMarkdown: string | null;
	effects: EditEffects;
}

/** How a structural edit is run: its Progress Log lines, its scope, and the choices its flags gave. */
interface EditOptions {
	logLines?: string[];
	kind?: EditScope;
	allowCrossPlan?: boolean | undefined;
	subplanChoice?: SubplanChoice | undefined;
}

/** A `task split --into` part that names a repo goes through the same check as `add --repo`; a part with none keeps inheriting the original's. */
function splitPartRepoChecked(part: unknown, wildcard: boolean): unknown {
	const fields = jsonObject(part);
	if (!fields || fields.repo === undefined || fields.repo === '' || typeof fields.repo !== 'string') return part;
	if (wildcard) throw new PlanEditError('a wildcard task has no repo: it applies to several plans');
	const flag = resolveRepoFlag(PLANS_BASE, activePlanId, fields.repo);
	if (!flag.ok) throw new PlanEditError(flag.message);
	return { ...fields, repo: flag.repo };
}

/**
 * The repo of each task an `add`, `edit` or `split` part names, checked against the plan's project (a name it does not list is refused), and the session's repo
 * as an `add`'s default when the project lists repos. A project with no repos stores nothing and refuses a name. '' on an edit clears it.
 */
function repoTagged(ops: readonly PlanOp[], wildcard: boolean): PlanOp[] {
	return ops.map((op) => {
		if (op.op === 'split') return { ...op, into: Array.isArray(op.into) ? op.into.map((part) => splitPartRepoChecked(part, wildcard)) : op.into };
		if (op.op !== 'add' && op.op !== 'edit') return op;
		if (wildcard) {
			if (op.repo !== undefined) throw new PlanEditError('a wildcard task has no repo: it applies to several plans');
			return op;
		}
		if ((op.op === 'edit' && op.repo === undefined) || (op.repo !== undefined && typeof op.repo !== 'string') || op.repo === '') return op;
		const flag = resolveRepoFlag(PLANS_BASE, activePlanId, op.repo);
		if (!flag.ok) throw new PlanEditError(flag.message);
		return flag.repo === undefined ? op : { ...op, repo: flag.repo };
	});
}

// Everything a structural edit changes, computed without writing anything.
function planStructuralEdit(operations: readonly PlanOp[], { logLines = [], kind = 'plan', allowCrossPlan = false, subplanChoice }: EditOptions = {}): StructuralEdit {
	const now = new Date().toISOString();
	const wildcard = kind === 'wildcard';
	const plan = wildcard ? loadWildcards(PLANS_BASE) : readPlanOrExit();
	const ops = repoTagged(operations, wildcard);
	const state = readStateOrEmpty();
	const markdown = wildcard ? null : readMarkdown();
	const result = applyOps(plan, ops, now, { defaultRounds: wildcard ? undefined : readPlanMeta(planDir).cap.verifyRounds });
	validateScope(kind, result.plan.tasks, { allowCrossPlan, touched: result.touched });
	const gate = [...improvementGateRefusals(plan.tasks, result.plan.tasks, ticketOf), ...reopenedGateRefusals(plan.tasks, result.plan.tasks, reopenedCards())];
	if (gate.length) throw new PlanEditError(gate.join('\n'));
	// What the edit does to the sub plans under the tasks: ended or kept with a finished task, moved with a renamed one, refused for a removed one.
	const subplans: SubplansByTask = wildcard || projectMode ? new Map() : subplansOf(PLANS_BASE, activePlanId);
	const subplanEffectsOfEdit = subplanEffects({ subplans, before: plan.tasks, after: result.plan.tasks, removed: result.removed, choice: subplanChoice });
	if (subplanEffectsOfEdit.errors.length) throw new PlanEditError(subplanEffectsOfEdit.errors.join('\n'));
	const renamed = result.renamed.flatMap(([from, to]) => {
		const sub = subplans.get(from);
		return sub ? [{ from, to, sub: sub.id }] : [];
	});
	const effects: EditEffects = { ...subplanEffectsOfEdit, renamed };
	const nextState = wildcard ? state : mirrorState(jsonCopy(state), result.plan, result);
	let nextMarkdown: string | null = null;
	if (markdown !== null) {
		const text = regenerateMarkedTables(markdown, result.plan).text;
		const stamp = now.slice(0, 10);
		let lines = text.split('\n');
		for (const line of logLines) lines = appendProgressLogLine(lines, stamp, line);
		nextMarkdown = lines.join('\n');
	}
	return { kind, plan, state, markdown, now, result, nextState, nextMarkdown, effects };
}

// Rewrites each applicable plan's state.json wildcard rows and its status doc after a wildcard edit.
function refreshWildcardViews(wildcardTasks: readonly ManifestTask[]): string[] {
	const refreshed: string[] = [];
	for (const planId of planIds(PLANS_BASE)) {
		const root = planPaths(PLANS_BASE, planId).root;
		const statePath = path.join(root, 'state.json');
		const planJsonPath = path.join(root, 'plan.json');
		const applicable = wildcardTasks.filter((task) => appliesTo(task, planId));
		const state = existsSync(statePath) ? loadState(statePath) : null;
		if (state) saveState(statePath, mirrorWildcardRows(state, applicable));
		const plan = existsSync(planJsonPath) ? loadPlan(planJsonPath) : null;
		if (plan) writePlanStatusDoc(root, planId, plan, applicable);
		refreshed.push(planId);
	}
	return refreshed;
}

// The sub plans' side of an edit, after the plan's own files are written: their plan-meta.json (and a trace line in their own folder).
function applySubplanEffects(effects: EditEffects, { session, trace }: CallerIds): void {
	const at = new Date().toISOString();
	const note = (sub: string, action: string, detail: string) => appendTraceEvent(extraPlanDir(PLANS_BASE, sub), { trace, plan: sub, actor: 'agent', session, action, target: `plan:${sub}`, detail });
	for (const { task, sub } of effects.close) {
		updatePlanMeta(extraPlanDir(PLANS_BASE, sub), { status: 'done', closedBy: { plan: activePlanId, task, at }, keptBy: undefined });
		note(sub, 'plan.status', `done: ended with task ${activePlanId}:${task}`);
		console.log(`sub plan ${sub} ended with task ${task} (its tasks are left as they were)`);
	}
	for (const { task, sub } of effects.keep) {
		updatePlanMeta(extraPlanDir(PLANS_BASE, sub), { keptBy: { plan: activePlanId, task, at }, closedBy: undefined });
		note(sub, 'plan.keep', `kept open after task ${activePlanId}:${task} was done`);
		console.log(`sub plan ${sub} stays open after task ${task} is done`);
	}
	for (const { to, sub } of effects.renamed) {
		updatePlanMeta(extraPlanDir(PLANS_BASE, sub), { parentTask: to });
		note(sub, 'plan.link', `follows its task: now a sub plan of ${activePlanId}:${to}`);
		console.log(`sub plan ${sub} now hangs off task ${to}`);
	}
}

function finishEdit(edit: StructuralEdit, { label, dryRun, session, trace }: CallerIds & { label: string; dryRun: boolean | undefined }): void {
	const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
	const wildcard = edit.kind === 'wildcard';
	if (dryRun) {
		const sections: [string, string, string][] = wildcard ? [['wildcard-tasks.json', pretty({ tasks: edit.plan.tasks }), pretty({ tasks: edit.result.plan.tasks })]] : [['plan.json', pretty(edit.plan), pretty(edit.result.plan)], ['state.json', pretty(edit.state), pretty(edit.nextState)]];
		if (edit.markdown !== null && edit.nextMarkdown !== null) sections.push([path.relative(repoRoot, PLAN_MD_PATH), edit.markdown, edit.nextMarkdown]);
		console.log(`dry run: ${label} (nothing was written)`);
		for (const [name, before, after] of sections) {
			const diff = lineDiff(before, after);
			console.log(`--- ${name}${diff.length ? '' : '  (unchanged)'}`);
			for (const line of diff) console.log(line);
		}
		if (wildcard) console.log(`(on write: every plan's state.json and Plan view is refreshed: ${planIds(PLANS_BASE).join(', ')})`);
		for (const { task, sub } of edit.effects?.close ?? []) console.log(`(on write: sub plan ${sub} ends with task ${task})`);
		for (const { task, sub } of edit.effects?.keep ?? []) console.log(`(on write: sub plan ${sub} stays open after task ${task} is done)`);
		for (const { to, sub } of edit.effects?.renamed ?? []) console.log(`(on write: sub plan ${sub} follows the task to ${to})`);
		return;
	}
	if (wildcard) {
		saveWildcards(PLANS_BASE, edit.result.plan);
		refreshWildcardViews(edit.result.plan.tasks);
	} else {
		savePlan(PLAN_PATH, edit.result.plan);
		saveState(STATE_PATH, edit.nextState);
		if (edit.nextMarkdown !== null && edit.nextMarkdown !== edit.markdown) writeFileAtomic(PLAN_MD_PATH, edit.nextMarkdown);
		refreshStatusDoc(edit.result.plan);
	}
	if (!wildcard) applySubplanEffects(edit.effects, { session, trace });
	for (const record of edit.result.history) appendHistory(HISTORY_PATH, { at: edit.now, plan: activePlanId, ...(wildcard ? { scope: 'wildcard' } : {}), ...record, session, trace });
	appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'plan.edit', target: wildcard ? 'wildcard' : 'plan', detail: label });
	console.log(`${label}  (trace ${trace}; ${wildcard ? 'wildcard-tasks.json, every plan\'s state.json and Plan view' : `plan.json, state.json${edit.markdown !== null ? ', plan markdown' : ''}`} and history updated)`);
}

function runEdit(ops: readonly PlanOp[], label: string, { dryRun, logLines, kind = 'plan', allowCrossPlan = false, subplanChoice }: EditOptions & { dryRun: boolean | undefined; logLines: string[] }): void {
	return locked(() => {
		const { session, trace } = callerOrFail();
		try {
			// A spec given as a path is copied into specs/<task>.md once the edit is known to be valid, before plan.json names it.
			const specs = importSpecPaths(ops, { specsDir: path.join(planDir, 'specs'), cwd: process.cwd(), wildcard: kind === 'wildcard' });
			const edit = planStructuralEdit(specs.ops, { kind, allowCrossPlan, subplanChoice, logLines: logLines.map((line) => line.replace('{trace}', trace)) });
			if (!dryRun) copySpecFiles(specs.copies);
			finishEdit(edit, { label, dryRun, session, trace });
			for (const copy of specs.copies) console.log(describeSpecCopy(copy, dryRun));
		} catch (err) {
			if (err instanceof PlanEditError) usageError(err.message);
			throw err;
		}
	});
}

function runTask(sub: string | undefined, rest: readonly string[]): void {
	const { flags, positional } = parseFlags(rest);
	const [selector, newId] = positional;
	const progress = (text: string) => [`- [plan.ts] ${text}`];
	const common = { dryRun: flags['dry-run'], allowCrossPlan: flags['allow-cross-plan'], subplanChoice: subplanChoiceOf(flags) };
	let ops: PlanOp[];
	let label: string;
	let kind: EditScope = 'plan';
	switch (sub) {
		case 'add': {
			if (flags.scope !== undefined && !['strict', 'wildcard'].includes(flags.scope)) usageError('--scope must be strict or wildcard');
			const wildcard = flags.scope === 'wildcard';
			kind = wildcard ? 'wildcard' : 'plan';
			const fields = fieldsFromFlags(flags, { owner: wildcard ? 'wildcard' : 'plan', selfId: flags.id });
			if (!wildcard && (flags['applies-to'] !== undefined)) usageError('--applies-to only applies to --scope wildcard');
			const op: PlanOp & { op: 'add' } = { op: 'add', id: flags.id, ...fields, before: flags.before, after: flags.after };
			if (wildcard) {
				op.scope = 'wildcard';
				op.phase = flags.phase ?? WILDCARD_PHASE;
				op.applies_to = flags['applies-to'] ?? '*';
			}
			if (fields.depends !== undefined) op.depends_on = fields.depends;
			ops = [op];
			label = `task add ${wildcard ? 'wildcard:' : ''}${flags.id}`;
			break;
		}
		case 'edit': {
			if (!selector) usageError('usage: task edit <id|glob> [--title ...] [--owner ...] [--phase ...] [--depends a,b] [--gate ...]... [--path ...]... [--spec file.md] [--status ...] [--note ...] [--repo <name>] [--applies-to ...]');
			const targets = resolveTargets(selector, flags, { mutating: true });
			kind = targets.kind;
			ops = targets.ids.map((id): PlanOp => ({ op: 'edit', id, ...fieldsFromFlags(flags, { owner: kind === 'wildcard' ? 'wildcard' : 'plan', selfId: id }) }));
			label = `task edit ${targets.glob ? `${selector} (${targets.ids.length} tasks)` : selector}`;
			break;
		}
		case 'remove': {
			if (!selector) usageError('usage: task remove <id|glob> [--rewire-to <id>] [--yes]');
			const targets = resolveTargets(selector, flags, { mutating: true });
			kind = targets.kind;
			if (targets.glob && !flags.yes && !flags['dry-run']) usageError(`removing ${targets.ids.length} tasks by glob needs --yes (matched: ${targets.ids.join(', ')}); add --dry-run to preview`);
			ops = targets.glob ? [{ op: 'removeMany', ids: targets.ids, rewireTo: flags['rewire-to'] }] : [{ op: 'remove', id: targets.ids[0], rewireTo: flags['rewire-to'] }];
			label = `task remove ${targets.glob ? `${selector} (${targets.ids.length} tasks)` : selector}`;
			break;
		}
		case 'rename':
			if (!selector || !newId) usageError('usage: task rename <old> <new>');
			if (isGlob(selector) || isGlob(newId)) usageError('task rename takes exact ids, not globs');
			kind = parseRef(selector).plan === WILDCARD_PLAN ? 'wildcard' : 'plan';
			ops = [{ op: 'rename', from: parseRef(selector).id, to: newId }];
			label = `task rename ${selector} -> ${newId}`;
			break;
		case 'move':
			if (!selector) usageError('usage: task move <id> --before <id> | --after <id>');
			if (isGlob(selector)) usageError('task move takes one exact id, not a glob');
			kind = parseRef(selector).plan === WILDCARD_PLAN ? 'wildcard' : 'plan';
			ops = [{ op: 'move', id: parseRef(selector).id, before: flags.before, after: flags.after }];
			label = `task move ${selector} ${flags.before ? `before ${flags.before}` : `after ${flags.after}`}`;
			break;
		case 'split': {
			if (!selector || !flags.into) usageError('usage: task split <id> --into <file.json | inline JSON array of sub-tasks>');
			if (isGlob(selector)) usageError('task split takes one exact id, not a glob');
			kind = parseRef(selector).plan === WILDCARD_PLAN ? 'wildcard' : 'plan';
			const into = readJsonArg(flags.into, '--into');
			ops = [{ op: 'split', id: parseRef(selector).id, into }];
			label = `task split ${selector} into ${isList(into) ? into.length : '?'} tasks`;
			break;
		}
		default:
			usageError('usage: task add|edit|split|remove|rename|move ...  (see specs/core/data-and-inbox.md "Plan")');
	}
	runEdit(ops, label, { ...common, kind, logLines: kind === 'wildcard' ? [] : progress(`${label} (trace {trace})`) });
}

// set <id|glob>... <status> '<evidence>', start <id>... and finish <id>... all end here: one atomic edit over every task the selectors name (ids,
// globs, wildcard:<id>); a single strict id with no flags keeps the original `set` path (runSet).
function changeStatus(selectors: readonly string[], status: string | undefined, { evidence, worker = {}, flags, verb }: { evidence: string | undefined; worker?: Worker; flags: PlanFlags; verb: string }): void {
	if (!isManifestStatus(status)) usageError(`invalid status "${status}"; expected one of ${STATUS_VALUES.join(', ')}`);
	const resolved = selectors.map((selector) => resolveTargets(selector, flags, { mutating: true }));
	const [first] = resolved;
	if (first === undefined) usage();
	if (new Set(resolved.map((targets) => targets.kind)).size > 1) usageError('the selectors mix this plan\'s tasks with wildcard tasks: change one scope per call');
	const ids = [...new Set(resolved.flatMap((targets) => targets.ids))];
	const ops = ids.map((id): PlanOp => ({ op: 'edit', id, status, note: evidence, ...worker }));
	const detail = `${status}${worker.agent ? ` by ${worker.agent_kind === 'main' ? 'the main session' : `${worker.agent_kind} ${worker.agent}`}` : ''}${evidence ? `. ${evidence}` : ''}`;
	runEdit(ops, `${verb} ${selectors.join(' ')}${verb === 'set' ? ` ${status}` : ''}${ids.length > selectors.length ? ` (${ids.length} tasks)` : ''}`, { dryRun: flags['dry-run'], kind: first.kind, subplanChoice: subplanChoiceOf(flags), logLines: first.kind === 'wildcard' ? [] : [`- [plan.ts] ${verb} ${ids.join(', ')} -> ${detail} (trace {trace})`] });
}

// set <id> <id>... <status> '<evidence>': the status and the evidence are the last two arguments.
function runSetMany(selectors: readonly string[], status: string | undefined, evidence: string | undefined, rest: readonly string[]): void {
	// Nobody works a task that is put back to pending, so its link to a subagent or a session goes, as on finish.
	changeStatus(selectors, status, { evidence, ...(status === 'pending' ? { worker: { agent: '' } } : {}), flags: parseFlags(rest).flags, verb: 'set' });
}

// start <id>... [--agent <agent id or name>] ['<note>']: running, and which subagent works on it (shown on the board). Running tasks may be started
// again: that refreshes them, so a long task is not reported as stale. The note is the last argument when it names no task.
function runStart(rest: readonly string[]): void {
	const { flags, positional } = parseFlags(rest);
	const { selectors, note } = selectorsAndNote(positional, 'start <id>... [--agent <name> | --peer <session id> | --main] ["<note>"]');
	const plan = readPlanOrExit();
	const cards = selectors.filter((selector) => isVerifyCard(findTask(plan, selector)));
	if (cards.length) {
		const [card] = cards;
		if (selectors.length > 1 || card === undefined) usageError(`start a verify task on its own: ${cliCommand('plan', activePlanId)} start ${cards[0]} --agent <subagent>`);
		startCard(card, workerOf(flags), note);
		return;
	}
	changeStatus(selectors, 'running', { evidence: note, worker: workerOf(flags), flags, verb: 'start' });
	if (!flags['dry-run']) printImprovementStart(selectors);
}

// A started improvement task prints what the user said about its ticket (src/addons/improvement/start.ts); runEdit exits on a refusal, so this is reached only after a start.
function printImprovementStart(selectors: readonly string[]): void {
	if (!projectMode) return;
	const workspace = loadTaskWorkspace();
	const ids = new Set(selectors.flatMap((selector) => expandSelector(selector, workspace, activePlanId).map((match) => match.id)));
	const started = readPlanOrExit().tasks.filter((task) => ids.has(task.id) && task.kind === 'improvement');
	const comments = existsSync(COMMENTS_PATH) ? foldComments(readFileSync(COMMENTS_PATH, 'utf8')) : [];
	for (const line of improvementStartLines(started, ticketOf, comments, PLANS_BASE)) console.log(line);
}

// finish <id>... '<evidence>': done with evidence, and the subagent link is cleared.
function runFinish(rest: readonly string[]): void {
	const { flags, positional } = parseFlags(rest);
	if (positional.length < 2) usageError("usage: finish <id>... '<evidence>'");
	changeStatus(positional.slice(0, -1), 'done', { evidence: positional.at(-1), worker: { agent: '' }, flags, verb: 'finish' });
}

// Leading arguments that name tasks are selectors; one trailing argument that names none is the note.
function selectorsAndNote(positional: string[], usage: string): { selectors: string[]; note: string | undefined } {
	const workspace = loadTaskWorkspace();
	const names = (arg: string) => expandSelector(arg, workspace, activePlanId).length > 0;
	const last = positional.length - 1;
	const noteAt = positional.findIndex((arg) => !names(arg));
	if (positional.length === 0 || noteAt === 0 || (noteAt > 0 && noteAt !== last)) usageError(noteAt > 0 ? `"${positional[noteAt]}" names no task and is not the last argument. usage: ${usage}` : `usage: ${usage}`);
	return noteAt < 0 ? { selectors: positional, note: undefined } : { selectors: positional.slice(0, noteAt), note: positional[noteAt] };
}

function runApply(file: string | undefined, rest: readonly string[]): void {
	const { flags } = parseFlags(rest);
	if (!file) usageError('usage: apply <file.json> [--dry-run]   (file: { "ops": [ { "op": "add|edit|remove|rename|move|split", ... } ] })');
	const spec = readJsonArg(file, 'apply file');
	// The list itself, or an object holding it.
	const listed = isList(spec) ? spec : objectFields(spec)?.ops;
	if (!isList(listed) || listed.length === 0) usageError('apply file: expected { "ops": [ ... ] } with at least one operation');
	// An operation that is not an object (JSON null) reads as an empty one, which applyOps refuses like any operation it does not know.
	const operations: unknown[] = listed.map((op) => jsonObject(op) ?? {});
	// The operations are in PlanOp's shape (specs/core/plans-and-sessions.md): applyOps refuses an unknown one and the plan it would produce
	// (validatePlan) before anything is written.
	const ops = operations as PlanOp[];
	const label = `apply ${path.basename(file)} (${ops.length} operation${ops.length === 1 ? '' : 's'})`;
	const describe = (view: OpView) => `${view.op}${view.id ?? view.from ? ` ${view.id ?? view.from}` : ''}`;
	runEdit(ops, label, { dryRun: flags['dry-run'], allowCrossPlan: flags['allow-cross-plan'], subplanChoice: subplanChoiceOf(flags), logLines: [`- [plan.ts] ${label}: ${ops.map(describe).join(', ')} (trace {trace})`] });
}

function runMarkers(sub: string | undefined, rest: readonly string[]): void {
	const { flags } = parseFlags(rest);
	locked(() => {
		const { session, trace } = callerOrFail();
		const markdown = readMarkdown();
		if (markdown === null) usageError('this plan has no plan markdown to put markers in');
		const plan = readPlanOrExit();
		try {
			let next: string;
			if (sub === 'init') {
				if (!flags.phase) usageError('usage: markers init --phase "Phase 5"');
				next = regenerateMarkedTables(initPhaseMarkers(markdown, flags.phase), plan).text;
			} else if (sub === 'sync') {
				next = regenerateMarkedTables(markdown, plan).text;
			} else usageError('usage: markers init --phase "<Phase N>" | markers sync   [--dry-run]');
			if (flags['dry-run']) {
				console.log('dry run: markers (nothing was written)');
				for (const line of lineDiff(markdown, next)) console.log(line);
				return;
			}
			if (next !== markdown) writeFileAtomic(PLAN_MD_PATH, next);
			appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'plan.markers', target: 'plan', detail: sub === 'init' ? `init ${flags.phase}` : 'sync' });
			console.log(`markers ${sub}${flags.phase ? ` ${flags.phase}` : ''}: ${next === markdown ? 'already up to date' : 'plan markdown updated'}  (trace ${trace})`);
		} catch (err) {
			if (err instanceof PlanEditError) usageError(err.message);
			throw err;
		}
	});
}

// Read-only: selectors may be qualified and may cross plans (alpha:5-*, wildcard:*, *:smoke-*).
const taskLabel = (match: TaskMatch): string => (match.plan === activePlanId ? match.id : `${match.plan}:${match.id}`);

// A matched task's list: the wildcard tasks, or its plan's (a match always names a plan of the workspace).
const scopeOf = (workspace: Workspace, plan: string): TaskList => (plan === WILDCARD_PLAN ? workspace.wildcards : workspace.plans.get(plan) ?? { tasks: [] });

function runShow(selector: string | undefined): void {
	if (!selector) usageError('usage: show <id|glob>   (qualified: alpha:5-9, wildcard:smoke, *:smoke-*)');
	const workspace = loadTaskWorkspace();
	const matches = expandSelector(selector, workspace, activePlanId);
	if (matches.length === 0) usageError(`no task matches "${selector}"`);
	for (const match of matches) {
		const doc = scopeOf(workspace, match.plan);
		const task = doc.tasks.find((entry) => entry.id === match.id);
		console.log(`# ${taskLabel(match)}`);
		// An archived task (done for weeks) is a short row on the board: its full row is read back from board-archive/ (storage/board-archive.ts).
		const archivedFrom = task?.archived;
		console.log(JSON.stringify(task && archivedFrom ? hydrateTask(match.plan === WILDCARD_PLAN ? planDir : extraPlanDir(PLANS_BASE, match.plan), task) : task, null, 2));
		if (archivedFrom) console.log(`(archived ${archivedFrom}: the board keeps a short row, the full one is in board-archive/${archivedFrom}.json)`);
		const dependents = doc.tasks.filter((entry) => (entry.depends_on ?? []).includes(match.id)).map((entry) => entry.id);
		console.log(`\ndepended on by: ${dependents.length ? dependents.join(', ') : '(nothing)'}\n`);
	}
}

// Done tasks older than the latest active month keep a short row on the board and their full row moves to board-archive/YYYY-MM.json (storage/archive.ts, the
// rule in storage/archive-policy.ts, specs/core/archive.md): nothing is deleted, counts and dependencies read the short row as before, and a task sent back
// from done gets its full row back. There is no count to pass: the window is cut from the project's last activity, not from today.
function runArchive(rest: readonly string[]): void {
	const { flags } = parseFlags(rest);
	if (flags.weeks !== undefined) usageError('usage: archive [--dry-run]   (there is no age to pass: everything in the latest active month stays live, see specs/core/archive.md)');
	return locked(() => {
		const now = new Date();
		const { candidates, stateOnly } = boardPlanFor(PLANS_BASE, planDir, projectMode ? 'project' : 'plan');
		const months = [...new Set(candidates.map((candidate) => candidate.month))].sort();
		if (!candidates.length && !stateOnly.length) {
			console.log('nothing to archive: every done task is in the latest active month');
			return;
		}
		const saved = candidates.reduce((sum, { task, state: row }) => sum + JSON.stringify(task).length - JSON.stringify(shortTask(task, '2000-01')).length + (row ? JSON.stringify(row).length - JSON.stringify(shortState(row, '2000-01')).length : 0), 0);
		console.log(`${flags['dry-run'] ? 'would archive' : 'archiving'} ${candidates.length} done task(s) older than the latest active month into board-archive/ (${months.join(', ') || 'none'}), about ${saved} bytes leave plan.json and state.json`);
		if (flags['dry-run']) return;
		const { session, trace } = callerOrFail();
		// The full rows are written first: a stop before the board is rewritten loses nothing and a rerun archives the rest.
		applyBoardArchive(planDir, candidates, stateOnly, now);
		appendHistory(HISTORY_PATH, { at: now.toISOString(), plan: activePlanId, op: 'board.archive', detail: `${candidates.length} done tasks older than the latest active month: ${months.join(', ')}`, session, trace });
		appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'plan.archive', target: 'plan', detail: `${candidates.length} done tasks into board-archive/` });
		console.log(`archived ${candidates.length} task(s)  (trace ${trace})`);
	});
}

function runTasks(rest: readonly string[]): void {
	const { flags } = parseFlags(rest);
	const workspace = loadTaskWorkspace();
	const selector = flags.id ?? '*';
	const matches = expandSelector(selector, workspace, activePlanId);
	// Default view = this plan plus the wildcard tasks that apply to it (what the Plan view shows).
	const visible = flags.id && (parseRef(selector).plan !== null) ? matches : [...matches, ...(parseRef(selector).plan === null ? candidates(workspace, WILDCARD_PLAN).filter(({ task }) => appliesTo(task, activePlanId)).filter(({ task }) => globToRegExp(selector).test(task.id)).map(({ plan, task }) => ({ plan, id: task.id })) : [])];
	const rows = visible
		.flatMap((match) => {
			const task = scopeOf(workspace, match.plan).tasks.find((entry) => entry.id === match.id);
			return task ? [{ match, task }] : [];
		})
		.filter(({ task }) => (!flags.phase || task.phase === flags.phase) && (!flags.status || task.status === flags.status) && (!flags.owner || task.owner === flags.owner));
	if (flags.json) {
		console.log(JSON.stringify(rows.map(({ match, task }) => ({ ...task, scope: task.scope ?? 'strict', plan: match.plan === WILDCARD_PLAN ? null : match.plan })), null, 2));
		return;
	}
	for (const { match, task } of rows) console.log(`${taskLabel(match)}\t${task.phase}\t${task.status}\t${task.owner}\t${task.title}${task.repo ? `\t[repo ${task.repo}]` : ''}${(task.depends_on ?? []).length ? `\t(after ${(task.depends_on ?? []).join(', ')})` : ''}`);
	if (rows.length === 0) console.log('(no tasks match)');
}

// `note` = `log` plus a line in the plan markdown's Progress Log.
function runNote(kind: string | undefined, text: string | undefined, rest: readonly string[]): void {
	const { flags } = parseFlags(rest);
	if (!kind || !text) usageError("usage: note '<kind>' '<text>' [--dry-run]");
	if (!isLogKind(kind)) usageError(`invalid kind "${kind}"; expected one of ${LOG_KINDS.join(', ')}`);
	locked(() => {
		const { session, trace } = callerOrFail({ allowUnderAsk: true });
		const now = new Date().toISOString();
		const line = `- [plan.ts note:${kind}] ${text} (trace ${trace})`;
		const markdown = readMarkdown();
		const nextMarkdown = markdown === null ? null : appendProgressLogLine(markdown.split('\n'), now.slice(0, 10), line).join('\n');
		if (flags['dry-run']) {
			console.log('dry run: note (nothing was written)');
			console.log(`+ state.json log: ${kind}: ${text}`);
			if (markdown !== null && nextMarkdown !== null) for (const diffLine of lineDiff(markdown, nextMarkdown)) console.log(diffLine);
			return;
		}
		const state = readStateOrEmpty();
		state.log = state.log ?? [];
		state.log.unshift({ at: now, kind, text, trace, session });
		saveState(STATE_PATH, state);
		appendVerifyLogRow(VERIFY_LOG_PATH, { date: now.slice(0, 10), task: '-', iteration: '-', verdict: kind, notes: text });
		if (nextMarkdown !== null) writeFileAtomic(PLAN_MD_PATH, nextMarkdown);
		appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'plan.log', target: 'log', detail: `${kind}: ${text}` });
		console.log(`noted (${kind}): ${text}  (trace ${trace}; state.json log${nextMarkdown !== null ? ' and plan Progress Log' : ''})`);
	});
}

// --- verify tasks: start <card>, verify <card> ------------------------------------------------------------------------------------
//
// A card's status and verify state change only here. Every change is written the way `set` writes one task: plan.json, the state.json rows,
// the plan markdown row and Progress Log line, the status doc, history and one trace event.

type Card = ManifestTask & { verify: VerifyCard };

const planCommand = (): string => cliCommand('plan', activePlanId);

function cardOrFail(plan: PlanManifest, id: string | undefined): Card {
	if (!id) usageError("usage: verify <card> --results <file.json> | --accept '<why>' --item <q> | --stop '<why>' --item <q> | --rounds +N --item <q> | --reset --item <q>");
	const task = findTask(plan, id);
	if (!task) fail(`unknown task id: ${id}`);
	const verify = task.verify;
	if (!isVerifyCard(task) || !verify) usageError(`task ${id} is not a verify task (add one with task add --id <card> --verify <task ids>)`);
	return Object.assign(task, { verify });
}

/** The folder of every repo the plan's tasks name, sorted by repo name, with the home where a task names none; the home alone for a plan that names none. */
function planRepoFolders(plan: PlanManifest): string[] {
	const named = [...new Set(plan.tasks.flatMap((task) => (task.repo ? [task.repo] : [])))].sort();
	const folders = named.flatMap((name) => repoPath(PLANS_BASE, activePlanId, name) ?? []);
	const homeNeeded = named.length === 0 || plan.tasks.some((task) => !task.repo);
	return folders.length === 0 || homeNeeded ? [...new Set([repoRoot, ...folders])] : folders;
}

/** The fingerprint of the code and the plan's docs, without the files plan.ts itself rewrites. */
function fingerprintNow(plan: PlanManifest): string | null {
	return codeFingerprint({ repoRoot, repoRoots: planRepoFolders(plan), exclude: [PLANS_BASE, PLAN_MD_PATH, HISTORY_PATH, VERIFY_LOG_PATH], docsDir: docsHomeOf(PLANS_BASE, activePlanId).dir });
}

const isInside = (folder: string, file: string): boolean => {
	const relative = path.relative(folder, file);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

function clearWorker(task: ManifestTask): void {
	delete task.agent;
	delete task.agent_since;
	delete task.agent_kind;
}

function writeCardChanges(plan: PlanManifest, changed: readonly ManifestTask[], { history, action, card, detail, session, trace }: CallerIds & { history: Record<string, unknown>[]; action: string; card: string; detail: string }): void {
	const now = new Date().toISOString();
	savePlan(PLAN_PATH, plan);
	for (const record of history) appendHistory(HISTORY_PATH, { at: now, plan: activePlanId, ...record, session, trace });
	const state = readStateOrEmpty();
	for (const task of changed) syncStateTask(state, task);
	saveState(STATE_PATH, state);
	if (PLAN_MD_PATH) for (const task of changed) updatePlanMarkdown(PLAN_MD_PATH, task, now);
	refreshMarkedTables(plan);
	refreshStatusDoc(plan);
	appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action, target: `state:tasks:${card}`, detail });
}

/**
 * The card stops looping: it waits on the user with one question item (in this plan's inbox, under the caller's session and trace) whose
 * options are the commands that carry out each answer. -> the item id.
 */
function askUserAboutCard(card: Card, reason: string, gates: readonly CardGate[], { session, trace }: CallerIds): string {
	const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
	try {
		const title = `Verify task ${card.id} stopped: what next?`;
		const id = store.addItem({ kind: 'question', title, body: `Verify task ${card.id} stopped: ${reason}.`, trace, session, task: card.id });
		const command = (answer: string) => `${planCommand()} verify ${card.id} ${answer} --item ${id} --trace ${trace}`;
		store.updatePendingItem(id, { body: stopQuestionBody({ card, reason, gates, command }) });
		appendTraceEvent(planDir, { trace, plan: activePlanId, actor: 'agent', session, action: 'item.add', target: `pending:${id}`, detail: `question: ${title}` });
		card.verify.state = 'waiting-user';
		card.verify.question = id;
		card.status = 'waiting-user';
		card.outcome = card.evidence = `stopped: ${reason}. Waiting on the user (question ${id})`;
		clearWorker(card);
		return id;
	} finally {
		store.close();
	}
}

// start <card> --agent <name>: the card runs in a fresh subagent, after the loop check; its snapshot lets `verify --results` refuse results
// about work that changed since.
function startCard(id: string, worker: Worker, note: string | undefined): void {
	locked(() => {
		const caller = callerOrFail();
		if (worker.agent_kind !== 'subagent' || !worker.agent) usageError(`a verify task runs in a fresh subagent: ${planCommand()} start ${id} --agent <subagent name> (not --main: never in your own context; not --peer: a peer's worktree is not the tree to check)`);
		const plan = readPlanOrExit();
		const card = cardOrFail(plan, id);
		const relocked = card.verify.state === 'passed' || card.verify.state === 'accepted' || card.verify.state === 'stopped' ? null : relockIfReopened(card);
		if (relocked) {
			writeCardChanges(plan, [card], { ...caller, card: id, action: 'plan.verify.escalate', detail: `locked again: autopilot's unlock reopened by the user (question ${relocked})`, history: [{ op: 'verify.escalate', id, round: card.verify.round, reason: 'autopilot unlock reopened', question: relocked }] });
			fail(`verify task ${id} is locked again: the user moved autopilot's unlock (question ${relocked}) back to review. It waits on their answer; carry on with other work.`);
		}
		const { state } = card.verify;
		if (state === 'passed' || state === 'accepted' || state === 'stopped') fail(`verify task ${id} is closed (${state})`);
		if (state === 'waiting-user') fail(`verify task ${id} waits on the user (question ${card.verify.question ?? '?'}): carry out their answer with ${planCommand()} verify ${id} ... --item ${card.verify.question ?? '<question>'}`);
		const waiting = (card.depends_on ?? []).filter((dep) => findTask(plan, dep)?.status !== 'done');
		if (waiting.length) fail(`verify task ${id} waits on ${waiting.join(', ')} (not done)`);
		const gates = cardGates(plan, card);
		if (gates.length === 0) usageError(`verify task ${id} has nothing to check: give it or its tasks gates (${planCommand()} task edit <task> --gate '\`<command>\`' or --gate '<what to read for>')`);
		const current = { gates: gatesHash(gates), code: fingerprintNow(plan) };
		const stop = stopBeforeStart(card.verify, current);
		if (stop) {
			const item = askUserAboutCard(card, stop, gates, caller);
			writeCardChanges(plan, [card], { ...caller, card: id, action: 'plan.verify.escalate', detail: `stopped: ${stop}; question ${item}`, history: [{ op: 'verify.escalate', id, round: card.verify.round, reason: stop, question: item }] });
			console.log(`verify task ${id} stopped before round ${card.verify.round + 1}: ${stop}.\nIt waits on the user: question ${item} is in Pending review. Tell the user in one line, then carry out their answer (the question lists the commands).`);
			process.exit(1);
		}
		const now = new Date().toISOString();
		card.verify.snapshot = { at: now, gates: current.gates, code: current.code, tasks: Object.fromEntries(card.verify.checks.map((check) => [check, findTask(plan, check)?.updatedAt ?? ''])) };
		card.verify.state = 'running';
		card.status = 'running';
		card.agent = worker.agent;
		card.agent_since = now;
		delete card.agent_kind;
		if (note !== undefined) card.outcome = card.evidence = note;
		card.updatedAt = now;
		const round = card.verify.round + 1;
		writeCardChanges(plan, [card], { ...caller, card: id, action: 'plan.verify.start', detail: `round ${round} of ${card.verify.max_rounds} by subagent ${worker.agent}`, history: [{ op: 'verify.start', id, round, agent: worker.agent }] });
		console.log(`start ${id}: verify round ${round} of ${card.verify.max_rounds} by subagent ${worker.agent}  (trace ${caller.trace})`);
		console.log(`brief for the subagent: ${planCommand()} spec ${id}`);
		console.log(`then save its JSON outside the project and record it: ${planCommand()} verify ${id} --results "\${TMPDIR:-/tmp}/${id}-results.json" --trace ${caller.trace}`);
	});
}

function runVerify(id: string | undefined, rest: readonly string[]): void {
	const { flags } = parseFlags(rest);
	const given = [flags.results !== undefined, flags.accept !== undefined, flags.stop !== undefined, flags.rounds !== undefined, flags.reset === true].filter(Boolean).length;
	if (given !== 1) usageError("usage: verify <card> --results <file.json>  |  --accept '<why>' --item <q>  |  --stop '<why>' --item <q>  |  --rounds +N --item <q>  |  --reset --item <q>   (one of them)");
	locked(() => {
		const caller = callerOrFail();
		const plan = readPlanOrExit();
		const card = cardOrFail(plan, id);
		if (flags.results !== undefined) recordCardResults(plan, card, flags.results, caller);
		else answerForUser(plan, card, flags, caller);
	});
}

// verify <card> --results <file.json>: the subagent's verdicts for this round.
function recordCardResults(plan: PlanManifest, card: Card, file: string, caller: CallerIds): void {
	const snapshot = card.verify.snapshot;
	const restart = `run it again: ${planCommand()} start ${card.id} --agent <subagent>`;
	if (card.verify.state !== 'running' || !snapshot) fail(`verify task ${card.id} is not running: start it first (${planCommand()} start ${card.id} --agent <subagent>)`);
	const gates = cardGates(plan, card);
	if (gatesHash(gates) !== snapshot.gates) fail(`the gates of verify task ${card.id} changed since it started, so these results are about other gates: ${restart}`);
	for (const check of card.verify.checks) {
		if ((findTask(plan, check)?.updatedAt ?? '') !== snapshot.tasks[check]) fail(`task ${check} changed since verify task ${card.id} started, so these results may be about older work: ${restart}`);
	}
	// A results file in the project would count as a change to the work it reports on (the fingerprint sees untracked files).
	if (planRepoFolders(plan).some((folder) => isInside(folder, path.resolve(file))) && !isInside(PLANS_BASE, path.resolve(file))) usageError(`save the results outside the project (for example "\${TMPDIR:-/tmp}/${card.id}-results.json"): a file in it counts as a change to the work it checks`);
	const checked = checkResults(readJsonArg(file, '--results'), gates);
	if (!checked.ok) usageError(`--results ${file}:\n${checked.error}`);
	const now = new Date().toISOString();
	const code = fingerprintNow(plan);
	const treeChanged = snapshot.code !== null && code !== null && snapshot.code !== code;
	const outcome = recordRound(card, gates, checked.results, { at: now, code, treeChanged });
	const changed: ManifestTask[] = [card];
	const history: Record<string, unknown>[] = [{ op: 'verify.result', id: card.id, round: outcome.round.round, verdict: outcome.round.verdict, failing: outcome.round.failing, unsure: outcome.round.unsure }];
	for (const [taskId, note] of outcome.rerun) {
		const task = findTask(plan, taskId);
		if (!task) continue;
		history.push({ id: taskId, from: task.status, to: 'needs-rerun', evidence: note });
		task.status = 'needs-rerun';
		task.outcome = task.evidence = note;
		task.updatedAt = now;
		changed.push(task);
	}
	if (outcome.round.verdict === 'pass') {
		for (const check of card.verify.checks) {
			const task = findTask(plan, check);
			if (!task || task.status !== 'done') continue;
			task.verified_by = verifiedByLabel(card.id, outcome.round.round);
			changed.push(task);
		}
	}
	card.status = outcome.cardStatus === 'waiting-user' ? 'pending' : outcome.cardStatus;
	card.outcome = card.evidence = outcome.cardEvidence;
	card.updatedAt = now;
	clearWorker(card);
	let item: string | null = null;
	if (outcome.stop) {
		item = askUserAboutCard(card, outcome.stop, gates, caller);
		history.push({ op: 'verify.escalate', id: card.id, round: card.verify.round, reason: outcome.stop, question: item });
	}
	appendVerifyLogRow(VERIFY_LOG_PATH, { date: now.slice(0, 16).replace('T', ' ') + 'Z', task: card.id, iteration: `round ${outcome.round.round}`, verdict: outcome.round.verdict, notes: `failing ${outcome.round.failing.join(', ') || 'none'}; unsure ${outcome.round.unsure.join(', ') || 'none'}` });
	writeCardChanges(plan, changed, { ...caller, card: card.id, action: 'plan.verify.result', detail: `round ${outcome.round.round}: ${outcome.round.verdict}${item ? `; stopped, question ${item}` : ''}`, history });
	console.log(`verify ${card.id} round ${outcome.round.round} of ${card.verify.max_rounds}: ${outcome.round.verdict}  (trace ${caller.trace})`);
	if (outcome.round.verdict === 'pass') console.log(`verify task ${card.id} passed: it is done.`);
	for (const [taskId] of outcome.rerun) console.log(`task ${taskId} is back to needs-rerun: fix it, finish it again, then run the verify task again with a fresh subagent`);
	for (const repeated of repeatedGates(card).filter((entry) => outcome.round.failing.includes(entry.gate))) console.log(repeatedGateLine(repeated));
	if (outcome.round.unsure.length || outcome.round.note) console.log(`unsure: ${[...outcome.round.unsure, ...(outcome.round.note ? [outcome.round.note] : [])].join(', ')}; check why before the next round (a command it may not run, a missing tool)`);
	if (item) console.log(`it stopped: ${outcome.stop}. It waits on the user: question ${item} is in Pending review; tell the user in one line, then carry out their answer.`);
}

// verify <card> --accept|--stop|--rounds|--reset --item <q>: the user's answer to the verify task's question, carried out by the main session. The
// question must have left Pending review (only the user moves an item to pickup), so an agent cannot answer it for the user.
/**
 * `verify <card> --rounds +1 --item <q>` while q is still in Pending review: with the user's autopilot switch on for the plan's project, autopilot
 * may take the question's recommended option (one more round) unless the stop is a loop (specs/core/plans-and-sessions.md, "Verify tasks"). A take
 * archives the question as taken by autopilot, so the answer below reads it as answered; a wait stops here with the reason. Off: nothing changes.
 */
function autopilotUnlock(card: Card, question: string): void {
	const store = createPendingStore({ root: planDir, dbPath: '', useDb: false });
	try {
		if (store.readItem(question)?.status !== 'pending') return;
		const rounds = card.verify.rounds;
		const gate = runAutopilotVerifyGate({
			dataBase: PLANS_BASE,
			planId: activePlanId,
			planDir,
			commentsPath: COMMENTS_PATH,
			repoRoot: activeRepoRoot,
			repoFolder: activeRepoRoot,
			itemId: question,
			task: card.id,
			stopReason: /^stopped: (.*?)\. Waiting on the user/.exec(card.outcome ?? '')?.[1] ?? card.outcome ?? '',
			failing: rounds.at(-1)?.failing ?? [],
			previousFailing: rounds.at(-2)?.failing ?? [],
			now: new Date(),
			archive: (option) => {
				const archived = store.discard(question, { outcome: 'autopilot', reason: takenReason(option) });
				return archived.ok ? { ok: true } : { ok: false, error: archived.error };
			},
		});
		if (gate.state === 'wait') {
			store.recordWaited(question, gate.reason, new Date(), { rule: gate.rule, verdict: gate.verdict, matched: gate.matched });
			fail(`autopilot is on for project ${gate.project}: question ${handedOverLine(question, gate, cliCommand('pending', activePlanId))} (verify task ${card.id}). Carry on with other work.`);
		}
		if (gate.state === 'took') console.log(`autopilot took option "${gate.option}" for question ${question} of verify task ${card.id}: it is unlocked for one more round. If the user moves the question back to review, the verify task is locked again.`);
	} finally {
		store.close();
	}
}

function answerForUser(plan: PlanManifest, card: Card, flags: PlanFlags, caller: CallerIds): void {
	const question = card.verify.question;
	if (flags.item === undefined) usageError(`--accept, --stop, --rounds and --reset carry out the user's answer: add --item ${question ?? '<the card\'s question>'}`);
	if (card.verify.state !== 'waiting-user' || !question) fail(`verify task ${card.id} is not waiting on the user (${card.verify.state}); only a card that stopped and asked the user takes an answer`);
	if (flags.item !== question) fail(`${flags.item} is not the question of verify task ${card.id} (that is ${question})`);
	if (flags.rounds?.trim() === '+1') autopilotUnlock(card, question);
	const found = answeredQuestion(planDir, COMMENTS_PATH, question, 'ask the user again in chat, or withdraw and re-run the verify task');
	if (!found.ok) fail(found.message);
	if (answerConsumed(planDir, question)) fail(`question ${question} already raised the plan's cap: an answer serves one purpose, so ask the user again in chat, or withdraw and re-run the verify task`);
	const { words } = found;
	const chosen: CardAnswer = flags.accept !== undefined ? 'accept' : flags.stop !== undefined ? 'stop' : flags.rounds !== undefined ? 'rounds' : 'reset';
	const refusal = answerRefusal(words, chosen, flags.rounds?.trim());
	if (refusal) fail(`${refusal}.\nTo ask again: ${cliCommand('pending', activePlanId)} review ${question} --note "<which option?>"`);
	const theirWords = words ? ` (the user's words: "${words.replace(/\s+/g, ' ').trim().slice(0, 300)}")` : found.outcome === 'autopilot' ? ' (taken by autopilot while the switch was on: the default)' : ' (the user completed it with no note: the default)';

	const now = new Date().toISOString();
	const changed: ManifestTask[] = [card];
	let answer: string;
	if (flags.accept !== undefined || flags.stop !== undefined) {
		const accepting = flags.accept !== undefined;
		const why = (flags.accept ?? flags.stop ?? '').trim();
		if (!why) usageError(`--${accepting ? 'accept' : 'stop'} needs the user's reason`);
		card.verify.state = accepting ? 'accepted' : 'stopped';
		card.status = 'done';
		answer = accepting ? `accepted by the user (question ${question}): ${why}` : `verification stopped by the user (question ${question}): ${why}`;
		if (accepting) {
			for (const check of card.verify.checks) {
				const task = findTask(plan, check);
				if (task?.status !== 'needs-rerun' || !(task.outcome ?? '').startsWith(`failed verification (card ${card.id},`)) continue;
				task.status = 'done';
				task.outcome = task.evidence = `accepted as it is by the user with verify task ${card.id} (question ${question})`;
				task.updatedAt = now;
				changed.push(task);
			}
		}
	} else if (flags.rounds !== undefined) {
		const raw = flags.rounds.trim();
		const amount = /^\+?\d+$/.test(raw) ? Number(raw.replace('+', '')) : Number.NaN;
		const rounds = raw.startsWith('+') ? card.verify.max_rounds + amount : amount;
		if (!Number.isInteger(rounds) || amount < 1 || rounds <= card.verify.round || rounds > MAX_VERIFY_ROUNDS) usageError(`--rounds takes +N (more rounds) or N (the new limit), above the ${card.verify.round} rounds already run and at most ${MAX_VERIFY_ROUNDS}`);
		card.verify.max_rounds = rounds;
		card.verify.state = 'open';
		card.verify.allow_unchanged = true;
		card.status = 'pending';
		answer = `the user gave more rounds (question ${question}): the limit is now ${rounds}`;
	} else {
		card.verify.round = 0;
		card.verify.state = 'open';
		card.verify.allow_unchanged = true;
		card.status = 'pending';
		answer = `the user asked to change the gates (question ${question}): the gates are unlocked and the card runs again from round 1`;
	}
	delete card.verify.question;
	answer += theirWords;
	card.outcome = card.evidence = answer;
	card.updatedAt = now;
	const history = [{ op: 'verify.answer', id: card.id, question, answer }, ...changed.slice(1).map((task) => ({ id: task.id, from: 'needs-rerun', to: 'done', evidence: task.evidence }))];
	// Claimed under the cap lock before anything is written: a cap raise racing for the same answer cannot also use it.
	if (!claimAnswer(planDir, question)) fail(`question ${question} was just used to raise the plan's cap: an answer serves one purpose, so ask the user again in chat, or withdraw and re-run the verify task`);
	writeCardChanges(plan, changed, { ...caller, card: card.id, action: 'plan.verify.answer', detail: answer, history });
	console.log(`verify task ${card.id}: ${answer}  (trace ${caller.trace})`);
	// pending.ts done refuses while a comment is open: an answer given as a comment is answered and the item archived in one close.ts call.
	const answeredInComments = found.commentsOpen;
	console.log(answeredInComments ? `then answer the user's comment and archive the question: ${cliCommand('close', activePlanId)} resolve ${question} "<what you did>"` : `then archive the question: ${cliCommand('pending', activePlanId)} done ${question}`);
}

// After `set`, keep any marked phase table in step with plan.json too.
function refreshMarkedTables(plan: PlanManifest): void {
	const markdown = readMarkdown();
	if (markdown === null) return;
	try {
		const { text } = regenerateMarkedTables(markdown, plan);
		if (text !== markdown) writeFileAtomic(PLAN_MD_PATH, text);
	} catch (err) {
		if (!(err instanceof PlanEditError)) throw err;
		console.error(`warning: ${err.message}`);
	}
}

// A task that ends (finish, set done, task remove) frees the worktrees its workers held: the ones whose owner is now done are removed or, when they hold
// work that is not in main, asked about (specs/setup/worktrees.md, "Worktree lifecycle"). A dry run changes nothing, so it tears nothing down.
async function afterTerminal(): Promise<void> {
	if (args.includes('--dry-run')) return;
	await teardownScope(PLANS_BASE, callerOrFail(), projectMode ? projectScope(activeProjectId) : activePlanId);
}

switch (command) {
	case 'status':
		runStatus();
		break;
	case 'ready':
		runReady();
		break;
	case 'drift':
		process.exit(printDrift() ? 0 : 1);
	case 'rework':
		runRework();
		break;
	case 'spec':
		runSpec(args[0]);
		break;
	case 'set': {
		const positional = parseFlags(args).positional;
		const first = args[0];
		if (positional.length >= 4 && isManifestStatus(positional.at(-2))) runSetMany(positional.slice(0, -2), positional.at(-2), positional.at(-1), args.filter((arg) => arg.startsWith('--') || !positional.includes(arg)));
		else if (first && (isGlob(first) || first.includes(':') || args.slice(3).some((arg) => arg.startsWith('--')))) runSetMany([first], args[1], args[2], args.slice(3));
		else runSet(args[0], args[1], args[2]);
		if (args.includes('done')) await afterTerminal();
		break;
	}
	case 'start':
		runStart(args);
		break;
	case 'finish':
		runFinish(args);
		await afterTerminal();
		break;
	case 'log':
		runLog(args[0], args[1]);
		break;
	case 'note':
		runNote(args[0], args[1], args.slice(2));
		break;
	case 'task':
		runTask(args[0], args.slice(1));
		if (args[0] === 'remove') await afterTerminal();
		break;
	case 'apply':
		runApply(args[0], args.slice(1));
		break;
	case 'markers':
		runMarkers(args[0], args.slice(1));
		break;
	case 'show':
		runShow(args[0]);
		break;
	case 'tasks':
		runTasks(args);
		break;
	case 'archive':
		runArchive(args);
		break;
	case 'verify':
		runVerify(args[0], args.slice(1));
		break;
	default:
		usage();
}
