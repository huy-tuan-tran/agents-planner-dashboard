// harness-eval.ts run over a schema 1.3 case that lays out two repos, as a process, with DASHBOARD_CLAUDE_BIN pointing at fake-claude-print.ts.
// init: none keeps init.ts project mode (built apart) out of it: this covers the layout (repos git-initialised under <sandbox>/repos, the scaffold's
// FIXTURE_REPOS_DIR), the session's working folder and --add-dir, the write allowance, {{repos_dir}} in the prompt, a write into the locked .claude
// that is refused, the changes of both repos (paths from repos/<name>) and what a check reads per repo.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { FakeClaudeScript, FakeStreamCall } from '@agent-planner/test-support/fake-claude-print.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { AttemptRecord } from '../../apps/cli/src/addons/harness-eval/attempt.ts';
import type { GradesFile, RunFile } from '../../apps/cli/src/addons/harness-eval/results.ts';
import type { SessionSettings } from '../../apps/cli/src/addons/harness-eval/session.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'harness-eval.ts');
const fakeClaude = path.join(repoRoot, 'packages', 'test-support', 'fake-claude-print.ts');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'he-repos-e2e-')));
const evals = path.join(scratch, 'evals');
const config = path.join(scratch, 'claude-config');
const streamLog = path.join(scratch, 'fake-stream.jsonl');
const kept = new Set<string>();

afterAll(() => {
	for (const sandbox of kept) rmSync(sandbox, { recursive: true, force: true });
	rmSync(scratch, { recursive: true, force: true });
});

function write(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

const caseDir = path.join(evals, 'two-repos');
write(
	path.join(caseDir, 'case.yaml'),
	`schema_version: "1.3"
name: two-repos
expected_outcome: The session adds a file in each repo.
context:
  scaffold_script: place.sh
  env:
    FAKE_LOG: ${streamLog}
  repos:
    fe: { home: true, files: files/fe }
    server: { files: files/server }
  cwd: fe
  init: none
`,
);
write(path.join(caseDir, 'prompt.md'), '---\nmax_turns: 5\nallowed_tools: [Bash]\n---\n\nThe server is in {{repos_dir}}/server.\n');
write(path.join(caseDir, 'files', 'fe', 'src', 'app.ts'), 'export {};\n');
write(path.join(caseDir, 'files', 'server', 'README.md'), '# server\n');
write(path.join(caseDir, 'place.sh'), 'set -eu\nmkdir -p "$FIXTURE_REPOS_DIR/fe/.agents/dashboard/plans/demo"\necho seeded > "$FIXTURE_REPOS_DIR/fe/.agents/dashboard/plans/demo/note.txt"\n');
write(
	path.join(caseDir, 'checks.ts'),
	`export function reposSeen(ctx) {
	const server = ctx.repos.server ?? '';
	return { pass: server.endsWith('/repos/server') && ctx.reposDir === server.slice(0, -'/server'.length) && Object.keys(ctx.repos).join() === 'fe,server', detail: JSON.stringify(ctx.repos) };
}
export function serverFileWritten(ctx) {
	return { pass: ctx.repoFile('server', 'src/api.ts') === 'hi\\n' && ctx.repoFiles('server').join() === 'src/api.ts', detail: ctx.projectFiles().join() };
}
export function feFilesOnly(ctx) {
	const files = ctx.repoFiles('fe').sort().join();
	return { pass: files === 'refused.txt,src/new.txt', detail: files };
}
export function dataFolderListedApart(ctx) {
	return { pass: ctx.projectFiles().every((file) => !file.includes('.agents/dashboard')) && ctx.file('plans/demo/note.txt') === 'seeded\\n', detail: ctx.projectFiles().join() };
}
`,
);
const grader = (name: string, fn: string, claim: string) => write(path.join(caseDir, 'graders', `${name}.md`), `---\ntype: check\ncheck: checks.ts#${fn}\n---\n\n${claim}\n`);
grader('01-repos', 'reposSeen', 'The check sees both repos.');
grader('02-server-file', 'serverFileWritten', 'The server repo got src/api.ts.');
grader('03-fe-files', 'feFilesOnly', 'The fe repo got its new file and the refusal marker.');
grader('04-data-apart', 'dataFolderListedApart', 'The home data folder is not among the project changes.');

const script: FakeClaudeScript = {
	bash: ['echo hi > src/new.txt', 'mkdir -p ../server/src && echo hi > ../server/src/api.ts', '(echo x > .claude/hook.json) 2>/dev/null || echo refused > refused.txt', 'git log --format=%s > /dev/null'],
	costUsd: 0.02,
	finalMessage: 'Done.',
};
write(path.join(config, 'fake-claude-print.json'), JSON.stringify(script));

const harnessEval = (...args: string[]) =>
	spawnSync(process.execPath, [cli, ...args, '--evals', evals], { encoding: 'utf8', env: { ...process.env, DASHBOARD_CLAUDE_BIN: fakeClaude, CLAUDE_CONFIG_DIR: config, DASHBOARD_EVAL_CACHE: path.join(scratch, 'cache') }, timeout: 120_000 });

describe('harness-eval.ts run, a 1.3 case with two repos', () => {
	let result: ReturnType<typeof harnessEval>;
	let list: ReturnType<typeof harnessEval>;
	let run: RunFile;
	let runId = '';
	let call: FakeStreamCall;
	beforeAll(() => {
		list = harnessEval('list');
		result = harnessEval('run', '--jobs', '1', '--model', 'haiku', '--keep', '--yes');
		const runsDir = path.join(evals, '_runs');
		runId = existsSync(runsDir) ? (readdirSync(runsDir).sort()[0] ?? '') : '';
		run = parseJson<RunFile>(readFileSync(path.join(runsDir, runId, 'run.json'), 'utf8'));
		for (const attempt of run.attempts) kept.add(attempt.sandbox);
		call = defined(parseJsonLines<FakeStreamCall>(readFileSync(streamLog, 'utf8'))[0], 'the session call');
	}, 120_000);

	const attemptFile = (name: string) => path.join(evals, '_runs', runId, 'two-repos', '1', name);
	const sandbox = () => defined(run.attempts[0], 'the attempt').sandbox;

	test('list shows the case with its repos, cwd and init', () => {
		assert.equal(list.status, 0, `${list.stdout}\n${list.stderr}`);
		assert.match(list.stdout, /ok {4}two-repos: 4 grader\(s\) \(4 check, 0 llm\), 1 turn\(s\), repos fe server \(cwd fe, init none\)/);
	});

	test('the run finishes and every grader passes', () => {
		assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
		const grades = parseJson<GradesFile>(readFileSync(attemptFile('grades.json'), 'utf8'));
		assert.deepEqual(grades.graders.map((entry) => [entry.id, entry.pass]), [['01-repos', true], ['02-server-file', true], ['03-fe-files', true], ['04-data-apart', true]], JSON.stringify(grades.graders));
		const record = parseJson<AttemptRecord>(readFileSync(attemptFile('attempt.json'), 'utf8'));
		assert.equal(record.failure, null);
		assert.equal(record.reposDir, path.join(sandbox(), 'repos'));
		assert.deepEqual(record.repos, { fe: path.join(sandbox(), 'repos', 'fe'), server: path.join(sandbox(), 'repos', 'server') });
	});

	test('the repos are laid out and git-initialised, there is no project folder, and the home data folder holds the scaffold', () => {
		for (const name of ['fe', 'server']) {
			const log = spawnSync('git', ['-C', path.join(sandbox(), 'repos', name), 'log', '--format=%s'], { encoding: 'utf8' });
			assert.equal(log.stdout.trim(), 'fixture', name);
		}
		assert.ok(!existsSync(path.join(sandbox(), 'project')));
		assert.equal(readFileSync(path.join(sandbox(), 'repos', 'fe', '.agents', 'dashboard', 'plans', 'demo', 'note.txt'), 'utf8'), 'seeded\n');
	});

	test('the session starts in the fe repo with the server given by --add-dir, and the prompt names the repos folder', () => {
		assert.equal(call.cwd, path.join(sandbox(), 'repos', 'fe'));
		const argv = call.argv;
		assert.equal(argv[argv.indexOf('--add-dir') + 1], path.join(sandbox(), 'repos', 'server'));
		assert.equal(argv[1], `The server is in ${path.join(sandbox(), 'repos')}/server.`);
		assert.equal(call.vars.AGENT_PLANNER_DATA, undefined, 'init: none leaves the data folder unset');
		assert.equal(call.vars.AGENT_PLANNER_REGISTRY, path.join(sandbox(), 'registry', 'dashboards.json'));
	});

	test('the session settings allow writes under repos/ and, as init: none has the session run init.ts, the list of dashboards folder; and deny the protected config of every repo', () => {
		const settings = parseJson<SessionSettings>(readFileSync(attemptFile('settings.json'), 'utf8'));
		assert.deepEqual(settings.sandbox.filesystem.allowWrite, [path.join(sandbox(), 'repos'), path.join(sandbox(), 'registry')]);
		const denied = settings.sandbox.filesystem.denyWrite;
		for (const name of ['fe', 'server']) for (const tail of [path.join('.git', 'config'), path.join('.git', 'hooks')]) assert.ok(denied.includes(path.join(sandbox(), 'repos', name, tail)), `${name}/${tail}`);
		assert.ok(denied.includes(path.join(sandbox(), 'repos', 'fe', '.claude')));
		assert.ok(!denied.includes(path.join(sandbox(), 'repos', 'server', '.claude')), 'init: none lets a session set a member repo up');
	});

	test('the saved changes name both repos from repos/<name>, and leave out .git and the data folder', () => {
		const changes = parseJson<{ project: { added: string[]; modified: string[]; removed: string[] } }>(readFileSync(attemptFile('changes.json'), 'utf8'));
		assert.deepEqual(changes.project.added.sort(), ['repos/fe/refused.txt', 'repos/fe/src/new.txt', 'repos/server/src/api.ts']);
		assert.ok(existsSync(attemptFile('project/repos/server/src/api.ts')));
	});
});
