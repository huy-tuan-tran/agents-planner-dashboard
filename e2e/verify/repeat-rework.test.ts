// What the look back and a repeated verify failure show, with plan.ts run as a process against a throwaway git repo: a gate that failed in two
// rounds is named as a repeat, and `plan.ts rework` shows the evidence each task was finished with before it was sent back.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli');
const repo = mkdtempSync(path.join(tmpdir(), 'repeat-rework-repo-'));
const outside = mkdtempSync(path.join(tmpdir(), 'repeat-rework-results-'));
const planDir = path.join(defined(process.env.AGENT_PLANNER_DATA, 'the data folder from the preload'), 'plans', 'tera');
afterAll(() => {
	rmSync(repo, { recursive: true, force: true });
	rmSync(outside, { recursive: true, force: true });
});

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(outside, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const plan = (...args: string[]) =>
	spawnSync(process.execPath, [path.join(cliDir, 'plan.ts'), ...args, '--trace', 'new'], {
		env: { ...gitEnv, DASHBOARD_REPO_ROOT: repo, DASHBOARD_HOOK_STATE_DIR: path.join(repo, '.hooks'), CLAUDE_CODE_SESSION_ID: '00000000-0000-4000-8000-0000000000e3' },
		encoding: 'utf8',
	});
const ok = (...args: string[]) => {
	const result = plan(...args);
	assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
	return result.stdout;
};
const failG1 = (name: string) => {
	const file = path.join(outside, `${name}.json`);
	writeFileSync(file, JSON.stringify({ results: [{ gate: 'g1', verdict: 'fail', evidence: ['$ bun test', '1 fail'] }, { gate: 'g2', verdict: 'pass', evidence: ['ok'] }] }));
	return file;
};

const REPEAT = 'g1 failed in rounds 1 and 2: the same cause again is a process problem: also add a task for what lets it through (verify-cards skill, "After every verdict")';

test('a gate that fails in a second round is named as a repeat in the output of verify --results; the first failure says nothing of it', () => {
	writeFileSync(path.join(planDir, 'plan.json'), '{"tasks":[]}\n');
	writeFileSync(path.join(repo, 'a.txt'), 'start\n');
	for (const args of [['init'], ['add', '.'], ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'start']]) {
		assert.equal(spawnSync('git', ['-C', repo, ...args], { env: gitEnv }).status, 0, args.join(' '));
	}
	ok('--plan', 'tera', 'task', 'add', '--id', '1-1', '--phase', 'P1', '--title', 'Tax', '--owner', 'main', '--gate', '`test -f b.txt`');
	ok('--plan', 'tera', 'task', 'add', '--id', 'v-1', '--phase', 'P1', '--title', 'Verify', '--owner', 'main', '--verify', '1-1', '--gate', '`test -f b.txt`');
	ok('--plan', 'tera', 'finish', '1-1', 'tax() implemented, rounding added');
	ok('--plan', 'tera', 'start', 'v-1', '--agent', 'checker');
	const first = ok('--plan', 'tera', 'verify', 'v-1', '--results', failG1('r1'));
	assert.doesNotMatch(first, /failed in rounds/);
	writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
	ok('--plan', 'tera', 'finish', '1-1', 'bun test: 1 pass');
	ok('--plan', 'tera', 'start', 'v-1', '--agent', 'checker-2');
	const second = ok('--plan', 'tera', 'verify', 'v-1', '--results', failG1('r2'));
	assert.ok(second.split('\n').includes(REPEAT), second);
});

test('finish records its evidence in the history row, and rework shows what a task was finished with before it was sent back', () => {
	const rows = parseJsonLines(readFileSync(path.join(planDir, 'history.jsonl'), 'utf8')) as Record<string, unknown>[];
	const finished = rows.filter((row) => row.id === '1-1' && row.to === 'done');
	assert.equal(finished[0]?.evidence, 'tax() implemented, rounding added');
	const rework = ok('--plan', 'tera', 'rework');
	assert.match(rework, /^ {2}1-1 done -> needs-rerun: failed verification \(card v-1, round 1 of 3\): .* \(it was finished with: "tax\(\) implemented, rounding added"\)$/m);
	assert.match(rework, /^ {2}1-1 done -> needs-rerun: failed verification \(card v-1, round 2 of 3\): .* \(it was finished with: "bun test: 1 pass"\)$/m);
});
