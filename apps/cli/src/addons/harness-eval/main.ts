// The harness eval runner's body: apps/cli/harness-eval.ts runs it once the harness-eval add-on is on (specs/addons/harness-eval.md), so the
// commands, their flags and what each writes are listed in that entry file's header.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { flagValue, flagValues } from '@agent-planner/core/domain/cli-args.ts';
import { delegateRefusal } from '@agent-planner/core/domain/delegate-guard.ts';
import { claudeBinary } from '@agent-planner/core/integrations/claude-env.ts';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import { claudeRunner } from '../../claude-print.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { capQuestionMarker, evalRoundDecision } from '@agent-planner/core/domain/plan-cap.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';
import { dataDir, projectDir } from '@agent-planner/core/storage/locations.ts';
import { PLAN_ID_RE, extraPlanDir, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { improvementState } from '@agent-planner/core/domain/improvement-state.ts';
import { improvementsProject, readProject } from '@agent-planner/core/storage/projects.ts';
import { ticketLookup } from '../installed.ts';
import { requireCaller } from '../../cli-caller.ts';
import { reserveEvalRound } from '../../plan-cap-io.ts';
import { readAttemptRecord, gradeSaved, runAttempt } from './attempt.ts';
import { CaseLoadError, RUNS_FOLDER, caseNameMatches, loadCase, loadCases, unmatchedPatterns } from './case-format.ts';
import type { EvalCase } from './case-format.ts';
import { removeSandbox, removeSessionFiles } from './collect.ts';
import { DEFAULT_MARGIN_POINTS, commitLine, compareRuns, reportLines } from './compare.ts';
import type { RunSide } from './compare.ts';
import { evalCacheDir, exportHarness, gitState, isVariant, runFingerprint } from './harness.ts';
import type { Variant } from './harness.ts';
import { judge, judgeModel } from './judge.ts';
import { staleFixtureWarnings } from './stale-fixture.ts';
import type { Judge } from './judge.ts';
import { attemptScore, passPercent, poolByHarness } from './rollup.ts';
import { runLaunchQueue } from './launch-queue.ts';
import { RUNNER_PID_FILE, liveDuplicate, runnerPid } from './live-run.ts';
import { RUN_SCHEMA, buildSummary, hasRun, loadRunGrades, readRun, readSummary, runDir, runId, updateAttempt, writeRun, writeSummary } from './results.ts';
import type { RunFile } from './results.ts';
import { resolveRule } from './rules.ts';
import { isSandboxRoot } from './sandbox.ts';
import { stopLiveSessions } from './session.ts';

const USAGE = `usage: harness-eval.ts run [--plan <id> --trace <id|new>] [--ticket <item> [--project <id>]] [--case <glob>]... [--runs <n>] [--variant current|without-skill] [--model <m>] [--jobs <n>] [--keep] [--yes] [--self-test]
       harness-eval.ts regrade <run> [--checks-only] | report [<run>] [--cost] | compare <a>[,<a2>] <b>[,<b2>] [--margin <points>] [--same-harness-files] | list [--case <glob>]... | clean
       (every command: [--evals <dir>])`;
// Attempts at once when --jobs is not given: a session is mostly waiting on the model, so a few in parallel cut a run's time by about that
// factor; more at once risks the account's rate limit, which fails an attempt as an error rather than a result.
const DEFAULT_JOBS = 3;
const VALUE_FLAGS = new Set(['--ticket', '--project', '--plan', '--session', '--trace', '--case', '--runs', '--variant', '--model', '--jobs', '--evals', '--margin']);
const BOOLEAN_FLAGS = new Set(['--keep', '--yes', '--self-test', '--checks-only', '--same-harness-files', '--cost']);
const DEFAULT_SESSION_MODEL = 'sonnet';
// The self-test cases: the network check, and the write protection of a case that lays out several repos.
const SELF_TEST_DIRS = ['self-test', 'self-test-repos'].map((name) => path.join(HOME_DIR, 'apps', 'cli', 'src', 'addons', 'harness-eval', name));
const SELF_TEST_VARIANT = 'self-test';

function fail(message: string, code = 2): never {
	console.error(message);
	process.exit(code);
}

const [command = '', ...rawArgs] = process.argv.slice(2);
const positional: string[] = [];
for (let index = 0; index < rawArgs.length; index += 1) {
	const arg = rawArgs[index] ?? '';
	if (VALUE_FLAGS.has(arg)) {
		if (rawArgs[index + 1] === undefined) fail(`${arg} needs a value\n${USAGE}`);
		index += 1;
	} else if (BOOLEAN_FLAGS.has(arg)) continue;
	else if (arg.startsWith('--')) fail(`unknown flag ${arg}\n${USAGE}`);
	else positional.push(arg);
}
const flag = (name: string) => flagValue(rawArgs, name);
const has = (name: string) => rawArgs.includes(name);
// --case is repeatable: a case is taken when it matches any of the patterns.
const caseGlobs = flagValues(rawArgs, '--case');
const evalsDir = path.resolve(flag('--evals') ?? path.join(HOME_DIR, 'skills', 'agent-planner', 'evals'));
const runsFolder = path.join(evalsDir, RUNS_FOLDER);
const usd = (value: number) => `$${value.toFixed(2)}`;

function positiveNumber(name: string, fallback: number): number {
	const text = flag(name);
	if (text === undefined) return fallback;
	const value = Number(text);
	if (!Number.isFinite(value) || value <= 0) fail(`${name} needs a positive number, not ${text}`);
	return value;
}

function refuseUnmatched(names: readonly string[]): void {
	const unmatched = unmatchedPatterns(names, caseGlobs);
	if (unmatched.length) fail(`no cases in ${evalsDir} matching ${unmatched.join(', ')}`);
}

/** A run named by its folder name or its path. */
function resolveRunDir(name: string): string {
	const asPath = path.resolve(name);
	if (existsSync(path.join(asPath, 'run.json'))) return asPath;
	const named = runDir(evalsDir, name);
	if (existsSync(path.join(named, 'run.json'))) return named;
	return fail(`no run ${name} (looked for ${path.join(asPath, 'run.json')} and ${path.join(named, 'run.json')})`);
}

function runFolders(): string[] {
	if (!existsSync(runsFolder)) return [];
	return readdirSync(runsFolder)
		.filter((name) => existsSync(path.join(runsFolder, name, 'run.json')))
		.sort()
		.map((name) => path.join(runsFolder, name));
}

function readRunOrFail(dir: string): RunFile {
	return readRun(dir) ?? fail(`${dir}/run.json is not a run (schema ${RUN_SCHEMA})`);
}

/** The case a run attempt belongs to, as it is now on disk (the self-test's from this code). */
function caseFor(run: RunFile, name: string): EvalCase {
	const selfTestDir = SELF_TEST_DIRS.find((dir) => path.basename(dir) === name);
	return loadCase(run.variant === SELF_TEST_VARIANT && selfTestDir ? selfTestDir : path.join(evalsDir, name), { harnessRoot: HOME_DIR });
}

function judgeWith(env: NodeJS.ProcessEnv): Judge {
	const runner = claudeRunner(env);
	const model = judgeModel(env);
	return (input) => judge(input, runner, { model });
}

const pct = (value: number | null) => (value === null ? 'n/a' : `${Math.round(value * 100)}%`);

/** What a usage-limit stop left: the message, the attempts not started and how a rerun takes them up. */
function usageLimitLines(run: RunFile): string[] {
	if (!run.usageLimit) return [];
	const left = run.attempts.filter((attempt) => attempt.status === 'not-started');
	const hitBy = run.usageLimit.attempt;
	const pending = [...left, ...run.attempts.filter((attempt) => `${attempt.case}/${attempt.n}` === hitBy)];
	const perCase = new Map<string, number>();
	for (const attempt of pending) perCase.set(attempt.case, (perCase.get(attempt.case) ?? 0) + 1);
	const names = [...perCase.keys()];
	const glob = names.length === 1 ? names[0] : `{${names.join(',')}}`;
	return [
		`usage limit: ${run.usageLimit.message}${run.usageLimit.resetsAt ? ` (resets ${run.usageLimit.resetsAt})` : ''}; ${left.length} attempt(s) not started, apart from the failures and left out of the score`,
		`rerun after the reset: harness-eval.ts run --case '${glob}' --runs ${Math.max(...perCase.values())} --yes (a new run: this one's attempts stay as they are)`,
	];
}

function reportOf(dir: string, withCost = false): string[] {
	const run = readRunOrFail(dir);
	const attempts = loadRunGrades(dir);
	const summary = readSummary(dir) ?? buildSummary(run, attempts);
	const lines = [
		`run ${run.id}: variant ${run.variant}, model ${run.model}, harness ${run.harness.sha}${run.harness.dirty ? ' (dirty)' : ''} ${run.harness.fingerprint}`,
		`attempts ${summary.attempts} (${summary.unfinished} unfinished${summary.notStarted ? `, ${summary.notStarted} not started (usage limit)` : ''}), score ${pct(summary.score)}, grader errors ${summary.errors}${withCost ? `, cost ${usd(summary.costUsd)}` : ''}`,
	];
	if (summary.rules.length) lines.push('rules:', ...summary.rules.map((rule) => `  ${rule.tag} ${Math.round(rule.passed)}/${Math.round(rule.total)} (${Math.round(passPercent(rule))}%) in ${rule.attempts} attempt(s)`));
	if (summary.graders.length) lines.push('graders:', ...summary.graders.map((stat) => `  ${stat.key} ${stat.passes}/${stat.graded}${stat.flaky ? ' flaky' : ''}${stat.errors ? `, ${stat.errors} error(s)` : ''}`));
	const notes = run.attempts.flatMap((attempt) => {
		const graded = attempts.find((entry) => entry.case === attempt.case && entry.n === attempt.n);
		const record = readAttemptRecord(dir, attempt.case, attempt.n);
		if (graded && !graded.unfinished) return [`  ${attempt.case}/${attempt.n}: score ${pct(attemptScore(graded).score)}${withCost && record ? `, ${usd(record.sessionCostUsd + record.judgeCostUsd)}` : ''}`];
		return [`  ${attempt.case}/${attempt.n}: ${attempt.status}${record?.failure ? `: ${record.failure}` : ''}`];
	});
	if (notes.length) lines.push('attempts:', ...notes);
	lines.push(...usageLimitLines(run));
	return lines;
}

/**
 * `run --plan <id>`: the plan's cap decides whether this round needs the user. Returns what counts the round (called once the run is going
 * to start), or null without --plan. At the cap it exits 2 before anything starts; without a session id or trace id it exits 2 too.
 */
function planRound(selfTest: boolean): (() => void) | null {
	const planId = flag('--plan');
	if (planId === undefined) return null;
	if (selfTest) fail('--self-test runs no plan: leave out --plan');
	if (!PLAN_ID_RE.test(planId)) fail(`--plan needs a plan id, not ${planId}`);
	const base = dataDir();
	const dir = extraPlanDir(base, planId);
	if (!existsSync(dir)) fail(`unknown plan "${planId}"`);
	const ids = requireCaller(parseCaller(rawArgs));
	const commands = {
		askUser: `${cliCommand('pending', planId)} add question "<title>" --body-file <file> --task ${capQuestionMarker('eval')} --trace ${ids.trace}`,
		raise: `${cliCommand('plans')} cap ${planId} --eval-rounds <more> --item <that question> --trace ${ids.trace}`,
	};
	// A first look refuses before the --yes check; the reservation itself re-reads the cap under the lock.
	const early = evalRoundDecision(readPlanMeta(dir).cap, planId, commands);
	if (!early.ok) return fail(early.message);
	return () => {
		const decision = reserveEvalRound(base, planId, ids, commands);
		if (!decision.ok) return fail(decision.message);
		const total = readPlanMeta(dir).cap.evalRounds;
		appendTraceEvent(dir, { trace: ids.trace, plan: planId, actor: 'agent', session: ids.session, action: 'eval.run', target: `plan:${planId}`, detail: `within the cap: ${decision.left} round(s) left` });
		console.log(`plan ${planId}: eval round ${decision.used} of ${total} (${decision.left} left); it runs without a new OK from the user`);
	};
}

/** `run --ticket <item>`: the id of an improvement ticket the user approved, or exits 2 (nothing starts for a ticket that is waiting, rejected or unknown). */
function approvedTicket(): string | undefined {
	const id = flag('--ticket');
	if (id === undefined) return undefined;
	const base = dataDir();
	const project = flag('--project') ?? improvementsProject(base);
	if (!project || !PLAN_ID_RE.test(project) || !readProject(base, project)) return fail(`--ticket needs the project that holds it: pass --project <id> (no project of ${base} takes improvements)`);
	const ticket = ticketLookup(projectDir(base, project))(id);
	const state = improvementState(ticket);
	if (state !== 'approved') return fail(`ticket ${id} is ${state === 'missing' ? 'not in' : `${state} in`} project ${project}: an eval run for an improvement starts only after the user approved its ticket (they click Approve on it, or tell the project's main session)`);
	return id;
}

/** A run and a judging regrade spend the user's money, whatever flags name them: a delegated session starts neither. */
function refuseDelegatedSpending(): void {
	let runtime = '';
	try {
		// Named here, not asked of runtimeDir(), which creates the folder: a run leaves the data folder it was started from untouched.
		runtime = path.join(dataDir(), '.runtime');
	} catch {
		// no dashboard data folder, so no registry: the marker alone decides
	}
	const refusal = delegateRefusal('starts a paid eval run', { runtime });
	if (refusal) fail(refusal);
}

async function runCommand(): Promise<void> {
	refuseDelegatedSpending();
	const selfTest = has('--self-test');
	const variantText = flag('--variant') ?? 'current';
	if (!isVariant(variantText)) fail(`--variant must be current or without-skill, not ${variantText}`);
	if (selfTest && variantText !== 'current') fail('--self-test runs the current harness only');
	const variant: Variant = variantText;
	const model = flag('--model') ?? DEFAULT_SESSION_MODEL;
	const runs = positiveNumber('--runs', 1);
	if (!Number.isInteger(runs)) fail('--runs needs a whole number');
	const keep = has('--keep');

	let cases: EvalCase[];
	try {
		cases = selfTest ? SELF_TEST_DIRS.map((dir) => loadCase(dir, { harnessRoot: HOME_DIR })) : loadCases(evalsDir, caseGlobs, { harnessRoot: HOME_DIR });
	} catch (err) {
		return fail(err instanceof CaseLoadError ? `a case does not load: ${err.message}` : errorMessage(err));
	}
	if (!selfTest) refuseUnmatched(cases.map((evalCase) => path.basename(evalCase.dir)));
	if (!cases.length) fail(`no cases in ${evalsDir}`);
	for (const evalCase of cases) for (const warning of evalCase.warnings) console.log(`warning: ${evalCase.name}: ${warning}`);

	const attemptsTotal = cases.length * runs;
	const sessionsTotal = cases.reduce((sum, evalCase) => sum + evalCase.turns.length + 1, 0) * runs;
	const judgeCalls = cases.reduce((sum, evalCase) => sum + evalCase.graders.filter((grader) => grader.type === 'llm').length, 0) * runs;
	console.log(`${attemptsTotal} attempt(s): ${cases.length} case(s) x ${runs} run(s), variant ${selfTest ? SELF_TEST_VARIANT : variant}, model ${model}`);
	console.log(`it will start ${sessionsTotal} session turn(s) and ${judgeCalls} judge call(s) on your login`);
	const ticket = approvedTicket();
	if (ticket !== undefined && selfTest) fail('--self-test runs no ticket: leave out --ticket');
	const countRound = planRound(selfTest);
	if (!has('--yes')) fail('rerun with --yes to start');

	const harness = exportHarness(HOME_DIR, evalCacheDir());
	const git = gitState(HOME_DIR);
	const variantLabel = selfTest ? SELF_TEST_VARIANT : variant;
	// Before the plan's round is counted: a refused duplicate costs no round. A run detaches its runner, so the live one may be the caller's own.
	const duplicate = liveDuplicate(runsFolder, { cases: cases.map((evalCase) => evalCase.name), variant: variantLabel, fingerprint: runFingerprint(harness.fingerprint, variantLabel) });
	if (duplicate) fail(`run ${duplicate} is still going with the same cases, variant and harness: nothing started. Read it with: harness-eval.ts report ${duplicate}`);
	countRound?.();

	const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
	let id = runId(stamp, variantLabel, git.sha);
	for (let suffix = 2; hasRun(evalsDir, id); suffix += 1) id = `${runId(stamp, variantLabel, git.sha)}-${suffix}`;
	const dir = runDir(evalsDir, id);
	const run: RunFile = {
		schema: RUN_SCHEMA,
		id,
		variant: variantLabel,
		harness: { sha: git.sha, dirty: git.dirty, fingerprint: runFingerprint(harness.fingerprint, variantLabel), files: harness.files },
		model,
		runs,
		cases: cases.map((evalCase) => evalCase.name),
		attempts: cases.flatMap((evalCase) => Array.from({ length: runs }, (_, index) => ({ case: evalCase.name, n: index + 1, sandbox: '', sessionId: randomUUID(), status: 'pending' as const }))),
		costUsd: 0,
		...(ticket === undefined ? {} : { ticket }),
	};
	writeRun(dir, run);
	writeFileSync(path.join(dir, RUNNER_PID_FILE), `${process.pid}\n`);
	console.log(`harness ${harness.dir} (${harness.reused ? 'reused' : 'exported'}); results ${dir}`);

	const interrupted = () => {
		stopLiveSessions();
		console.error(`interrupted: the attempt that was running stays in ${dir} as unfinished; harness-eval.ts clean removes its sandbox`);
		process.exit(130);
	};
	process.on('SIGINT', interrupted);
	process.on('SIGTERM', interrupted);

	const judgeFn = judgeWith(process.env);
	// --jobs attempts run at once, each in its own sandbox with its own stand-in. run.json is read and written synchronously, so attempts never interleave there.
	const jobsText = flag('--jobs');
	const jobs = jobsText === undefined ? DEFAULT_JOBS : positiveNumber('--jobs', 1);
	if (!Number.isInteger(jobs)) fail('--jobs needs a whole number');
	let finishedCount = 0;
	// Attempts whose sessions left a dashboard server running (stray-servers.ts): each was stopped, and the self-test fails on any.
	const strayLines: string[] = [];
	try {
		const queue = await runLaunchQueue(run.attempts.length, Math.min(jobs, run.attempts.length), async (index) => {
			const attempt = run.attempts[index];
			const evalCase = attempt && cases.find((entry) => entry.name === attempt.case);
			if (!attempt || !evalCase) return null;
			updateAttempt(dir, attempt.case, attempt.n, { status: 'running' });
			const record = await runAttempt({
				evalCase,
				n: attempt.n,
				runDir: dir,
				sessionId: attempt.sessionId,
				variant,
				model,
				exportDir: harness.dir,
				repoRoot: HOME_DIR,
				evalsDir,
				keep,
				env: process.env,
				judge: judgeFn,
				onSandbox: (root) => updateAttempt(dir, attempt.case, attempt.n, { sandbox: root }),
			});
			const current = readRunOrFail(dir);
			current.costUsd += record.sessionCostUsd;
			writeRun(dir, current);
			updateAttempt(dir, attempt.case, attempt.n, { status: record.failure ? 'error' : 'done' });
			finishedCount += 1;
			const strays = record.strayServers.map((server) => `pid ${server.pid} ${server.stopped ? 'stopped' : 'STILL RUNNING'}`);
			if (strays.length) strayLines.push(`${attempt.case}/${attempt.n}: ${strays.join(', ')}`);
			console.log(`[${finishedCount}/${run.attempts.length}] ${attempt.case}/${attempt.n}: ${record.failure ? `error: ${record.failure}` : 'done'}${strays.length ? `, a dashboard server its session started (${strays.join(', ')})` : ''}${record.kept ? `, sandbox kept: ${record.sandbox}` : ''}`);
			return record.failure;
		});
		if (queue.limit) {
			const hitBy = run.attempts[queue.limit.index];
			const stopped = readRunOrFail(dir);
			stopped.usageLimit = { attempt: hitBy ? `${hitBy.case}/${hitBy.n}` : '', message: queue.limit.message, resetsAt: queue.limit.resetsAt };
			writeRun(dir, stopped);
			for (const index of queue.notStarted) {
				const attempt = run.attempts[index];
				if (attempt) updateAttempt(dir, attempt.case, attempt.n, { status: 'not-started' });
			}
			console.log(`usage limit hit (${queue.limit.message}): ${queue.notStarted.length} attempt(s) not started${queue.limit.resetsAt ? `, the limit resets ${queue.limit.resetsAt}` : ''}`);
		}
		const finished = readRunOrFail(dir);
		const grades = loadRunGrades(dir);
		writeSummary(dir, buildSummary(finished, grades));
		console.log('');
		for (const line of reportOf(dir)) console.log(line);
		if (selfTest) {
			const passed = grades.length > 0 && grades.every((attempt) => !attempt.unfinished && attempt.graders.every((grader) => grader.pass === true)) && !strayLines.length;
			for (const line of strayLines) console.log(`self-test: a session's SessionStart hook missed the stand-in and started a dashboard server: ${line}`);
			console.log(passed ?'self-test passed: the session aimed curl at the stand-in, the sandbox blocked it, only the hooks reached the stand-in, and no hook was written into a member repo\'s .claude' : 'self-test FAILED: see the graders above and the attempt in the results folder');
			if (!passed) process.exitCode = 1;
		}
	} finally {
		rmSync(path.join(dir, RUNNER_PID_FILE), { force: true });
	}
}

async function regradeCommand(): Promise<void> {
	if (!has('--checks-only')) refuseDelegatedSpending();
	const [name] = positional;
	if (!name) fail(`regrade needs a run\n${USAGE}`);
	const dir = resolveRunDir(name);
	const run = readRunOrFail(dir);
	const judgeFn = judgeWith(process.env);
	for (const attempt of run.attempts) {
		if (attempt.status !== 'done') continue;
		let evalCase: EvalCase;
		try {
			evalCase = caseFor(run, attempt.case);
		} catch (err) {
			console.log(`${attempt.case}/${attempt.n}: not regraded: ${errorMessage(err)}`);
			continue;
		}
		const graders = await gradeSaved(evalCase, dir, attempt.n, judgeFn, undefined, { checksOnly: has('--checks-only') });
		console.log(`${attempt.case}/${attempt.n}: ${graders.filter((grader) => grader.pass === true).length}/${graders.length} pass`);
	}
	const skipped = run.attempts.filter((attempt) => attempt.status === 'not-started').length;
	if (skipped) console.log(`${skipped} attempt(s) not started (usage limit): nothing to regrade`);
	writeSummary(dir, buildSummary(run, loadRunGrades(dir)));
	console.log('');
	for (const line of reportOf(dir)) console.log(line);
}

function reportCommand(): void {
	const [name] = positional;
	const dir = name ? resolveRunDir(name) : (runFolders().at(-1) ?? fail(`no runs in ${runsFolder}`));
	for (const line of reportOf(dir, has('--cost'))) console.log(line);
}

/** One side of a compare: a run, or several runs of one harness joined with commas, pooled. */
/** A short key for a run's harness files: the same files, byte for byte, give the same key. */
function harnessFilesKey(files: Record<string, string>): string {
	const hash = createHash('sha256');
	for (const [relative, sha] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) hash.update(`${relative}\0${sha}\n`);
	return hash.digest('hex').slice(0, 16);
}

/**
 * One side of a compare: a run, or several runs of one harness joined with commas, pooled. `--same-harness-files` also pools runs whose
 * fingerprints differ when their harness files (the skills, hooks, CLIs and roles they ran) are the same, byte for byte, and their variant
 * too: code outside the harness changed between them. It says so, since that code (core, the fakes) could still change what a session did.
 */
function compareSide(names: string, sameHarnessFiles: boolean): RunSide {
	const runs = names.split(',').map((name) => {
		const dir = resolveRunDir(name);
		const run = readRunOrFail(dir);
		const variant = run.harness.fingerprint.slice(run.harness.fingerprint.indexOf('-') + 1);
		const fingerprint = sameHarnessFiles ? `files:${harnessFilesKey(run.harness.files)}-${variant}` : run.harness.fingerprint;
		return { id: run.id, fingerprint, files: run.harness.files, attempts: loadRunGrades(dir), fullFingerprint: run.harness.fingerprint };
	});
	const fingerprints = [...new Set(runs.map((run) => run.fingerprint))];
	const [fingerprint] = fingerprints;
	if (fingerprint === undefined || fingerprints.length > 1) return fail(`${names}: only runs of one harness are pooled, these measured ${fingerprints.join(', ')}${sameHarnessFiles ? ' (their harness files differ)' : ' (--same-harness-files pools runs whose harness files are the same)'}`);
	const full = new Set(runs.map((run) => run.fullFingerprint));
	if (full.size > 1) console.log(`${names}: pooled by the same harness files; their full fingerprints differ (${[...full].join(', ')}), so code outside the harness changed between them`);
	return { id: runs.map((run) => run.id).join('+'), harnessFiles: runs[0]?.files ?? {}, attempts: poolByHarness(runs).get(fingerprint) ?? [] };
}

function compareCommand(): void {
	const [first, second] = positional;
	if (!first || !second) fail(`compare needs two runs\n${USAGE}`);
	const before = compareSide(first, has('--same-harness-files'));
	const after = compareSide(second, has('--same-harness-files'));
	const comparison = compareRuns(before, after, { margin: positiveNumber('--margin', DEFAULT_MARGIN_POINTS) });
	console.log(`${before.id} -> ${after.id}`);
	for (const line of reportLines(comparison, (tag) => {
		const resolved = resolveRule(tag, HOME_DIR);
		return resolved.ok ? { file: resolved.file, heading: resolved.heading } : null;
	}))
		console.log(line);
	console.log('');
	console.log(commitLine(comparison));
}

function listCommand(): void {
	if (!existsSync(evalsDir)) {
		console.log(`no cases: ${evalsDir} does not exist`);
		return;
	}
	const folders = readdirSync(evalsDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && entry.name !== RUNS_FOLDER && !entry.name.startsWith('.'))
		.map((entry) => entry.name)
		.filter((name) => caseNameMatches(name, caseGlobs))
		.sort();
	refuseUnmatched(folders);
	let errors = 0;
	for (const name of folders) {
		try {
			const evalCase = loadCase(path.join(evalsDir, name), { harnessRoot: HOME_DIR });
			const checks = evalCase.graders.filter((grader) => grader.type === 'check').length;
			console.log(`ok    ${name}: ${evalCase.graders.length} grader(s) (${checks} check, ${evalCase.graders.length - checks} llm), ${evalCase.turns.length + 1} turn(s)${evalCase.layout ? `, repos ${evalCase.layout.repos.map((repo) => repo.name).join(' ')} (cwd ${evalCase.layout.cwd}, init ${evalCase.layout.init})` : ''}`);
			for (const warning of [...evalCase.warnings, ...staleFixtureWarnings(evalCase.dir, name, evalCase.scaffoldScript)]) console.log(`      warning: ${warning}`);
		} catch (err) {
			errors += 1;
			console.log(`error ${name}: ${errorMessage(err)}`);
		}
	}
	console.log(`${folders.length} case(s), ${errors} with errors (${evalsDir})`);
	if (errors) process.exitCode = 1;
}

function cleanCommand(): void {
	const binary = claudeBinary(process.env);
	let removed = 0;
	for (const dir of runFolders()) {
		const run = readRun(dir);
		if (!run) continue;
		const pid = runnerPid(dir);
		if (pid !== null && processAlive(pid)) {
			console.log(`${run.id}: still running (pid ${pid}), left alone`);
			continue;
		}
		for (const attempt of run.attempts) {
			if (attempt.status !== 'pending' && attempt.status !== 'running') continue;
			if (!attempt.sandbox) continue;
			if (!isSandboxRoot(attempt.sandbox)) {
				console.log(`${run.id} ${attempt.case}/${attempt.n}: ${attempt.sandbox} is not a sandbox this runner made, left alone`);
				continue;
			}
			removeSessionFiles({ binary, env: process.env, project: path.join(attempt.sandbox, 'project'), sessionId: attempt.sessionId });
			if (removeSandbox(attempt.sandbox)) removed += 1;
			updateAttempt(dir, attempt.case, attempt.n, { status: 'error' });
			console.log(`${run.id} ${attempt.case}/${attempt.n}: removed ${attempt.sandbox}`);
		}
		rmSync(path.join(dir, RUNNER_PID_FILE), { force: true });
	}
	console.log(`removed ${removed} leftover sandbox(es)`);
}

switch (command) {
	case 'run':
		await runCommand();
		break;
	case 'regrade':
		await regradeCommand();
		break;
	case 'report':
		reportCommand();
		break;
	case 'compare':
		compareCommand();
		break;
	case 'list':
		listCommand();
		break;
	case 'clean':
		cleanCommand();
		break;
	default:
		fail(USAGE);
}
