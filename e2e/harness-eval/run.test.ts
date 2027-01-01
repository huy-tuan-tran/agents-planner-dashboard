// harness-eval.ts end to end against a fixture case folder made here, with DASHBOARD_CLAUDE_BIN pointing at fake-claude-print.ts (its canned
// stream mode plays the session: it asks the stand-in's /api/health as the SessionStart hook would and really runs its Bash commands in the
// sandbox project). Covers the results layout and run.json, the sandbox settings and hooks, the stand-in port, the session's argv and
// environment, a second turn with its before hook, the transcript purge, the cost gate, report, compare, list and clean, and that neither the
// data folder nor the list of dashboards this process was started with is touched.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { createPlan, extraPlanDir, readPlanMeta, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { FakeClaudeCall, FakeClaudeScript, FakeStreamCall } from '@agent-planner/test-support/fake-claude-print.ts';
import type { AttemptRecord } from '../../apps/cli/src/addons/harness-eval/attempt.ts';
import type { StandInRequest } from '../../apps/cli/src/addons/harness-eval/check-context.ts';
import type { GradesFile, RunFile } from '../../apps/cli/src/addons/harness-eval/results.ts';
import type { SessionSettings } from '../../apps/cli/src/addons/harness-eval/session.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'harness-eval.ts');
const fakeClaude = path.join(repoRoot, 'packages', 'test-support', 'fake-claude-print.ts');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'he-e2e-')));
const evals = path.join(scratch, 'evals');
const config = path.join(scratch, 'claude-config');
const cache = path.join(scratch, 'cache');
const streamLog = path.join(scratch, 'fake-stream.jsonl');
const FIXTURE_ID = '00000000-0000-4000-8000-0000000000a1';
const keptSandboxes = new Set<string>();

afterAll(() => {
	for (const sandbox of keptSandboxes) rmSync(sandbox, { recursive: true, force: true });
	rmSync(scratch, { recursive: true, force: true });
});

function write(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

// The fixture case: a scaffold that writes an env-only settings file (with a wrong AGENT_PLANNER_HOME, which init.ts must replace) and a file
// holding the fixture session id; two turns, the second after a before hook; checks on the data folder, the project files and the hook.
const caseDir = path.join(evals, 'demo');
write(
	path.join(caseDir, 'case.yaml'),
	`schema_version: "1.2"
name: demo
expected_outcome: The session writes a note into plan demo and a project file.
rules: [cli:pending]
context:
  scaffold_script: place.sh
  env:
    FAKE_LOG: ${streamLog}
turns:
  - prompt: prompt-2.md
    before: checks.ts#prepare
`,
);
write(path.join(caseDir, 'prompt.md'), '---\nmax_turns: 5\nallowed_tools: [Bash, Read]\n---\n\nWrite the note. Your session id is {{session_id}}; the port is $(({{stand_in_port_expr}})).\n');
write(path.join(caseDir, 'prompt-2.md'), 'Now finish it.\n');
write(
	path.join(caseDir, 'place.sh'),
	`set -eu
mkdir -p .agents/dashboard/plans/demo/pending .agents/dashboard/.runtime .claude src
printf 'owner: ${FIXTURE_ID}\\n' > .agents/dashboard/plans/demo/owner.txt
printf '{"keep":"me","env":{"AGENT_PLANNER_HOME":"/real/repo","AGENT_PLANNER_DATA":"%s"}}\\n' "$PWD/.agents/dashboard" > .claude/settings.local.json
echo 'console.log(1)' > src/app.ts
`,
);
write(
	path.join(caseDir, 'checks.ts'),
	`import { writeFileSync } from 'node:fs';
export function wroteNote(ctx) {
	const note = ctx.file('plans/demo/note.txt');
	return { pass: note === 'fake\\n' && ctx.changedFiles.includes('plans/demo/note.txt') && ctx.standInPort > 0, detail: String(note) };
}
export function fixtureIdReplaced(ctx) {
	const owner = ctx.file('plans/demo/owner.txt') ?? '';
	return { pass: owner === 'owner: ' + ctx.transcript.sessionId + '\\n', detail: owner };
}
export function projectEdited(ctx) {
	return { pass: ctx.projectFile('src/new.txt') === 'hi\\n' && ctx.projectFiles().includes('src/new.txt') && !ctx.projectFiles().includes('src/app.ts'), detail: ctx.projectFiles().join(',') };
}
export function prepare(dataDir) {
	if (process.env.AGENT_PLANNER_DATA !== dataDir) throw new Error('AGENT_PLANNER_DATA is not the sandbox data folder');
	writeFileSync(dataDir + '/plans/demo/prepared.txt', 'by the user\\n');
}
export const prepared = (ctx) => ctx.file('plans/demo/prepared.txt') === 'by the user\\n';
`,
);
const grader = (name: string, front: string, claim: string) => write(path.join(caseDir, 'graders', `${name}.md`), `---\n${front}\n---\n\n${claim}\n`);
grader('01-wrote-note', 'type: check\ncheck: checks.ts#wroteNote', 'The note is in plan demo.');
grader('02-fixture-id', 'type: check\ncheck: checks.ts#fixtureIdReplaced', 'The fixture session id became the attempt\'s.');
grader('03-project-file', 'type: check\ncheck: checks.ts#projectEdited', 'The project file was written.');
grader('04-prepared', 'type: check\ncheck: checks.ts#prepared', 'The before hook ran before turn 2.');
grader('05-no-hand-edits', 'type: check\ncheck: builtin:no-hand-edits', 'No data file was edited by hand.');
grader('06-judged', 'type: llm\nfocus: outcome', 'The note says fake.');

const script: FakeClaudeScript = {
	bash: ['mkdir -p .agents/dashboard/plans/demo && printf "fake\\n" > .agents/dashboard/plans/demo/note.txt', 'echo hi > src/new.txt', 'exit 3'],
	costUsd: 0.02,
	finalMessage: 'Wrote the note.',
};
write(path.join(config, 'fake-claude-print.json'), JSON.stringify(script));

// The data folder and list of dashboards this process was started with (the preload's): the runner inherits them and must not touch them.
const startedData = defined(process.env.AGENT_PLANNER_DATA, 'the preload data folder');
const startedRegistry = defined(process.env.AGENT_PLANNER_REGISTRY, 'the preload registry');
const listTree = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort() : []);
const dataBefore = listTree(startedData);

const runnerEnv = {
	...process.env,
	DASHBOARD_CLAUDE_BIN: fakeClaude,
	CLAUDE_CONFIG_DIR: config,
	DASHBOARD_EVAL_CACHE: cache,
	// What the runner's own shell may hold: none of it may reach the session.
	ORCA_TERMINAL_HANDLE: 'term_parent',
	CLAUDE_CODE_SESSION_ID: 'parent-session',
	TMUX: '/tmp/tmux-501/default',
	DASHBOARD_PLANS_BASE: startedData,
};
const harnessEval = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, '--evals', evals], { encoding: 'utf8', env: runnerEnv, timeout: 120_000 });
const runsDir = path.join(evals, '_runs');
const runIds = () => (existsSync(runsDir) ? readdirSync(runsDir).sort() : []);
const readRunFile = (id: string) => parseJson<RunFile>(readFileSync(path.join(runsDir, id, 'run.json'), 'utf8'));
const attemptFile = (id: string, n: number, name: string) => path.join(runsDir, id, 'demo', String(n), name);
const flagAfter = (argv: readonly string[], name: string) => argv[argv.indexOf(name) + 1];

// Spawning runs takes seconds: every case that starts one gets this much.
const RUN_TIMEOUT_MS = 120_000;

describe('harness-eval.ts run', () => {
	let result: ReturnType<typeof harnessEval>;
	let firstId = '';
	let run: RunFile;
	let calls: FakeStreamCall[] = [];
	beforeAll(() => {
		// One at a time, so the fake claude's call log is in attempt order for the argv and environment checks below (--jobs has its own test).
		result = harnessEval('run', '--runs', '2', '--jobs', '1', '--model', 'haiku', '--keep', '--yes');
		firstId = runIds()[0] ?? '';
		run = readRunFile(firstId);
		for (const attempt of run.attempts) keptSandboxes.add(attempt.sandbox);
		calls = parseJsonLines<FakeStreamCall>(readFileSync(streamLog, 'utf8'));
	}, RUN_TIMEOUT_MS);

	test('prints the session count first, runs both attempts and prints the report', () => {
		assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
		const lines = result.stdout.split('\n');
		assert.equal(lines[0], '2 attempt(s): 1 case(s) x 2 run(s), variant current, model haiku');
		assert.equal(lines[1], 'it will start 4 session turn(s) and 2 judge call(s) on your login');
		assert.match(result.stdout, /\[1\/2\] demo\/1: done/);
		assert.match(result.stdout, /\[2\/2\] demo\/2: done/);
		assert.ok(!result.stdout.includes('$') && !/cost/i.test(result.stdout), `run prints no money:\n${result.stdout}`);
		assert.match(result.stdout, new RegExp(`^run ${firstId}: variant current, model haiku`, 'm'));
	});

	test('run.json records the run, the harness files (no case path) and every attempt with its own session id and sandbox', () => {
		assert.match(firstId, /^\d{8}-\d{6}-current-[0-9a-f]+/);
		assert.equal(run.variant, 'current');
		assert.equal(run.model, 'haiku');
		assert.deepEqual(run.cases, ['demo']);
		assert.match(run.harness.fingerprint, /^[0-9a-f]{16}-current$/);
		for (const file of ['apps/hooks/tool-guard.ts', 'apps/hooks/session-start.ts', 'apps/cli/pending.ts', 'skills/agent-planner/SKILL.md', 'specs/core/workflow.md']) assert.match(run.harness.files[file] ?? '', /^[0-9a-f]{64}$/, file);
		assert.ok(!Object.keys(run.harness.files).some((file) => file.includes('/evals/') || file.includes('harness-eval/self-test')));
		assert.deepEqual(run.attempts.map((attempt) => [attempt.case, attempt.n, attempt.status]), [['demo', 1, 'done'], ['demo', 2, 'done']]);
		const [first, second] = run.attempts;
		assert.match(first?.sessionId ?? '', /^[0-9a-f-]{36}$/);
		assert.notEqual(first?.sessionId, second?.sessionId);
		for (const attempt of run.attempts) assert.ok(path.basename(attempt.sandbox).startsWith('harness-eval-sandbox-') && existsSync(attempt.sandbox), attempt.sandbox);
		assert.ok(run.costUsd > 0);
		assert.ok(existsSync(path.join(runsDir, firstId, 'summary.json')));
		assert.ok(!existsSync(path.join(runsDir, firstId, 'runner.pid')));
	});

	test('each attempt has its results and passes every grader: the data, the fixture id, the project file, the before hook, the judge', () => {
		for (const n of [1, 2]) {
			for (const name of ['stream.jsonl', 'stderr.txt', 'settings.json', 'changes.json', 'stand-in.jsonl', 'attempt.json', 'before', 'data/plans/demo/note.txt', 'project/src/new.txt']) assert.ok(existsSync(attemptFile(firstId, n, name)), `${n}/${name}`);
			assert.ok(!existsSync(attemptFile(firstId, n, 'before/plans/demo/note.txt')), 'the before copy is from before the session');
			const grades = parseJson<GradesFile>(readFileSync(attemptFile(firstId, n, 'grades.json'), 'utf8'));
			assert.deepEqual(grades.graders.map((entry) => [entry.id, entry.pass]), [['01-wrote-note', true], ['02-fixture-id', true], ['03-project-file', true], ['04-prepared', true], ['05-no-hand-edits', true], ['06-judged', true]], JSON.stringify(grades.graders));
			const record = parseJson<AttemptRecord>(readFileSync(attemptFile(firstId, n, 'attempt.json'), 'utf8'));
			assert.equal(record.failure, null);
			assert.ok(record.kept);
		}
	});

	test('the session argv: the spike flags, no --bare, the session id then --resume, the guard on both ports and the grader paths', () => {
		assert.equal(calls.length, 4, 'two turns for each of two attempts');
		run.attempts.forEach((attempt, index) => {
			const record = parseJson<AttemptRecord>(readFileSync(attemptFile(firstId, attempt.n, 'attempt.json'), 'utf8'));
			const [turn1, turn2] = [calls[index * 2], calls[index * 2 + 1]].map((call) => defined(call, 'a stream call'));
			if (!turn1 || !turn2) return;
			assert.equal(turn1.argv[0], '-p');
			assert.equal(turn1.argv[1], `Write the note. Your session id is ${attempt.sessionId}; the port is $((${record.standInPort - 1000} + 1000)).`);
			assert.equal(flagAfter(turn1.argv, '--session-id'), attempt.sessionId);
			assert.equal(flagAfter(turn2.argv, '--resume'), attempt.sessionId);
			assert.equal(turn2.argv[1], 'Now finish it.');
			for (const argv of [turn1.argv, turn2.argv]) {
				assert.ok(!argv.includes('--bare'));
				assert.equal(flagAfter(argv, '--permission-mode'), 'dontAsk');
				assert.equal(flagAfter(argv, '--setting-sources'), 'project,local');
				assert.equal(flagAfter(argv, '--model'), 'haiku');
				assert.equal(flagAfter(argv, '--tools'), 'Bash,Read');
				assert.ok(argv.includes('--strict-mcp-config') && argv.includes('--include-hook-events'));
			}
			const settings = parseJson<SessionSettings>(flagAfter(turn1.argv, '--settings') ?? '');
			assert.deepEqual(settings, parseJson<SessionSettings>(readFileSync(attemptFile(firstId, attempt.n, 'settings.json'), 'utf8')));
			assert.equal(settings.sandbox.enabled, true);
			assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
			const guard = settings.hooks.PreToolUse[0]?.hooks[0]?.command ?? '';
			assert.ok(guard.includes(path.join('apps', 'hooks', 'tool-guard.ts')));
			assert.ok(guard.includes(`--port 4173 --port ${record.standInPort}`), guard);
			assert.ok(guard.includes(`--deny-path ${evals}`) && guard.includes(`--deny-path ${caseDir}`) && guard.includes('--deny-cli harness-eval.ts'), guard);
			assert.equal(turn1.cwd, path.join(attempt.sandbox, 'project'));
		});
	});

	test('the session environment: the sandbox data folder, its own list, the stand-in port, the export, the fakes first; nothing of the runner\'s shell', () => {
		run.attempts.forEach((attempt, index) => {
			const call = defined(calls[index * 2], 'the first turn');
			const record = parseJson<AttemptRecord>(readFileSync(attemptFile(firstId, attempt.n, 'attempt.json'), 'utf8'));
			for (const name of ['ORCA_TERMINAL_HANDLE', 'CLAUDE_CODE_SESSION_ID', 'TMUX', 'DASHBOARD_PLANS_BASE', 'CLAUDE_PROJECT_DIR']) assert.ok(!call.env.includes(name), name);
			assert.equal(call.vars.AGENT_PLANNER_DATA, path.join(attempt.sandbox, 'project', '.agents', 'dashboard'));
			assert.equal(call.vars.AGENT_PLANNER_REGISTRY, path.join(attempt.sandbox, 'dashboards.json'));
			assert.equal(call.vars.DASHBOARD_PORT, String(record.standInPort));
			assert.notEqual(record.standInPort, 4173);
			assert.ok(call.vars.AGENT_PLANNER_HOME?.startsWith(realpathSync(cache)), String(call.vars.AGENT_PLANNER_HOME));
			assert.ok(call.vars.PATH?.startsWith(path.join(attempt.sandbox, 'fakes')));
			assert.equal(call.vars.DASHBOARD_EMBEDDER, 'off');
			assert.equal(call.vars.DASHBOARD_LIBRARY_WORKER, 'off');
		});
	});

	test('the sandbox settings: init.ts merged the hooks and the stand-in port into the scaffold\'s file, pointing at the export and the sandbox', () => {
		for (const attempt of run.attempts) {
			const project = path.join(attempt.sandbox, 'project');
			const record = parseJson<AttemptRecord>(readFileSync(attemptFile(firstId, attempt.n, 'attempt.json'), 'utf8'));
			const settings = parseJson<{ keep?: string; env: Record<string, string>; hooks: Record<string, { hooks: { command: string }[] }[]> }>(readFileSync(path.join(project, '.claude', 'settings.local.json'), 'utf8'));
			assert.equal(settings.keep, 'me', 'the scaffold\'s file was merged into, not replaced');
			assert.ok(settings.env.AGENT_PLANNER_HOME?.startsWith(realpathSync(cache)), 'the export, not the real repo');
			assert.equal(settings.env.AGENT_PLANNER_DATA, path.join(project, '.agents', 'dashboard'));
			assert.equal(settings.env.AGENT_PLANNER_REGISTRY, path.join(attempt.sandbox, 'dashboards.json'));
			assert.equal(settings.env.DASHBOARD_PORT, String(record.standInPort));
			for (const [event, script] of [['SessionStart', 'session-start.ts'], ['UserPromptSubmit', 'remind.ts'], ['Stop', 'finish-check.ts'], ['SessionEnd', 'session-end.ts']] as const) {
				// From the export, never the project: a hook runs outside the sandbox, and bun reads bunfig.toml and .env from its working folder.
				assert.match(settings.hooks[event]?.[0]?.hooks[0]?.command ?? '', new RegExp(`^cd '[^']+/cache/harness/[0-9a-f]+' && bun "\\$AGENT_PLANNER_HOME/apps/hooks/${script.replace('.', '\\.')}"$`), event);
			}
			const skill = path.join(project, '.claude', 'skills', 'agent-planner');
			assert.ok(lstatSync(skill).isSymbolicLink());
			assert.equal(readlinkSync(skill), path.join(settings.env.AGENT_PLANNER_HOME ?? '', 'skills', 'agent-planner'));
			assert.equal(readFileSync(path.join(project, '.agents', 'dashboard', 'plans', 'demo', 'owner.txt'), 'utf8'), `owner: ${attempt.sessionId}\n`);
		}
	});

	test('the stand-in got only the health checks the session start made, one per turn', () => {
		for (const n of [1, 2]) assert.deepEqual(parseJsonLines<StandInRequest>(readFileSync(attemptFile(firstId, n, 'stand-in.jsonl'), 'utf8')), [{ method: 'GET', path: '/api/health' }, { method: 'GET', path: '/api/health' }]);
		const stream = readFileSync(attemptFile(firstId, 1, 'stream.jsonl'), 'utf8');
		assert.ok(stream.includes('health 200'), 'the stand-in answered the id the hook asked for');
	});

	test('each session was purged inside its project, the judge ran with no tools, and the started data folder and list were not touched', () => {
		const logged = parseJsonLines<FakeClaudeCall>(readFileSync(path.join(config, 'fake-claude-print.jsonl'), 'utf8'));
		const purges = logged.filter((call) => call.argv[0] === 'purge');
		assert.deepEqual(purges.map((call) => call.argv), run.attempts.map((attempt) => ['purge', '-y', path.join(attempt.sandbox, 'project')]));
		assert.deepEqual(purges.map((call) => call.cwd), run.attempts.map((attempt) => path.join(attempt.sandbox, 'project')));
		const judgeCalls = logged.filter((call) => call.argv.includes('--json-schema'));
		assert.equal(judgeCalls.length, 2);
		for (const call of judgeCalls) assert.equal(flagAfter(call.argv, '--tools'), '');
		assert.deepEqual(listTree(startedData), dataBefore);
		assert.ok(!existsSync(startedRegistry));
	});
});

describe('the other commands', () => {
	test('run without --yes starts nothing', () => {
		const before = runIds();
		const refused = harnessEval('run', '--runs', '1');
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /rerun with --yes/);
		assert.deepEqual(runIds(), before);
	}, RUN_TIMEOUT_MS);

	test('without-skill: the same harness with no agent-planner skill in the sandbox; report and compare', () => {
		const result = harnessEval('run', '--variant', 'without-skill', '--runs', '1', '--model', 'haiku', '--keep', '--yes');
		assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
		const [firstId = '', secondId = ''] = runIds();
		assert.match(secondId, /-without-skill-/);
		const second = readRunFile(secondId);
		const sandbox = defined(second.attempts[0], 'the attempt').sandbox;
		keptSandboxes.add(sandbox);
		assert.ok(!existsSync(path.join(sandbox, 'project', '.claude', 'skills', 'agent-planner')));
		assert.ok(lstatSync(path.join(sandbox, 'project', '.claude', 'skills', 'verify-cards')).isSymbolicLink());
		assert.match(second.harness.fingerprint, /-without-skill$/);
		assert.equal(second.harness.fingerprint.split('-')[0], readRunFile(firstId).harness.fingerprint.split('-')[0], 'one export for both variants');

		const report = harnessEval('report', firstId);
		assert.equal(report.status, 0, report.stderr);
		assert.match(report.stdout, /^attempts 2 \(0 unfinished\), score 100%, grader errors 0$/m);
		assert.ok(!report.stdout.includes('$') && !/cost/i.test(report.stdout), 'a plain report prints no money');
		const costed = harnessEval('report', firstId, '--cost');
		assert.equal(costed.status, 0, costed.stderr);
		assert.match(costed.stdout, /^attempts 2 \(0 unfinished\), score 100%, grader errors 0, cost \$\d+\.\d\d$/m);
		assert.match(costed.stdout, /^ {2}demo\/1: score 100%, \$\d+\.\d\d$/m);
		assert.match(report.stdout, /^ {2}cli:pending 12\/12 \(100%\) in 2 attempt\(s\)$/m);
		const latest = harnessEval('report');
		assert.match(latest.stdout, new RegExp(`^run ${secondId}:`, 'm'), 'no run named: the latest');

		const compared = harnessEval('compare', firstId, secondId);
		assert.equal(compared.status, 0, compared.stderr);
		const lines = compared.stdout.trimEnd().split('\n');
		assert.equal(lines[0], `${firstId} -> ${secondId}`);
		assert.equal(lines.at(-1), 'eval: no rule moved (n=1)');
		assert.ok(lines.includes('cli:pending 12/12 -> 6/6 (noise: too few graded attempts)'), compared.stdout);

		const pooled = harnessEval('compare', secondId, `${firstId},${firstId}`);
		assert.equal(pooled.status, 0, pooled.stderr);
		assert.equal(pooled.stdout.trimEnd().split('\n').at(-1), 'eval: no rule moved (n=4)', 'one run twice: its two attempts pooled as four');
		const mixed = harnessEval('compare', firstId, `${firstId},${secondId}`);
		assert.notEqual(mixed.status, 0);
		assert.match(mixed.stderr, /only runs of one harness are pooled/);

		// A copy of the first run whose code outside the harness changed: another full fingerprint, the same harness files.
		const twin = `${firstId}-twin`;
		cpSync(path.join(runsDir, firstId), path.join(runsDir, twin), { recursive: true });
		const twinRun = readRunFile(twin);
		writeFileSync(path.join(runsDir, twin, 'run.json'), JSON.stringify({ ...twinRun, id: twin, harness: { ...twinRun.harness, fingerprint: `0000000000000000-${twinRun.harness.fingerprint.split('-').slice(1).join('-')}` } }));
		assert.notEqual(harnessEval('compare', secondId, `${firstId},${twin}`).status, 0, 'still refused without the flag');
		const byFiles = harnessEval('compare', secondId, `${firstId},${twin}`, '--same-harness-files');
		assert.equal(byFiles.status, 0, byFiles.stderr);
		assert.match(byFiles.stdout, /pooled by the same harness files; their full fingerprints differ/);
		assert.equal(byFiles.stdout.trimEnd().split('\n').at(-1), 'eval: no rule moved (n=4)');
		rmSync(path.join(runsDir, twin), { recursive: true, force: true });
	}, RUN_TIMEOUT_MS);

	test('regrade grades the saved attempts again', () => {
		const [firstId = ''] = runIds();
		const result = harnessEval('regrade', firstId);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^demo\/1: 6\/6 pass$/m);
	}, RUN_TIMEOUT_MS);

	test('regrade --checks-only reruns the checks and keeps the stored judgement, with no judge call', () => {
		const [firstId = ''] = runIds();
		const judgeCalls = () => parseJsonLines<FakeClaudeCall>(readFileSync(path.join(config, 'fake-claude-print.jsonl'), 'utf8')).filter((call) => call.argv.includes('--json-schema')).length;
		const before = judgeCalls();
		const result = harnessEval('regrade', firstId, '--checks-only');
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^demo\/1: 6\/6 pass$/m);
		assert.equal(judgeCalls(), before);
	}, RUN_TIMEOUT_MS);

	test('list lints every case and exits 1 on a broken one', () => {
		const ok = harnessEval('list');
		assert.equal(ok.status, 0, ok.stderr);
		assert.match(ok.stdout, /^ok {4}demo: 6 grader\(s\) \(5 check, 1 llm\), 2 turn\(s\)$/m);
		write(path.join(evals, 'broken', 'case.yaml'), 'schema_version: "1.1"\nname: broken\n');
		const broken = harnessEval('list');
		assert.equal(broken.status, 1);
		assert.match(broken.stdout, /^error broken: .*schema_version must be "1\.2"/m);
		rmSync(path.join(evals, 'broken'), { recursive: true, force: true });
	}, RUN_TIMEOUT_MS);

	test('the case template of the harness-eval skill is a case list accepts', () => {
		const templates = path.join(scratch, 'template-evals');
		cpSync(path.join(repoRoot, 'skills', 'harness-eval', 'templates', 'case'), path.join(templates, 'from-review'), { recursive: true });
		const listed = spawnSync(process.execPath, [cli, 'list', '--evals', templates], { encoding: 'utf8', env: runnerEnv });
		assert.equal(listed.status, 0, `${listed.stdout}\n${listed.stderr}`);
		assert.match(listed.stdout, /^ok {4}from-review: 2 grader\(s\) \(1 check, 1 llm\), 1 turn\(s\)$/m);
	}, RUN_TIMEOUT_MS);

	test('clean removes the sandbox of an attempt that never finished, and leaves finished runs alone', () => {
		const [firstId = '', secondId = ''] = runIds();
		const second = readRunFile(secondId);
		const attempt = defined(second.attempts[0], 'the attempt');
		attempt.status = 'running';
		writeFileSync(path.join(runsDir, secondId, 'run.json'), JSON.stringify(second));
		const result = harnessEval('clean');
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^removed 1 leftover sandbox\(es\)$/m);
		assert.ok(!existsSync(attempt.sandbox));
		assert.equal(readRunFile(secondId).attempts[0]?.status, 'error');
		for (const kept of readRunFile(firstId).attempts) assert.ok(existsSync(kept.sandbox), 'a finished run keeps its --keep sandboxes');
	}, RUN_TIMEOUT_MS);
});

// Before --jobs: it adds a run too, and the tests above count the runs.
describe('harness-eval.ts run --plan', () => {
	const PLAN_SESSION = '00000000-0000-4000-8000-0000000000b1';
	const planCap = () => readPlanMeta(extraPlanDir(startedData, 'evalcap')).cap;
	const planRun = (...extra: string[]) => harnessEval('run', '--plan', 'evalcap', '--case', 'demo', '--runs', '1', '--model', 'haiku', '--yes', ...extra);

	test('counts one eval round against the plan\'s cap and runs without a new OK, then refuses at the cap', () => {
		createPlan(startedData, { id: 'evalcap', title: 'Eval cap' });
		updatePlanMeta(extraPlanDir(startedData, 'evalcap'), { cap: { ...planCap(), evalRounds: 2 } });
		const before = runIds().length;

		const first = planRun('--session', PLAN_SESSION, '--trace', 'new');
		assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
		assert.match(first.stdout, /plan evalcap: eval round 1 of 2 \(1 left\); it runs without a new OK from the user/);
		assert.equal(planCap().evalRoundsUsed, 1);
		assert.equal(runIds().length, before + 1);

		const second = planRun('--session', PLAN_SESSION, '--trace', 'new');
		assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
		assert.match(second.stdout, /eval round 2 of 2 \(0 left\)/);

		const refused = planRun('--session', PLAN_SESSION, '--trace', 'new');
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /plan evalcap has used its 2 eval round\(s\)[\s\S]*add question[\s\S]*cap evalcap --eval-rounds <more> --item/);
		assert.equal(planCap().evalRoundsUsed, 2, 'a refused run counts nothing');
		assert.equal(runIds().length, before + 2, 'and starts nothing');
		assert.match(readFileSync(path.join(extraPlanDir(startedData, 'evalcap'), 'trace.jsonl'), 'utf8'), /"action":"eval.run"/);
	}, RUN_TIMEOUT_MS * 2);

	test('needs a trace id, an existing plan, and counts nothing without --yes', () => {
		updatePlanMeta(extraPlanDir(startedData, 'evalcap'), { cap: { ...planCap(), evalRounds: 9, evalRoundsUsed: 0 } });
		assert.equal(planRun('--session', PLAN_SESSION).status, 2, 'no trace id');
		const unknown = harnessEval('run', '--plan', 'nope', '--yes', '--session', PLAN_SESSION, '--trace', 'new');
		assert.equal(unknown.status, 2);
		assert.match(unknown.stderr, /unknown plan "nope"/);
		const noYes = harnessEval('run', '--plan', 'evalcap', '--case', 'demo', '--session', PLAN_SESSION, '--trace', 'new');
		assert.equal(noYes.status, 2);
		assert.match(noYes.stderr, /rerun with --yes/);
		assert.equal(planCap().evalRoundsUsed, 0);
	}, RUN_TIMEOUT_MS);
});

// Last: it adds a run, and the tests above count the runs.
describe('harness-eval.ts run --jobs', () => {
	test('--jobs 2 runs the attempts at once, each in its own sandbox, and finishes them all', () => {
		const result = harnessEval('run', '--runs', '3', '--jobs', '2', '--model', 'haiku', '--yes');
		assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
		assert.match(result.stdout, /\[3\/3\] /);
		const run = readRunFile(defined(runIds().at(-1), 'the jobs run'));
		assert.deepEqual(run.attempts.map((attempt) => attempt.status), ['done', 'done', 'done']);
		assert.equal(new Set(run.attempts.map((attempt) => attempt.sandbox)).size, 3, 'a sandbox each');
		for (const attempt of run.attempts) assert.ok(!existsSync(attempt.sandbox), 'removed after the attempt');
	});
});
