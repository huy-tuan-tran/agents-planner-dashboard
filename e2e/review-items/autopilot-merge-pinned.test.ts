// merge.ts's record runs from main's pre-merge code (apps/cli/src/addons/autopilot/pinned-tree.ts), never from the branch under merge:
// a branch whose pending.ts writes into the data folder must leave nothing there (the incident of 2026-12-09, specs/decisions.md).
// Real git in a scratch repo, the checks and the restart faked.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { linkNodeModules } from '../../apps/cli/src/addons/autopilot/pinned-tree.ts';
import { runAutopilotMerge } from '../../apps/cli/src/addons/autopilot/merge-run.ts';
import type { MergeRunInput, RunStep, StepResult } from '../../apps/cli/src/addons/autopilot/merge-run.ts';

const scratch = mkdtempSync(path.join(os.tmpdir(), 'merge-pinned-test-'));
const dataFolder = path.join(scratch, 'real-data');
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
beforeAll(() => mkdirSync(dataFolder, { recursive: true }));

const GIT_IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false'];

const sh = (cwd: string, ...args: string[]): string => {
	const result = spawnSync('git', [...GIT_IDENTITY, ...args], { cwd, encoding: 'utf8' });
	assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
	return result.stdout.trim();
};

// pending.ts as a script: it records which tree ran it, and prints the answer the gate gives a kept merge.
const pendingScript = (label: string, extra: string): string =>
	`import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const data = process.env.MERGE_TEST_DATA!;
writeFileSync(path.join(data, 'ran-${label}.txt'), import.meta.dir);
${extra}
console.log('autopilot kept the merge ' + execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim());
`;

function makeRepo(name: string): string {
	const repo = path.join(scratch, name);
	mkdirSync(path.join(repo, 'apps', 'cli'), { recursive: true });
	spawnSync('git', ['init', '-q', '-b', 'main', repo]);
	writeFileSync(path.join(repo, 'apps', 'cli', 'pending.ts'), pendingScript('main', ''));
	sh(repo, 'add', '-A');
	sh(repo, 'commit', '-q', '-m', 'main');
	sh(repo, 'checkout', '-q', '-b', 'peer-branch');
	// The branch's pending.ts is the one that would, once merged, write a marker into the data folder.
	writeFileSync(path.join(repo, 'apps', 'cli', 'pending.ts'), pendingScript('branch', "writeFileSync(path.join(data, 'MARKER-from-the-merged-branch.txt'), 'x');"));
	sh(repo, 'commit', '-q', '-am', 'branch');
	sh(repo, 'checkout', '-q', 'main');
	return repo;
}

/** The real process runner, but the checks and the restart are faked and the commit is unsigned (a scratch repo has no key). */
function runner(calls: string[], fail: (call: string) => StepResult | null = () => null): RunStep {
	return (command, args, cwd, env) => {
		const call = [command, ...args].join(' ');
		calls.push(call);
		const failure = fail(call);
		if (failure) return failure;
		if (command === 'bun' && (args[0] === 'run' || args[0] === 'test' || args[0]?.endsWith('daemon.ts'))) return { status: 0, stdout: '', stderr: '' };
		const realArgs = command === 'git' ? args.map((arg) => (arg === '-S' ? '--no-gpg-sign' : arg)) : args;
		const identity = command === 'git' ? GIT_IDENTITY : [];
		const result = spawnSync(command, [...identity, ...realArgs], { cwd, env: { ...process.env, ...env, MERGE_TEST_DATA: dataFolder }, encoding: 'utf8' });
		return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
	};
}

function inputFor(repo: string, run: RunStep): MergeRunInput {
	return {
		task: 'apd-x',
		branch: 'peer-branch',
		scope: { flag: '--project', id: 'apd' },
		title: 'Merge apd-x',
		summary: 'What apd-x changed.',
		evalLine: 'not needed',
		stopKinds: 'none',
		beyond: 'none',
		traceArgs: ['--trace', 'new'],
		recordCheck: { ok: true },
		autopilot: { on: true, owner: 'project apd' },
		repoDir: repo,
		cli: (name, root) => path.join(root ?? repo, 'apps', 'cli', name),
		bodyDir: scratch,
		run,
		log: () => {},
	};
}

describe('the record runs from main before the merge', () => {
	test('a branch whose pending.ts writes into the data folder never does: the record ran from the pinned tree', () => {
		const repo = makeRepo('kept');
		const outcome = runAutopilotMerge(inputFor(repo, runner([])));
		assert.equal(outcome.ok, true, JSON.stringify(outcome));
		// The merge happened: the repo now holds the branch's pending.ts, so running it from the repo would have written the marker.
		assert.match(readFileSync(path.join(repo, 'apps', 'cli', 'pending.ts'), 'utf8'), /MARKER-from-the-merged-branch/);
		assert.equal(existsSync(path.join(dataFolder, 'MARKER-from-the-merged-branch.txt')), false, 'the merged branch wrote into the data folder');
		assert.equal(existsSync(path.join(dataFolder, 'ran-branch.txt')), false);
		const ranFrom = readFileSync(path.join(dataFolder, 'ran-main.txt'), 'utf8');
		assert.match(ranFrom, /merge-pinned-/);
	});

	test('the pinned tree is removed afterwards, kept or not', () => {
		const repo = makeRepo('removed');
		runAutopilotMerge(inputFor(repo, runner([], (call) => (call === 'bun run typecheck' ? { status: 1, stdout: '', stderr: 'boom' } : null))));
		assert.equal(sh(repo, 'worktree', 'list').split('\n').length, 1);
	});

	test('a pinned tree that cannot be made stops before git merges, with a message', () => {
		const repo = makeRepo('failclosed');
		const calls: string[] = [];
		const outcome = runAutopilotMerge(inputFor(repo, runner(calls, (call) => (call.startsWith('git worktree add') ? { status: 128, stdout: '', stderr: 'no room' } : null))));
		assert.equal(outcome.ok, false);
		if (!outcome.ok) {
			assert.equal(outcome.step, 'repo');
			assert.match(outcome.message, /could not pin main's code/);
			assert.match(outcome.message, /no room/);
		}
		assert.equal(calls.some((call) => call.startsWith('git merge --no-ff')), false);
		assert.equal(sh(repo, 'status', '--porcelain'), '');
	});

	test('the checks run with a data folder of their own, and a record that is not kept reverts and never restarts', () => {
		const repo = makeRepo('order');
		const seen: { call: string; data?: string | undefined }[] = [];
		const base = runner([]);
		const run: RunStep = (command, args, cwd, env) => {
			seen.push({ call: [command, ...args].join(' '), data: env?.AGENT_PLANNER_DATA });
			if (args[0]?.endsWith('pending.ts')) return { status: 0, stdout: 'waits for the user: no\n', stderr: '' };
			return base(command, args, cwd, env);
		};
		const outcome = runAutopilotMerge(inputFor(repo, run));
		assert.equal(outcome.ok, false);
		assert.equal(seen.some((entry) => entry.call.includes('daemon.ts')), false);
		for (const entry of seen.filter((item) => item.call.startsWith('bun run'))) {
			assert.ok(entry.data && entry.data !== dataFolder, `${entry.call} ran without a data folder of its own`);
		}
	});
});

describe('a repo that is not the dashboard (a game repo with no apps/cli)', () => {
	function makeGameRepo(name: string): string {
		const repo = path.join(scratch, name);
		mkdirSync(repo, { recursive: true });
		spawnSync('git', ['init', '-q', '-b', 'main', repo]);
		writeFileSync(path.join(repo, 'game.txt'), 'one\n');
		sh(repo, 'add', '-A');
		sh(repo, 'commit', '-q', '-m', 'main');
		sh(repo, 'checkout', '-q', '-b', 'peer-branch');
		writeFileSync(path.join(repo, 'game.txt'), 'two\n');
		sh(repo, 'commit', '-q', '-am', 'branch');
		sh(repo, 'checkout', '-q', 'main');
		return repo;
	}

	// The installed dashboard: its pending.ts records where it ran from, and the game repo has none of its own.
	const installed = path.join(scratch, 'installed-dashboard');
	beforeAll(() => {
		mkdirSync(path.join(installed, 'apps', 'cli'), { recursive: true });
		writeFileSync(path.join(installed, 'apps', 'cli', 'pending.ts'), pendingScript('installed', ''));
	});

	test('the record runs the installed dashboard pending.ts (no pin, no Module not found) and the merge is kept, not reverted', () => {
		const repo = makeGameRepo('game-kept');
		const calls: string[] = [];
		const input = { ...inputFor(repo, runner(calls)), dashboardHome: installed, cli: (name: string, root?: string) => path.join(root ?? installed, 'apps', 'cli', name) };
		const outcome = runAutopilotMerge(input);
		assert.equal(outcome.ok, true, JSON.stringify(outcome));
		assert.equal(readFileSync(path.join(repo, 'game.txt'), 'utf8'), 'two\n', 'the branch is merged');
		assert.equal(calls.some((call) => call.startsWith('git revert')), false);
		assert.equal(calls.some((call) => call.startsWith('git worktree add')), false, 'no pinned tree for a repo that is not the dashboard');
		assert.equal(realpathSync(readFileSync(path.join(dataFolder, 'ran-installed.txt'), 'utf8')), realpathSync(path.join(installed, 'apps', 'cli')));
	});

	test('the dashboard repo itself, named as the dashboard home, is still pinned and its record runs from the pinned tree', () => {
		const repo = makeRepo('dashboard-pinned');
		const calls: string[] = [];
		const outcome = runAutopilotMerge({ ...inputFor(repo, runner(calls)), dashboardHome: repo });
		assert.equal(outcome.ok, true, JSON.stringify(outcome));
		assert.equal(calls.some((call) => call.startsWith('git worktree add --detach')), true);
		assert.match(readFileSync(path.join(dataFolder, 'ran-main.txt'), 'utf8'), /merge-pinned-/);
		assert.equal(existsSync(path.join(dataFolder, 'MARKER-from-the-merged-branch.txt')), false);
	});
});

describe('the pinned tree gets node_modules with no install', () => {
	test("packages link to the repo's own, the workspace packages to the pinned tree's", () => {
		const repo = path.join(scratch, 'nm-repo');
		const pinned = path.join(scratch, 'nm-pinned');
		mkdirSync(path.join(repo, 'node_modules', '@agent-planner'), { recursive: true });
		mkdirSync(path.join(repo, 'node_modules', 'ws'));
		mkdirSync(path.join(repo, 'packages', 'core'), { recursive: true });
		symlinkSync('../../packages/core', path.join(repo, 'node_modules', '@agent-planner', 'core'));
		mkdirSync(path.join(pinned, 'packages', 'core'), { recursive: true });
		linkNodeModules(repo, pinned);
		assert.equal(realpathSync(path.join(pinned, 'node_modules', 'ws')), realpathSync(path.join(repo, 'node_modules', 'ws')));
		assert.equal(realpathSync(path.join(pinned, 'node_modules', '@agent-planner', 'core')), realpathSync(path.join(pinned, 'packages', 'core')));
	});
});
