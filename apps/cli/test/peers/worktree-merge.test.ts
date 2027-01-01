// merge.ts's step after a kept merge (teardownAfterMerge in the CLI's worktree-run module): the worktree that has the merged branch checked out is found in
// git by the branch, recorded when it never was, and removed through the allowlist; a worktree holding a change keeps its work. Git only, no CLI process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { readWorktreeRecords } from '@agent-planner/core/storage/worktree-records.ts';
import { teardownAfterMerge } from '../../src/worktree-run.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-worktree-merge-')));
const saved = { ...process.env };
afterAll(() => {
	process.env = saved;
	rmSync(tmp, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => {
	const run = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'none'), GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	return run.stdout.trim();
};

const main = path.join(tmp, 'main');
const base = path.join(main, '.agents', 'dashboard');
beforeAll(() => {
	mkdirSync(main, { recursive: true });
	writeFileSync(path.join(main, 'a.txt'), 'a\n');
	git(main, 'init', '-q', '-b', 'main');
	git(main, 'add', '-A');
	git(main, 'commit', '-q', '-m', 'init');
	mkdirSync(path.join(base, '.runtime'), { recursive: true });
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	// The module reads the repo it runs in: this one.
	process.env.CLAUDE_PROJECT_DIR = main;
	process.env.AGENT_PLANNER_DATA = base;
});

const ids = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const branchWorktree = (name: string, file?: string) => {
	const folder = path.join(tmp, name);
	git(main, 'worktree', 'add', '-q', '-b', name, folder);
	writeFileSync(path.join(folder, 'work.ts'), `export const ${name.replace(/-/g, '_')} = 1;\n`);
	git(folder, 'add', '-A');
	git(folder, 'commit', '-q', '-m', name);
	if (file) writeFileSync(path.join(folder, file), 'left behind\n');
	return folder;
};

test('a worktree nobody registered is found by its merged branch, recorded, and removed; its branch stays', async () => {
	const folder = branchWorktree('merged-one');
	git(main, 'merge', '-q', '--no-ff', 'merged-one', '-m', 'merge');
	await teardownAfterMerge({ base, ids, scope: 'alpha', task: 't1', branch: 'merged-one', repoDir: main });
	assert.equal(existsSync(folder), false);
	assert.match(git(main, 'branch', '--list', 'merged-one'), /merged-one/);
	assert.equal(readWorktreeRecords(base).records.length, 0);
});

test('a merged branch whose worktree holds an untracked file keeps its worktree and gets a destructive card', async () => {
	const folder = branchWorktree('merged-two', 'stray.ts');
	git(main, 'merge', '-q', '--no-ff', 'merged-two', '-m', 'merge two');
	await teardownAfterMerge({ base, ids: { ...ids, trace: 'tr_abcdefgh2' }, scope: 'alpha', task: 't1', branch: 'merged-two', repoDir: main });
	assert.ok(existsSync(path.join(folder, 'stray.ts')));
	assert.equal(readdirSync(path.join(base, 'plans', 'alpha', 'pending')).filter((name) => name.endsWith('.md')).length, 1);
});

test('a branch with no worktree, or the main branch, removes nothing', async () => {
	await teardownAfterMerge({ base, ids, scope: 'alpha', task: 't1', branch: 'no-such-branch', repoDir: main });
	await teardownAfterMerge({ base, ids, scope: 'alpha', task: 't1', branch: 'main', repoDir: main });
	assert.ok(existsSync(path.join(main, 'a.txt')));
});
