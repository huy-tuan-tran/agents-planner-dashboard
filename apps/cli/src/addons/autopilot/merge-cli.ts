// merge.ts's body (the entry file apps/cli/merge.ts says what the command does): the autopilot add-on's merge into main.

import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { flagValue, flagValues } from '@agent-planner/core/domain/cli-args.ts';
import { commentsOfItem } from '@agent-planner/core/domain/comment-groups.ts';
import { appendTraceEvent, newTraceId, parseCaller, readTraceEvents, waitingPickupTraces } from '@agent-planner/core/domain/trace.ts';
import { embedLocalImages } from '@agent-planner/core/storage/attachments.ts';
import { autopilotState } from '@agent-planner/core/storage/autopilot-switch.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { dataDir, projectDir, projectScope } from '@agent-planner/core/storage/locations.ts';
import { projectExists } from '@agent-planner/core/storage/membership.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { PLAN_ID_RE, listPlanIds, planPaths } from '@agent-planner/core/storage/plans.ts';
import { autopilotAddonOn } from './addon-on.ts';
import { askClickProof, clickProofTarget } from './click-proof.ts';
import type { ProofQuestion } from './click-proof.ts';
import { approvalDigest } from '@agent-planner/core/storage/approval-click.ts';
import { autopilotStateFolder, projectOfPlan } from './gate.ts';
import { underAskRefusal } from '../../ask-guard.ts';
import { loadComments } from '../../comment-close.ts';
import { linkedWorktreeRefusal } from '../../main-checkout-guard.ts';
import { dashboardHome } from '../../dashboard-repo.ts';
import { mergeSettingsOf } from './merge-commands.ts';
import { recordRepoOf } from './merge-record-repo.ts';
import { approvalLine, proofFromDir, recordTraceArgs, recordTraceCheck, runAutopilotMerge } from './merge-run.ts';
import { taskStatus } from '../../task-link.ts';
import { teardownAfterMerge } from '../../worktree-run.ts';
import type { MergeApproval, RunStep } from './merge-run.ts';
import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';

const USAGE =
	'usage: merge.ts <task> --branch <branch> (--plan <id> | --project <id>) --title "<card title>" (--summary "<text>" | --summary-file <path>) --eval "<compare line>"|"not needed"|"deferred" --stop-kinds none|<kinds> --beyond "<list>"|none (--trace <id|new> [--from <trace> | --root] | --follows <item>) [--proof <png|jpg|webp> [--proof-caption "<text>"]]... [--proof-dir <folder>] [--no-proof "<why>"] [--approved <card>] [--session <id>] [--repo-dir <path>]';
const VALUE_FLAGS = ['--branch', '--plan', '--project', '--title', '--summary', '--summary-file', '--eval', '--stop-kinds', '--beyond', '--repo-dir', '--follows', '--proof', '--proof-caption', '--proof-dir', '--no-proof', '--approved'];
// A full test run or build can take minutes; a step that outlives this is stopped and counts as failed.
const STEP_TIMEOUT_MS = 30 * 60 * 1000;
const STEP_MAX_BUFFER = 64 * 1024 * 1024;

function usage(message: string): never {
	console.error(`${message}\n${USAGE}`);
	process.exit(2);
}

const caller = parseCaller(process.argv.slice(2));
const args = caller.args;
const positionals = args.filter((arg, index) => !arg.startsWith('--') && !VALUE_FLAGS.includes(args[index - 1] ?? ''));
const task = positionals[0] ?? '';
if (!task || positionals.length > 1) usage('merge.ts takes one task id');
const branch = flagValue(args, '--branch') ?? '';
if (!branch || branch.startsWith('-')) usage('merge.ts needs --branch <the branch to merge>');
const follows = flagValue(args, '--follows');
if (!caller.trace && follows === undefined) usage('merge.ts needs --trace <id|new> (or --follows <item>): the record card is written under it, as pending.ts add review takes it');
if (!caller.session) usage('merge.ts needs a session id: run it in a Claude Code session, or pass --session <id>');
const delegated = delegateRefusal('merges');
if (delegated) {
	console.error(delegated);
	process.exit(1);
}

const planFlag = flagValue(args, '--plan');
const projectFlag = flagValue(args, '--project');
if ((planFlag === undefined) === (projectFlag === undefined)) usage('merge.ts needs the task\'s owner: --plan <id> or --project <id>');
let base: string;
try {
	base = dataDir();
} catch (err) {
	usage(errorMessage(err));
}
const scopeId = planFlag ?? projectFlag ?? '';
if (!PLAN_ID_RE.test(scopeId)) usage(`invalid ${planFlag !== undefined ? 'plan' : 'project'} id "${scopeId}"`);
if (projectFlag !== undefined && !projectExists(base, projectFlag)) usage(`unknown project "${projectFlag}" (projects.ts list shows them)`);
if (planFlag !== undefined && !listPlanIds(base).includes(planFlag)) usage(`unknown plan "${planFlag}" (plans.ts list shows them)`);

const summaryFile = flagValue(args, '--summary-file');
let summary = flagValue(args, '--summary') ?? '';
if (summaryFile !== undefined) {
	try {
		summary = readFileSync(summaryFile, 'utf8');
	} catch (err) {
		usage(`--summary-file ${summaryFile}: ${errorMessage(err)}`);
	}
}
const evalLine = flagValue(args, '--eval');
if (evalLine === undefined) usage('merge.ts needs --eval "<the compare line harness-eval.ts compare printed>" or --eval "not needed" or, while autopilot is on, --eval "deferred" (the next Complete session wrap-up runs the eval)');
const stopKinds = flagValue(args, '--stop-kinds');
if (stopKinds === undefined) usage('merge.ts needs --stop-kinds none, or a comma list of security, destructive, direction (outward work is never merged this way)');
const beyond = flagValue(args, '--beyond');
if (beyond === undefined || !beyond.trim() || beyond.startsWith('--')) usage('merge.ts needs --beyond "<what the change does beyond the user\'s request>" or --beyond none: compare the worker\'s report and the diff with the task\'s quoted request first; anything but none is not kept by autopilot and waits for the user');

// --proof <image> (repeatable, each with an optional --proof-caption in the same order): screenshots embedded in the record card's body, checked now, before
// anything is merged, with the checks pending.ts applies to a body image (an existing png, jpg or webp file, not a symlink, at most 5 MB).
const proofFiles = flagValues(args, '--proof').map((file) => path.resolve(file));
const proofCaptions = flagValues(args, '--proof-caption');
if (proofCaptions.length > proofFiles.length) usage('--proof-caption needs a --proof before it: give one caption per --proof, in the same order');
const proof = proofFiles.map((file, at) => ({ file, caption: (proofCaptions[at] ?? path.basename(file)).replace(/[\][\n\r]+/g, ' ').trim() }));
// --proof-dir <folder>: every png, jpg or webp in it (sorted, at most 8, captions.txt or CAPTION.txt), added after the --proof files.
const proofDir = flagValue(args, '--proof-dir');
if (proofDir !== undefined) {
	try {
		for (const shot of proofFromDir(path.resolve(proofDir))) proof.push({ file: shot.file, caption: shot.caption.replace(/[\][\n\r]+/g, ' ').trim() });
	} catch (err) {
		usage(`--proof-dir ${proofDir}: ${errorMessage(err)}`);
	}
	if (!proof.length) usage(`--proof-dir ${proofDir}: no png, jpg or webp file in it`);
}
const noProof = flagValue(args, '--no-proof');
if (noProof !== undefined && !noProof.trim()) usage('--no-proof needs the reason there is no screenshot: --no-proof "<why>"');
if (noProof !== undefined && proof.length) usage('--no-proof and a screenshot (--proof, --proof-dir) contradict each other: give one');
if (proof.length) {
	const checked = embedLocalImages({ body: proof.map((shot) => `![${shot.caption}](${shot.file})`).join('\n'), baseDir: process.cwd(), folder: path.join(os.tmpdir(), 'merge-proof-check-never-created') });
	if (!checked.ok) usage(`--proof: ${checked.error}`);
}

const run: RunStep = (command, commandArgs, cwd, env) => {
	const result = spawnSync(command, commandArgs, { cwd, env: env ? { ...process.env, ...env } : process.env, encoding: 'utf8', timeout: STEP_TIMEOUT_MS, maxBuffer: STEP_MAX_BUFFER });
	return { status: result.status, stdout: result.stdout ?? '', stderr: `${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`, ...(result.error ? { error: result.error.message } : {}) };
};

const top = run('git', ['rev-parse', '--show-toplevel'], flagValue(args, '--repo-dir') ?? process.cwd());
if (top.status !== 0) usage(`not a git checkout: ${flagValue(args, '--repo-dir') ?? process.cwd()}`);
const repoDir = top.stdout.trim();
const worktreeRefusal = linkedWorktreeRefusal(repoDir, 'merge.ts', args);
if (worktreeRefusal) {
	console.error(worktreeRefusal);
	process.exit(2);
}

// The owner's folder, where pending.ts would write the record: its pickup items, the --follows item and its comments, and the task.
const ownerDir = planFlag !== undefined ? planPaths(base, planFlag).root : projectDir(base, scopeId);
const commentsPath = planFlag !== undefined ? planPaths(base, planFlag).commentsPath : path.join(ownerDir, 'comments.jsonl');
// A merge changes main for the work of its trace: refused, before git is touched, under the trace of a live Brainstorm ask (or when it follows the ask itself).
const askRefusal = underAskRefusal({ base, scope: planFlag ?? projectScope(scopeId), planDir: ownerDir, trace: caller.trace === 'new' ? undefined : caller.trace, itemId: follows, what: 'merge.ts' });
if (askRefusal) {
	console.error(askRefusal);
	process.exit(1);
}
const recordTrace = { trace: caller.trace, from: caller.from, root: caller.root, follows };
const followedItem = follows === undefined ? undefined : createPendingStore({ root: ownerDir, dbPath: '', useDb: false }).readItem(follows);
const recordCheck = recordTraceCheck({
	...recordTrace,
	task,
	taskKnown: taskStatus(ownerDir, task) !== null,
	waiting: waitingPickupTraces(ownerDir),
	followed: followedItem && {
		id: followedItem.id,
		status: followedItem.status,
		trace: followedItem.trace ?? '',
		openComments: commentsOfItem(loadComments(commentsPath), followedItem).filter((comment) => comment.status === 'open').length,
	},
});

const scope = planFlag ?? projectScope(scopeId);
const project = projectOfPlan(base, scope);
const on = autopilotAddonOn(process.env, base) && project !== '' && autopilotState({ stateDir: autopilotStateFolder(), dataDir: base, projectId: project, now: Date.now() }).on;
const owner = project ? `project ${project}` : `plan ${scopeId} (it belongs to no project)`;

// --approved <card>: read from the owner's own inbox only (a card of another plan or project is not found), with the user's click confirmed by the dashboard server (never read from the trace file, which a session can write)
// and the record cards of earlier merges searched for the card's id (live and archived): runAutopilotMerge decides, and only when autopilot is off.
const approvedId = flagValue(args, '--approved');
if (approvedId !== undefined && !approvedId.trim()) usage('--approved needs the id of the review card the user completed');
let approval: MergeApproval | undefined;
let proofTarget: ReturnType<typeof clickProofTarget> | undefined;
let proofQuestion: ProofQuestion | undefined;
/** The lease the server gave this run on the user's click: spent when the merge commits, given back when it stops. */
let clickToken = '';

// Spends (`consume`) or gives back (`release`) the lease in a child process (the callbacks that need it are synchronous); says so on stderr when the server does not take it.
const settleClick = (action: 'consume' | 'release'): boolean => {
	if (!proofQuestion || !clickToken) return true;
	const result = spawnSync(process.execPath, [path.join(import.meta.dir, 'click-proof.ts'), JSON.stringify({ target: proofTarget, question: { ...proofQuestion, action, token: clickToken } })], { encoding: 'utf8', timeout: 15000 });
	if (result.status !== 0) console.error(`merge.ts: the dashboard server did not ${action === 'consume' ? 'spend' : 'release'} the user's click on ${proofQuestion.card}${result.stderr.trim() ? `: ${result.stderr.trim()}` : ''}${action === 'consume' ? ' (the merge is committed; the merge.approved trace line and the record still stop a second use)' : ' (its lease runs out by itself)'}`);
	return result.status === 0;
};
if (approvedId !== undefined && !on) {
	const ownerStore = createPendingStore({ root: ownerDir, dbPath: '', useDb: false });
	const card = ownerStore.readItem(approvedId);
	const clicks = readTraceEvents(ownerDir, { limit: 100000 });
	// The user's click comes from the dashboard server's memory, never from the trace file (a session can append to it): for the card's own owner folder (the one the card
	// was just read from), with the digest of the card as read (an edited card no longer matches), and not yet used. Only asked for a card that is there.
	const target = clickProofTarget(base);
	const question: ProofQuestion | undefined = !card ? undefined : { page: planFlag !== undefined ? { plan: planFlag } : { project: scopeId }, root: ownerDir, card: card.id, digest: approvalDigest(card, ownerDir) };
	proofTarget = target;
	proofQuestion = question;
	const proof = question ? await askClickProof(target, question) : { clicked: false };
	if ('token' in proof && proof.token) clickToken = proof.token;
	// Used once: a `merge.approved` trace line (written by merge.ts, out of reach of pending.ts edit) or a record that carries the line; either one refuses.
	const usedByTrace = clicks.find((event) => event.action === 'merge.approved' && event.target === `pending:${approvedId}`);
	const usedByRecord = ownerStore.scanWithArchive().find((item) => item.kind === 'review' && item.body.split('\n').some((line) => line.trim() === approvalLine(approvedId)));
	const head = run('git', ['rev-parse', '--verify', '--quiet', `${branch}^{commit}`], repoDir);
	approval = {
		card: approvedId,
		item: card && { id: card.id, kind: card.kind, status: card.status, outcome: card.outcome, title: card.title, body: card.body, commits: card.commits, completedByUser: proof.clicked, ...('unknown' in proof && { clickUnknown: proof.unknown }), ...('changed' in proof && proof.changed && { clickUnknown: `${card.id} was edited after the user's click (its words differ from the card the user completed): ask the user again with a new review card` }), ...('inUse' in proof && proof.inUse && { clickUnknown: `the user's click on ${card.id} is held by another merge.ts run right now: wait for it to finish, or ask the user again with a new review card` }), ...('used' in proof && proof.used && { clickUnknown: `the user's click on ${card.id} was already used by a merge: one answer approves one merge; ask the user again with a new review card` }) },
		usedBy: usedByRecord?.id ?? (usedByTrace ? `an earlier merge (${usedByTrace.detail ?? 'trace line merge.approved'})` : null),
		branchHead: head.status === 0 ? head.stdout.trim() || null : null,
	};
}

// The repo's runner and commands from the project's `merge` settings, checked before git is touched (a malformed entry is a usage error, never a guess).
const mergeSettings = mergeSettingsOf(base, project, repoDir);
if (!mergeSettings.ok) usage(mergeSettings.message);

// The repo the record reads git in: a project repo or the dashboard checkout by name, any other repo by its folder (no repo needs to be listed).
const recordRepo = recordRepoOf({ base, project, repoDir });
const checkedRecord = recordCheck.ok && !recordRepo.ok ? { ok: false as const, exitCode: 1 as const, message: recordRepo.message } : recordCheck;

const outcome = runAutopilotMerge({
	task,
	branch,
	scope: planFlag !== undefined ? { flag: '--plan', id: planFlag } : { flag: '--project', id: scopeId },
	title: flagValue(args, '--title') ?? '',
	summary,
	proof,
	noProof,
	evalLine,
	stopKinds,
	beyond: beyond.trim(),
	traceArgs: recordTraceArgs(recordTrace),
	recordCheck: checkedRecord,
	session: caller.session,
	autopilot: { on, owner },
	...(approval ? { approval, recordApprovalUse: (card: string, commit: string) => {
		// Spend the click in the server's memory too, and say so if the server does not take it.
		settleClick('consume');
		appendTraceEvent(ownerDir, { trace: caller.trace === 'new' || !caller.trace ? newTraceId() : caller.trace, plan: scope, actor: 'agent', session: caller.session, action: 'merge.approved', target: `pending:${card}`, detail: `merge ${commit} of ${branch}` }); } } : {}),
	repoDir,
	dashboardHome: dashboardHome(),
	...(recordRepo.ok && recordRepo.flag ? { recordRepo: recordRepo.flag } : {}),
	...(recordRepo.ok && recordRepo.mergeRepo ? { recordMergeRepo: recordRepo.mergeRepo } : {}),
	...(mergeSettings.settings ? { mergeSettings: mergeSettings.settings } : {}),
	cli: (name, root) => (root ? path.join(root, 'apps', 'cli', name) : path.join(import.meta.dir, '..', '..', '..', name)),
	bodyDir: os.tmpdir(),
	run,
	log: (line) => console.log(line),
	recordRestart: ({ commit, forced, trace }) => {
		appendTraceEvent(ownerDir, { trace: trace || newTraceId(), plan: scope, actor: 'agent', session: caller.session, action: 'merge.restart', target: `task:${task}`, detail: `${commit} ${forced ? 'forced' : 'plain'}` });
	},
});
if (!outcome.ok) {
	settleClick('release');
	console.error(`merge.ts stopped at ${outcome.step}: ${outcome.message}`);
	process.exit(outcome.exitCode);
}
// The merge is kept: the worktree its branch was made in is no longer needed. Found in git by the branch; removed only when the allowlist of
// packages/core/src/domain/worktree-lifecycle.ts holds, else kept (with a destructive card when it holds unique work). It never fails the merge.
await teardownAfterMerge({ base, ids: { session: caller.session, trace: caller.trace && caller.trace !== 'new' ? caller.trace : newTraceId() }, scope: planFlag ?? projectScope(scopeId), task, branch, repoDir });
