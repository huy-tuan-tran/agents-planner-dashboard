// merge.ts's steps for an autopilot merge into main (specs/core/data-and-inbox.md, "Autopilot: a merge into main"), in a fixed order: the record
// check (pending.ts would accept the record's trace and flags), the checks on the repo, the merge left uncommitted (git merge --no-ff --no-commit), typecheck, tests, build, the eval line, the signed merge commit, the record card
// (pending.ts add review --merged), then the restart only when the record says "autopilot kept the merge". A stop before the commit aborts the
// merge, so main is unchanged and the branch can be merged again; after the commit only a revert undoes it, and a reverted branch's commits are in
// main's history, so its change comes back only through a revert of that revert. Every process goes through `run`, so the tests drive it with a
// fake; merge.ts gives it the real one.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BEYOND_NONE, parseMergeStopKinds } from './decision.ts';
import { LOCKFILE_NAMES, mergeCommands } from './merge-commands.ts';
import type { MergeSettings } from './merge-commands.ts';
import { pinTree } from './pinned-tree.ts';
import { realFolder } from '../../dashboard-repo.ts';
import { CONFLICT_DIFF_ARGS, CONFLICT_DIFF_ENV, conflictMarkerMessage, findConflictMarkers } from '@agent-planner/core/domain/conflict-markers.ts';
import { TRACE_ID_RE } from '@agent-planner/core/domain/trace.ts';
import type { PickupTrace } from '@agent-planner/core/types/trace.ts';
import { escapeRegExp } from '@agent-planner/core/domain/regexp.ts';

export interface StepResult {
	/** The exit status; null when the process never finished (not started, timed out). */
	status: number | null;
	stdout: string;
	stderr: string;
	/** Why the process or its output is not whole (not started, timed out, output past the buffer), whatever the status says. */
	error?: string;
}

/** `env` is added to the process's own environment for this one command (a value of '' unsets what a flag-free lookup would read). */
export type RunStep = (command: string, args: readonly string[], cwd: string, env?: Readonly<Record<string, string>>) => StepResult;

export interface MergeRunInput {
	task: string;
	branch: string;
	/** Who owns the task: the flag pending.ts takes for it. */
	scope: { flag: '--plan' | '--project'; id: string };
	title: string;
	summary: string;
	/** Screenshots for the record card (`--proof`): embedded under `## Proof`, so the summary and the card show what the merge did. */
	proof?: readonly { file: string; caption: string }[];
	/** `--no-proof "<why>"`: the reason a branch that changes the pages has no screenshot, written under `## Proof` as `no screenshot: <why>`. */
	noProof?: string;
	/** "not needed", "deferred", or the compare line harness-eval.ts printed (`eval: ... (n=3)`). */
	evalLine: string;
	/** `--beyond`: `none`, or what the change does beyond the user's request. Anything but `none` makes autopilot hand the merge to the user (rule beyond-request), and the record opens with it. */
	beyond: string;
	/** The task's stop kinds as the session states them: only "none" is merged this way. */
	stopKinds: string;
	/** The record's trace flags, passed to pending.ts add review unchanged (recordTraceArgs builds them). */
	traceArgs: readonly string[];
	/** Whether pending.ts would accept the record (recordTraceCheck), known before anything is merged. */
	recordCheck: RecordCheck;
	session?: string;
	/** Whether autopilot is on for the task's owner, and how to name that owner. */
	autopilot: { on: boolean; owner: string };
	/** `--approved <card>`: with autopilot off, the user's answer that lets the merge run. Not needed (and unused) while autopilot is on. */
	approval?: MergeApproval;
	/** Writes the use of an approval where `pending.ts edit` cannot reach it (a trace line); called once the merge is committed. */
	recordApprovalUse?: (card: string, commit: string) => void;
	repoDir: string;
	/**
	 * The dashboard's own checkout. The merge is pinned (the record runs from main's code before the merge) only when `repoDir` is that checkout, the one case a branch
	 * under merge could run against the real data folder; any other repo records with the installed dashboard's CLIs (`cli(name)`, no root). Unset: always pinned.
	 */
	dashboardHome?: string;
	/** The `--repo` value the record gets (a repo of the project, or the dashboard's checkout), so pending.ts reads git where the merge ran and not in the session's repo; unset: none. */
	recordRepo?: string;
	/** The real path of a repo the project does not list: the record reads git there (`--merge-repo`) and stores no repo name. */
	recordMergeRepo?: string;
	/** The repo's `merge` settings of project.json (runner and commands), read by merge-cli.ts; none: the runner comes from the lockfile and the commands are the defaults (merge-commands.ts). */
	mergeSettings?: MergeSettings;
	/** The path of a CLI script by file name, in the checkout `root` names (the pinned tree for a command that writes the data folder), else in this one. */
	cli: (name: string, root?: string) => string;
	/** Where the record's body file is written (a folder of its own is made inside and removed). */
	bodyDir: string;
	run: RunStep;
	log: (line: string) => void;
	/** Called once the restart made a kept merge live: merge.ts writes it as a `merge.restart` trace event for the task trail. */
	recordRestart?: (restart: { commit: string; forced: boolean; trace: string }) => void;
}

/** A review card as `--approved` reads it: where it is, how it ended, its words, and whether the trace holds the user's own Complete click on it. */
export interface ApprovalCard {
	id: string;
	kind: string;
	status: 'pending' | 'pickup' | 'done';
	outcome: string;
	title: string;
	body: string;
	/** The item's `commits` field (`pending.ts add review --commits`, full shas): `<base>..<head>` or one sha. The user's Complete freezes it: `pending.ts edit` only reaches an item still in Pending review. */
	commits: string;
	/** The dashboard server confirmed (POST /api/pending/click-proof) that it took the user's Complete click on this card. A trace line never counts: a session can append one. */
	completedByUser: boolean;
	/** Why the server could not say (down, an error): the refusal names it, and the approval fails closed. */
	clickUnknown?: string;
}

/** merge.ts --approved <card>, read before git is touched: `item` is the card in the merge owner's own inbox (null when there is none), `usedBy` the record card of an earlier merge that ran on it. */
export interface MergeApproval {
	card: string;
	item: ApprovalCard | null;
	usedBy: string | null;
	/** `git rev-parse <branch>^{commit}` now (40 hex), null when the branch is not there. */
	branchHead: string | null;
}

/** The one head a card declares: its `commits` field as `<base>..<head>` or a single sha, 40 hex characters; null for none, a list, several ranges or a short sha. */
export function declaredHead(commits: string): string | null {
	const text = commits.trim();
	const range = /^[0-9a-f]{40}\.\.([0-9a-f]{40})$/.exec(text);
	if (range) return range[1] ?? null;
	return /^[0-9a-f]{40}$/.test(text) ? text : null;
}

/** The branch name as a whole word: not the middle of a longer name (peer-branch-2, feature/peer-branch). */
export const namesBranch = (text: string, branch: string): boolean => new RegExp(`(^|[^\\w./-])${escapeRegExp(branch)}($|[^\\w/-]|\\.(?:\\s|$))`).test(text);

/**
 * Why a card cannot approve this merge, or null. Fails closed: the card is a review of the merge's own owner, ended by the user's Complete
 * (still in pickup as `user-complete`, or archived as `user-closed`, and the dashboard server confirms the user's click: an autopilot take, a `pending.ts done`
 * of a session's own `closed`, a discard or a withdrawal never counts), its title or body names the branch and declares its current head commit in its `commits` field (one `<base>..<head>` range or one sha, 40 hex characters, equal to the head), and no earlier merge used it.
 */
export function approvalProblem(approval: MergeApproval, branch: string, owner: string): string | null {
	const { card, item } = approval;
	if (!item) return `no card ${card} in ${owner}'s inbox: --approved takes a review card of the same owner as the merge`;
	if (item.kind !== 'review') return `${card} is a ${item.kind}: --approved must be a review card`;
	const clicked = (item.status === 'pickup' && item.outcome === 'user-complete') || (item.status === 'done' && item.outcome === 'user-closed');
	if (!clicked) return `${card} is not the user's Complete (${item.status}${item.outcome ? `, outcome ${item.outcome}` : ''}): only a card the user completed on the page approves a merge, never an autopilot take or a card a session closed`;
	if (!item.completedByUser) return item.clickUnknown ?? `the dashboard server has no record of the user's click on ${card}: only the user's own Complete, taken by the running server, approves a merge (a server restarted since the click forgets it: ask the user again with a new review card)`;
	if (!namesBranch(`${item.title}\n${item.body}`, branch)) return `${card} does not name the branch ${branch} in its title or body: ask the user with a review card that names ${branch}`;
	if (!approval.branchHead) return `there is no branch ${branch} to approve`;
	const declared = declaredHead(item.commits);
	if (!declared) return `${card} does not declare the head commit: its commits field is ${item.commits ? JSON.stringify(item.commits) : 'empty'}, and it must be exactly one range <base>..<head> or one commit of 40 hex characters (pending.ts add review --commits <base>..<head>, added before the user's Complete)`;
	if (declared !== approval.branchHead) return `${card} names ${declared.slice(0, 12)} as its head, but the branch ${branch} is at ${approval.branchHead.slice(0, 12)}: the approval covers the commits the user saw, so ${branch} has moved or the card names another commit; ask the user again with a new review card whose --commits ends at ${approval.branchHead.slice(0, 12)}`;
	if (approval.usedBy) return `${card} was already used for the merge recorded on ${approval.usedBy}: one answer approves one merge; ask the user again with a new review card`;
	return null;
}

export type MergeStep = 'autopilot' | 'input' | 'record-check' | 'repo' | 'merge' | 'install' | 'typecheck' | 'check' | 'tests' | 'build' | 'eval' | 'commit' | 'record' | 'restart';

export type MergeRunOutcome = { ok: true; commit: string; forced: boolean } | { ok: false; step: MergeStep; exitCode: 1 | 2; message: string };

/** The record's `- eval:` value for a change whose eval waits for the next Complete session wrap-up (the user's Complete click approves its run). It says the eval is pending, not that it passed. */
export const DEFERRED_EVAL = 'deferred to the session wrap-up eval';

export type EvalStepResult = { ok: true; value: 'pass' | 'not needed' | typeof DEFERRED_EVAL } | { ok: false; usage: boolean; reason: string };

export type RecordCheck = { ok: true } | { ok: false; exitCode: 1 | 2; message: string };

/** The trace forms pending.ts add review takes: --trace <id|new>, --from <trace>, --root and --follows <item>. */
export interface RecordTrace {
	trace?: string | undefined;
	from?: string | undefined;
	root?: boolean;
	follows?: string | undefined;
}

export function recordTraceArgs(form: RecordTrace): string[] {
	return [
		...(form.trace !== undefined ? ['--trace', form.trace] : []),
		...(form.from !== undefined ? ['--from', form.from] : []),
		...(form.root ? ['--root'] : []),
		...(form.follows !== undefined ? ['--follows', form.follows] : []),
	];
}

export interface RecordTraceCheckInput extends RecordTrace {
	task: string;
	/** Whether the owner's plan.json has the task (pending.ts refuses --task for one it lacks). */
	taskKnown: boolean;
	/** The items waiting in the owner's pickup/, with their traces. */
	waiting: readonly PickupTrace[];
	/** The --follows item as the store reads it: null when there is none, undefined without --follows. */
	followed?: { id: string; status: string; trace: string; openComments: number } | null | undefined;
}

/**
 * The rule pending.ts add review applies to its trace and flags (apps/cli/pending.ts, `add`), as a function merge.ts runs before git merge:
 * a record pending.ts would refuse stops the merge before any commit, instead of reverting a merge that passed every check.
 */
export function recordTraceCheck(input: RecordTraceCheckInput): RecordCheck {
	const refuse = (exitCode: 1 | 2, message: string): RecordCheck => ({ ok: false, exitCode, message });
	const waitingList = input.waiting.map((item) => `  - ${item.trace}  (${item.id}: ${item.title})`).join('\n');
	if (input.follows !== undefined) {
		const target = input.followed;
		if (!target) return refuse(1, `no item "${input.follows}" to follow up`);
		if (input.trace !== undefined && input.trace !== 'new' && input.trace !== target.trace) return refuse(2, `--follows ${target.id} continues its trace${target.trace ? ` ${target.trace}` : ''}; drop --trace or pass that one`);
		if (target.status === 'pending') return refuse(2, `${target.id} is still in Pending review: --follows is for an item in Picked up that you finished working on`);
		if (target.openComments > 0) return refuse(1, `${target.id} still has ${target.openComments} open comment${target.openComments === 1 ? '' : 's'}: answer ${target.openComments === 1 ? 'it' : 'each'} with close.ts before --follows`);
	} else {
		if (input.trace === undefined) return refuse(2, 'the record needs --trace <id|new> or --follows <item>');
		if (input.trace !== 'new' && !input.waiting.some((item) => item.trace === input.trace)) {
			return refuse(2, `a new review starts a new trace: use --trace new${input.waiting.length ? `, or continue the trace of an item in pickup with --trace <one of these>:\n${waitingList}` : ''}`);
		}
		if (input.trace === 'new') {
			if (input.from !== undefined && !TRACE_ID_RE.test(input.from)) return refuse(2, 'invalid --from: expected a trace id like tr_abc12345');
			if (input.waiting.length > 0 && input.from === undefined && !input.root) {
				return refuse(2, `item(s) are in pickup: a review that follows up that work continues its trace. Pass --trace <one of these>:\n${waitingList}\nOr start a separate trace: --trace new --from <trace> (linked to that work) or --trace new --root (unrelated).`);
			}
		}
	}
	if (!input.taskKnown) return refuse(2, `--task ${input.task}: the plan has no such task (plan.ts tasks lists them)`);
	return { ok: true };
}

const COMPARE_LINE_RE = /^eval: .+\(n=\d+\)$/;
const MOVED_RULE_RE = /(\S+) (\d+)\/(\d+) -> (\d+)\/(\d+)/g;
const OUTPUT_TAIL_LINES = 20;

/** The eval line as the record's `- eval:` value: "not needed", "deferred" (only while autopilot is on: the next Complete session wrap-up runs the eval), or a compare line with no rule that moved down. */
export function evalStep(line: string): EvalStepResult {
	const text = line.trim();
	if (text === 'not needed' || text === 'not-needed') return { ok: true, value: 'not needed' };
	if (text === 'deferred' || text === DEFERRED_EVAL) return { ok: true, value: DEFERRED_EVAL };
	if (!COMPARE_LINE_RE.test(text)) return { ok: false, usage: true, reason: `--eval takes "not needed", "deferred" (only while autopilot is on: the next Complete session wrap-up runs the eval) or the compare line harness-eval.ts compare printed ("eval: ... (n=3)"), not ${JSON.stringify(text)}` };
	const down: string[] = [];
	for (const match of text.matchAll(MOVED_RULE_RE)) {
		const [whole, , beforePassed, beforeTotal, afterPassed, afterTotal] = match;
		if (Number(afterPassed) * Number(beforeTotal) < Number(beforePassed) * Number(afterTotal)) down.push(whole);
	}
	if (down.length) return { ok: false, usage: false, reason: `the eval moved a rule down: ${down.join(', ')}` };
	return { ok: true, value: 'pass' };
}

const tail = (result: StepResult): string => {
	const lines = `${result.stdout}\n${result.stderr}`.trim().split('\n');
	return lines.slice(-OUTPUT_TAIL_LINES).join('\n');
};

/** Which step failed and its last 20 output lines: the reason every abort and revert carries, so nobody has to rerun the step to learn it. */
const failureOf = (label: string, result: StepResult): string =>
	`${label} failed${result.status === null ? ' (it never finished: not started or timed out)' : ` (exit ${result.status})`}. Last ${OUTPUT_TAIL_LINES} lines of its output:\n${tail(result) || '(no output)'}`;

const OVERWRITE_RE = /^error: (?:The following untracked working tree files|Your local changes to the following files|The following untracked files in the way) would be overwritten by (?:merge|checkout)[^\n]*:\n((?:[ \t]+[^\n]+\n?)+)/gm;

/** The files git names when it refuses a merge because they would be overwritten (read from the whole output: the list can sit above the last 20 lines). */
export function overwrittenFiles(output: string): string[] {
	return [...output.matchAll(OVERWRITE_RE)].flatMap((match) => (match[1] ?? '').split('\n').map((line) => line.trim()).filter(Boolean));
}

/** The line of a record's `## Approval` that marks a card as used: merge.ts reads it back to refuse a second merge on the same answer. */
export const approvalLine = (card: string): string => `- user answer: ${card}`;

/**
 * The body of the record card: the summary, the `## Checks` section autopilotMergeDecision reads, the eval line when one was given, and
 * "rerun: <files>" when the test step passed only on a second, serial run of its failing files, and "tests scope: <by change: n files; full run: pending>"
 * under Notes (the "- tests: pass" Checks line stays as the record check reads it).
 */
export function recordBody(summary: string, evalValue: string, evalLine: string, stopKinds = 'none', rerun: readonly string[] = [], proof: readonly { file: string; caption: string }[] = [], testScope = '', noProof = '', approvedCard = '', noRerunRunner = '', beyond = BEYOND_NONE): string {
	const beyondLine = beyond.replace(/\s+/g, ' ').trim() || BEYOND_NONE;
	const checks = ['- typecheck: pass', '- tests: pass', '- build: pass', `- eval: ${evalValue}`, `- stop kinds: ${stopKinds}`, `- beyond: ${beyondLine}`].join('\n');
	const beyondSection = beyondLine === BEYOND_NONE ? '' : `## Beyond the request\n\n${beyond.trim().split('\n').map((item) => item.trim()).filter(Boolean).map((item) => `- ${item.replace(/^[-*]\s+/, '')}`).join('\n')}\n\n`;
	const evalSection = evalValue === 'pass' ? `\n## Eval\n\n${evalLine.trim()}\n` : '';
	const notes = [testScope ? `tests scope: ${testScope}` : '', rerun.length ? `rerun: ${rerun.join(' ')}` : '', noRerunRunner ? `rerun: none (the runner is ${noRerunRunner}; only bun reruns failing test files alone)` : ''].filter(Boolean);
	const rerunSection = notes.length ? `\n## Notes\n\n${notes.join('\n')}\n` : '';
	const proofSection = proof.length
		? `\n## Proof\n\n${proof.map((shot) => `![${shot.caption.replace(/[\][\n\r]+/g, ' ').trim()}](${shot.file})`).join('\n')}\n`
		: noProof.trim()
			? `\n## Proof\n\nno screenshot: ${noProof.replace(/[\n\r]+/g, ' ').trim()}\n`
			: '';
	const approvalSection = approvedCard ? `\n## Approval\n\nThis merge ran on the user's answer to ${approvedCard}, not on autopilot.\n\n${approvalLine(approvedCard)}\n` : '';
	return `${beyondSection}## Summary\n\n${summary.trim()}\n${approvalSection}\n## Checks\n\n${checks}\n${evalSection}${rerunSection}${proofSection}`;
}

const TEST_FILE_HEADER_RE = /^(\S+\.(?:test|spec)\.[cm]?[jt]sx?):$/;
const TEST_FAIL_RE = /^\(fail\) /;

/** The test files `bun test` printed a failing test under: the file's `<path>:` header line comes before its `(fail)` lines. */
export function failingTestFiles(output: string): string[] {
	const files = new Set<string>();
	let current: string | undefined;
	for (const line of output.split('\n')) {
		const header = TEST_FILE_HEADER_RE.exec(line);
		if (header) current = header[1];
		else if (TEST_FAIL_RE.test(line) && current) files.add(current);
	}
	return [...files];
}

// The same per-test timeout the runner passes (test/runner/run.ts), for a file run alone.
const RERUN_TIMEOUT_MS = '30000';

const PAGE_FILE_RE = /^(apps\/web\/ui\/|apps\/web\/public\/style\.css$|apps\/web\/public\/[^/]+\.html$)/;
const PROOF_DIR_CAP = 8;
const PROOF_IMAGE_RE = /\.(png|jpe?g|webp)$/i;

/** The files of a `git diff --name-only` output that belong to the pages. */
export function pageFilesOf(nameOnly: string): string[] {
	return nameOnly.split('\n').map((line) => line.trim()).filter((line) => PAGE_FILE_RE.test(line));
}

/** `--proof-dir`: every png, jpg or webp of a folder, sorted, at most 8, captioned by `captions.txt` or `CAPTION.txt` (`file: caption` per line). */
export function proofFromDir(dir: string): { file: string; caption: string }[] {
	const names = readdirSync(dir).filter((name) => PROOF_IMAGE_RE.test(name)).sort();
	const captionFile = ['captions.txt', 'CAPTION.txt'].map((name) => path.join(dir, name)).find((file) => existsSync(file));
	const captions = new Map<string, string>();
	if (captionFile) {
		for (const line of readFileSync(captionFile, 'utf8').split('\n')) {
			const at = line.indexOf(':');
			if (at > 0) captions.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
		}
	}
	return names.slice(0, PROOF_DIR_CAP).map((name) => ({ file: path.join(dir, name), caption: captions.get(name) || name }));
}

export function runAutopilotMerge(input: MergeRunInput): MergeRunOutcome {
	const stop = (step: MergeStep, message: string, exitCode: 1 | 2 = 1): MergeRunOutcome => ({ ok: false, step, exitCode, message });
	const git = (...args: string[]): StepResult => input.run('git', args, input.repoDir);
	const command = (name: string, rest: string): string => `bun "${input.cli(name)}" ${rest}`;

	const offMessage = `autopilot is off for ${input.autopilot.owner}: the merge waits for the user. Do not merge it; ask with a review card that names the branch and carries its head commit (add it with --commits <base>..<head>) and, once the user has pressed Complete on it, run merge.ts again with --approved <card> (that card's id).`;
	// Autopilot off: only the user's own Complete on a review card that names this branch lets the merge run (once). Autopilot on: the flag is not needed.
	let approvedCard = '';
	let approvedHead = '';
	if (!input.autopilot.on) {
		if (!input.approval) return stop('autopilot', offMessage);
		const problem = approvalProblem(input.approval, input.branch, input.autopilot.owner);
		const refusal = `autopilot is off for ${input.autopilot.owner} and --approved ${input.approval.card} cannot approve this merge: ${problem}.`;
		if (problem) return stop('autopilot', refusal);
		approvedCard = input.approval.card;
		approvedHead = input.approval.branchHead ?? '';
	}
	if (!input.title.trim()) return stop('input', 'merge.ts needs --title "<the record card\'s title>"', 2);
	if (!input.summary.trim()) return stop('input', 'merge.ts needs --summary "<what the merge brings>" or --summary-file <path>', 2);
	const evalCheck = evalStep(input.evalLine);
	if (!evalCheck.ok && evalCheck.usage) return stop('input', evalCheck.reason, 2);
	if (evalCheck.ok && evalCheck.value === DEFERRED_EVAL && !input.autopilot.on) {
		return stop('input', `--eval deferred is only for a merge while autopilot is on: autopilot is off for ${input.autopilot.owner}, so no Complete session wrap-up runs this change's eval. Run the eval (harness-eval.ts run, then compare) and pass its compare line, or ask the user for the eval round cap with a question card ("Eval:", --kind destructive, because a run spends sessions).`, 2);
	}
	if (!input.beyond.trim()) return stop('input', 'merge.ts needs --beyond "<what the change does beyond the user\'s request>" or --beyond none', 2);
	const stopKinds = parseMergeStopKinds(input.stopKinds);
	if (!stopKinds) return stop('input', `--stop-kinds is ${JSON.stringify(input.stopKinds.trim())}: it is none or a comma list of security, destructive, outward, direction`, 2);
	const stopKindList = stopKinds.kinds;
	if (stopKinds.outward) return stop('input', 'the merged work is outward (it acts outside this computer): that merge waits for the user and is never merged this way; ask the user with a review card', 2);
	if (!input.recordCheck.ok) {
		return stop('record-check', `pending.ts would refuse the record: ${input.recordCheck.message}\nnothing was merged: main is unchanged. Run merge.ts again with the trace flags pending.ts add review takes.`, input.recordCheck.exitCode);
	}

	// A branch that changes the pages needs a screenshot (or a stated reason): git is only read here, nothing is merged yet.
	const changed = git('diff', '--name-only', `main...${input.branch}`);
	const pageFiles = changed.status === 0 ? pageFilesOf(changed.stdout) : [];
	if (pageFiles.length && !input.proof?.length && !input.noProof?.trim()) {
		return stop('input', `${input.branch} changes the pages (${pageFiles.slice(0, 5).join(', ')}${pageFiles.length > 5 ? `, and ${pageFiles.length - 5} more` : ''}) and the merge has no screenshot: nothing was merged, main is unchanged.\nAdd --proof <png|jpg|webp> (repeatable), --proof-dir <folder> (the worker's screenshots), or --no-proof "<why there is no screenshot>".`, 2);
	}

	const branchName = git('symbolic-ref', '--short', 'HEAD');
	if (branchName.status !== 0 || branchName.stdout.trim() !== 'main') return stop('repo', `the repo at ${input.repoDir} is not on main (${branchName.stdout.trim() || 'detached'}): check out main there and run merge.ts again`);
	const dirty = git('status', '--porcelain', '--untracked-files=no');
	if (dirty.status !== 0 || dirty.stdout.trim()) return stop('repo', `main has uncommitted changes in ${input.repoDir}: commit or move them first, then run merge.ts again`);
	if (git('rev-parse', '--verify', '--quiet', `${input.branch}^{commit}`).status !== 0) return stop('repo', `there is no branch ${input.branch} in ${input.repoDir}`);
	if (git('merge-base', '--is-ancestor', input.branch, 'HEAD').status === 0) return stop('repo', `${input.branch} is already merged into main: nothing to merge`);
	const before = git('rev-parse', 'HEAD').stdout.trim();

	// Main's code as it is now, pinned before git merges: every command that writes the data folder runs from this tree, whatever the outcome. Only the dashboard's
	// own repo needs it (its branch is dashboard code that would run against the real data); another repo has no dashboard code, and its record runs from the installed dashboard.
	// Fail closed: only a dashboard home clearly outside the repo's working tree skips the pin. A home inside the repo (a parent repo that vendors the dashboard) is refused,
	// since the pinned tree would need the CLIs at a subpath and the merge changes dashboard code.
	const homeInside = input.dashboardHome === undefined ? '' : path.relative(realFolder(input.repoDir), realFolder(input.dashboardHome));
	if (homeInside !== '' && !homeInside.startsWith('..') && !path.isAbsolute(homeInside)) {
		return stop('repo', `the dashboard's own checkout (${input.dashboardHome}) is inside ${input.repoDir} (at ${homeInside}): merge.ts cannot pin the dashboard's code for such a repo, so nothing was merged and main is unchanged. Merge the dashboard's own repo, or a repo that does not contain it.`);
	}
	const pinsTree = input.dashboardHome === undefined || homeInside === '';
	const pinned = pinsTree ? pinTree({ repoDir: input.repoDir, run: input.run }) : { ok: true as const, dir: undefined, release: () => {} };
	if (!pinned.ok) return stop('repo', `merge.ts could not pin main's code before merging (nothing was merged, main is unchanged):\n${pinned.message}`);
	// typecheck, tests and build run on the merged tree, which is a branch's code not yet kept: a data folder of their own (empty, thrown away) keeps it off the real one.
	const checkData = mkdtempSync(path.join(input.bodyDir, 'merge-check-data-'));
	const checkEnv = { AGENT_PLANNER_DATA: checkData, DASHBOARD_DATA_DIR: '', DASHBOARD_PLANS_BASE: '' };
	try {
		return mergeAndRecord(pinned.dir);
	} finally {
		pinned.release();
		rmSync(checkData, { recursive: true, force: true });
	}

	function mergeAndRecord(pinnedDir: string | undefined): MergeRunOutcome {

		// A stop before the commit: abort the merge in progress, so main is as it was and the same branch can be merged again after the fix.
		const abort = (step: MergeStep, what: string): MergeRunOutcome => {
			const aborted = git('merge', '--abort');
			if (aborted.status !== 0) {
				return stop(step, `${what}\nmerge.ts could not abort the merge in progress:\n${tail(aborted)}\nRun git merge --abort in ${input.repoDir} first; nothing is committed, so main is unchanged once it succeeds. Then fix it on ${input.branch} and run merge.ts again on ${input.branch}.`);
			}
			return stop(step, `${what}\nmerge.ts ran git merge --abort: main is unchanged and nothing is committed. Fix it on ${input.branch}, then run merge.ts again on ${input.branch}.`);
		};

		// A user-approved merge takes the exact commit the card named, never the branch name, so a commit landing meanwhile is not merged.
		const merge = git('merge', '--no-ff', '--no-commit', '--no-edit', approvedHead || input.branch);
		if (merge.status !== 0) {
			const files = overwrittenFiles(`${merge.stdout}\n${merge.stderr}`);
			const overwrite = files.length ? `\ngit refused because untracked files in ${input.repoDir} would be overwritten by the merge:\n${files.map((file) => `  ${file}`).join('\n')}\nmove or delete those files (they are not in git), then run merge.ts again.` : '';
			return abort('merge', `${failureOf('git merge', merge)}${overwrite}`);
		}
		if (git('rev-parse', '-q', '--verify', 'MERGE_HEAD').status !== 0) return abort('merge', `${failureOf('git merge', merge)}\ngit merge --no-ff --no-commit ${input.branch} left no merge in progress.`);
		input.log(`merged ${input.branch} into main's tree, not committed yet: checking it`);

		// A conflict marker line in a file the merge adds (markdown aside): a kept conflict, refused before any check runs, main unchanged.
		// A diff git could not finish, or one cut short, proves nothing, so it stops the merge too.
		const diff = input.run('git', CONFLICT_DIFF_ARGS, input.repoDir, CONFLICT_DIFF_ENV);
		if (diff.status !== 0 || diff.error) {
			// Never the diff text: cut short, it can be tens of megabytes on one line.
			const why = diff.error?.includes('ENOBUFS') ? 'its output passed the buffer' : diff.status === null ? 'it never finished: not started or timed out' : `exit ${diff.status}`;
			const said = [diff.stderr.trim(), diff.error && !diff.stderr.includes(diff.error) ? diff.error : ''].filter(Boolean).join('\n');
			return abort('check', `git diff (the conflict marker check) failed: ${why}.\n${tail({ status: diff.status, stdout: '', stderr: said }) || '(no error output)'}`);
		}
		const markers = findConflictMarkers(diff.stdout);
		if (markers.length) return abort('check', conflictMarkerMessage(markers, input.branch));

		let rerun: string[] = [];
		let testScope = '';
		// Which commands, from the project's merge settings, the merged tree's lockfile and its package.json scripts (merge-commands.ts).
		const lockfileChanged = git('diff', '--cached', '--name-only').stdout.split('\n').some((file) => LOCKFILE_NAMES.includes(file.trim()));
		const planned = mergeCommands({ settings: input.mergeSettings, repoDir: input.repoDir, base: before, lockfileChanged });
		if (!planned.ok) return abort('tests', planned.message);
		const { commands } = planned;
		if (commands.testScope) input.log(`tests scope: ${commands.testScope}`);
		// The blocking tests step runs the tests that reach the merge's change (test:changed against the first parent, which is HEAD until the merge commit);
		// the full unit run is not on this path: the session starts `bun run test:full` while the card waits, or the selection itself says a full run is needed.
		// A repo with no test:changed script runs its `test` script in full, and the record says so.
		for (const { step, argv } of commands.steps) {
			const [program = '', ...programArgs] = argv;
			let result = input.run(program, programArgs, input.repoDir, checkEnv);
			if (result.status !== 0 && step === 'tests' && commands.rerun) {
				// A timing test can fail under the load of a full parallel run and pass alone: each failing file is run once more, by itself and one at a
				// time. The step passes only when every one of them passes; a file that fails again, or a failure with no file to name, still aborts.
				const files = failingTestFiles(`${result.stdout}\n${result.stderr}`);
				if (files.length > 0) {
					input.log(`tests: ${files.length} file${files.length === 1 ? '' : 's'} failed in the full run, running ${files.length === 1 ? 'it' : 'them'} again alone: ${files.join(' ')}`);
					const again = files.map((file) => ({ file, result: input.run('bun', ['test', '--timeout', RERUN_TIMEOUT_MS, file], input.repoDir, checkEnv) }));
					const stillFailing = again.filter((entry) => entry.result.status !== 0);
					if (stillFailing.length === 0) {
						rerun = files;
						result = { status: 0, stdout: '', stderr: '' };
					} else {
						return abort(step, `${failureOf(step, result)}\n${stillFailing.map((entry) => entry.file).join(' ')} failed again when run alone:\n${stillFailing.map((entry) => tail(entry.result)).join('\n')}`);
					}
				}
			}
			const noRerun = step === 'tests' && !commands.rerun ? `\n(no rerun of failing test files: the runner is ${commands.runner}, and only bun reruns them alone)` : '';
			if (result.status !== 0) return abort(step, `${failureOf(step, result)}\n(${argv.join(' ')} on the merge of ${input.branch})${noRerun}`);
			if (step === 'tests') {
				const scope = /^Scope: (.+)$/m.exec(result.stdout)?.[1];
				if (scope) testScope = scope.startsWith('full: ') ? scope : `${scope}; full run: pending`;
				else if (commands.testScope) testScope = commands.testScope;
				if (testScope) input.log(`tests scope: ${testScope}`);
			}
			input.log(rerun.length && step === 'tests' ? `${step}: pass (rerun: ${rerun.join(' ')})` : `${step}: pass`);
		}
		if (!evalCheck.ok) return abort('eval', `eval line failed: ${evalCheck.reason}.`);
		input.log(`eval: ${evalCheck.value}`);

		const committed = git('commit', '-S', '-m', input.title.trim(), '-m', input.summary.trim());
		const commit = git('rev-parse', 'HEAD').stdout.trim();
		if (committed.status !== 0 || !commit || commit === before) return abort('commit', `${failureOf('signed commit', committed)}\n(git commit -S; a signing failure?)`);
		if (approvedCard) input.recordApprovalUse?.(approvedCard, commit);
		input.log(`committed the merge of ${input.branch}: ${commit} (signed)`);
		const revert = `git revert -S -m 1 --no-edit ${commit}`;
		const reapply = (revertCommit: string): string =>
			`The change of ${input.branch} comes back only by re-applying it on a fresh branch from main (git revert -S ${revertCommit} there, then merge.ts on that branch), never by merging ${input.branch} again: its commits are already in main's history, so that merge would bring nothing.`;

		const folder = mkdtempSync(path.join(input.bodyDir, 'merge-record-'));
		let record: StepResult;
		try {
			const bodyFile = path.join(folder, 'body.md');
			writeFileSync(bodyFile, recordBody(input.summary, evalCheck.value, input.evalLine, stopKindList.join(', ') || 'none', rerun, input.proof, testScope, input.noProof, approvedCard, commands.rerun ? '' : commands.runner, input.beyond.trim() || BEYOND_NONE));
			// From the pinned tree (main's code before the merge) when the repo is the dashboard's, else from the installed dashboard; the folder is still the repo's, so the data folder is found as before.
			// A merge the user approved is an ordinary review card (no --merged: autopilot's gate keeps only its own merges) with the commits it brought in.
				const merged = approvedCard ? ['--commits', `${before}..${commit}`] : ['--merged', commit];
				const args = [input.cli('pending.ts', pinnedDir), input.scope.flag, input.scope.id, 'add', 'review', input.title, ...merged, '--task', input.task, '--body-file', bodyFile, ...input.traceArgs];
				if (input.recordRepo) args.push('--repo', input.recordRepo);
				if (input.recordMergeRepo) args.push('--merge-repo', input.recordMergeRepo);
			if (input.session) args.push('--session', input.session);
			record = input.run('bun', args, input.repoDir);
		} finally {
			rmSync(folder, { recursive: true, force: true });
		}
		// The gate's own "waits for the user: <reason>" line is printed whole, ahead of the tail, so a long output never cuts it.
		const reasonLine = `${record.stdout}\n${record.stderr}`.split('\n').find((line) => line.includes('waits for the user:'));
		const answer = reasonLine ? `${reasonLine.trim()}\n${tail(record)}` : tail(record);
		const recorded = approvedCard ? record.status === 0 && /^added \S+/m.test(record.stdout) : record.status === 0 && record.stdout.includes(`autopilot kept the merge ${commit}`);
		if (!recorded) {
			const reverted = git('revert', '-S', '-m', '1', '--no-edit', commit);
			if (reverted.status !== 0) {
				return stop('record', `record failed: autopilot did not keep the merge ${commit}, and merge.ts could not revert it.\npending.ts answered:\n${answer}\n${failureOf('git revert', reverted)}\nRun ${revert} now, do not make it live, and leave the card to the user. ${reapply('<that revert commit>')}`);
			}
			const revertCommit = git('rev-parse', 'HEAD').stdout.trim();
			// The failed merge was built before the revert: build again so public/dist never holds the reverted work's build.
			const rebuilt = input.run(commands.build[0] ?? 'bun', commands.build.slice(1), input.repoDir, checkEnv);
			const rebuildNote = rebuilt.status === 0 ? '' : ` The rebuild after the revert failed, so public/dist may hold the reverted build: run ${commands.build.join(' ')}.\n${tail(rebuilt)}`;
			return stop('record', `record failed: autopilot did not keep the merge ${commit}. pending.ts add review ${record.status === 0 ? 'ran but did not say it kept the merge' : `exited ${record.status ?? 'without finishing'}`}. Last ${OUTPUT_TAIL_LINES} lines of its output:\n${answer}\nmerge.ts already reverted it with ${revertCommit} (signed): do not revert it again, do not make it live, and leave the card to the user. ${reapply(revertCommit)}${rebuildNote}`);
		}

		input.log(approvedCard ? `recorded the merge ${commit} as a review card on the user's answer to ${approvedCard}` : answer);
		let restart = input.run('bun', [input.cli('daemon.ts'), 'restart'], input.repoDir);
		let forced = false;
		if (restart.status !== 0 && `${restart.stdout}\n${restart.stderr}`.includes('--force')) {
			forced = true;
			restart = input.run('bun', [input.cli('daemon.ts'), 'restart', '--force'], input.repoDir);
		}
		if (restart.status !== 0) return stop('restart', `${failureOf('daemon.ts restart', restart)}\n${approvedCard ? `the merge ${commit} ran on the user's answer to ${approvedCard}` : `autopilot kept the merge ${commit}`}, but it is not live: the restart failed. Fix what it says, then run ${command('daemon.ts', 'restart')}.`);
		// The record card's trace, as pending.ts printed it ("added <id>  (trace tr_...)"), so the restart joins the record's thread.
		const recordTraceId = /\(trace (tr_[a-z0-9]+)\)/.exec(record.stdout)?.[1] ?? '';
		input.recordRestart?.({ commit, forced, trace: recordTraceId });
		if (approvedCard) {
			input.log(`merged ${commit} on the user's answer to ${approvedCard} and the server restarted${forced ? ' with --force (it closed another project\'s open pages): tell the user in chat that you restarted with --force' : ''}. The record is a review card for the user. If they reopen it, revert with ${revert} and make that live; the change then comes back only through a revert of that revert on a fresh branch, never by merging ${input.branch} again.`);
			return { ok: true, commit, forced };
		}
		input.log(
			`autopilot kept the merge ${commit} and the server restarted${forced ? ' with --force (it closed another project\'s open pages): tell the user in chat that you restarted with --force' : ''}. If the user reopens the card, revert with ${revert} and make that live; the change then comes back only through a revert of that revert on a fresh branch, never by merging ${input.branch} again.`,
		);
		return { ok: true, commit, forced };
	}
}
