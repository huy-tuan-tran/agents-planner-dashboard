// The WorktreeCreate and WorktreeRemove hooks (apps/hooks/worktree-create.ts, worktree-remove.ts) run as processes on a throwaway git repo:
// create prints only the worktree's path on stdout, makes it on worktree-<name> from the main checkout's HEAD, links what worktree-setup.ts links,
// and is asked from inside another worktree too; remove deletes the worktree and its branch only when merged, and never touches a path outside
// <repo>/.claude/worktrees/. The repo has no node_modules, so no install and no network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-agent-worktree-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const { AGENT_PLANNER_DATA: _data, DASHBOARD_PLANS_BASE: _base, DASHBOARD_DATA_DIR: _dir, ORCA_ROOT_PATH: _orca, ...inherited } = process.env;
const env = { ...inherited, HOME: tmp, DASHBOARD_WORKTREE_POINTERS_DIR: path.join(tmp, 'pointers'), GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };

const git = (cwd: string, ...args: string[]) => {
	const run = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	return run.stdout.trim();
};
const hook = (script: string, input: Record<string, unknown>) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', script)], { cwd: tmp, env, encoding: 'utf8', input: JSON.stringify(input) });

const main = path.join(tmp, 'main');
mkdirSync(path.join(main, '.claude'), { recursive: true });
writeFileSync(path.join(main, 'package.json'), '{"name":"app"}\n');
git(main, 'init', '-q', '-b', 'main');
git(main, 'add', 'package.json');
git(main, 'commit', '-q', '-m', 'init');
writeFileSync(path.join(main, '.env'), 'SECRET=1\n');
writeFileSync(path.join(main, '.claude', 'settings.local.json'), '{}\n');
const created = (name: string) => path.join(main, '.claude', 'worktrees', name);

test('create prints only the path, branches from the main checkout\'s HEAD and links what the peer setup links', () => {
	const run = hook('worktree-create.ts', { session_id: 's', cwd: main, hook_event_name: 'WorktreeCreate', name: 'agent-ab12' });
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.stdout, `${created('agent-ab12')}\n`);
	assert.match(run.stderr, /created .*agent-ab12 on worktree-agent-ab12/);
	assert.equal(git(created('agent-ab12'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'worktree-agent-ab12');
	assert.equal(git(created('agent-ab12'), 'rev-parse', 'HEAD'), git(main, 'rev-parse', 'HEAD'));
	assert.ok(lstatSync(path.join(created('agent-ab12'), '.env')).isSymbolicLink());
	assert.ok(lstatSync(path.join(created('agent-ab12'), '.claude', 'settings.local.json')).isSymbolicLink());
	assert.match(run.stderr, /build skipped: no apps\/web/);
});

test('asked again, or from inside a worktree, create answers with the same path', () => {
	const again = hook('worktree-create.ts', { cwd: created('agent-ab12'), name: 'agent-ab12' });
	assert.equal(again.status, 0, again.stderr);
	assert.equal(again.stdout, `${created('agent-ab12')}\n`);
	const nested = hook('worktree-create.ts', { cwd: created('agent-ab12'), name: 'agent-cd34' });
	assert.equal(nested.status, 0, nested.stderr);
	assert.equal(nested.stdout, `${created('agent-cd34')}\n`);
	assert.ok(existsSync(created('agent-cd34')));
});

test('create refuses a bad name or a folder outside a repo with exit 1 and an empty stdout', () => {
	for (const name of ['../escape', 'a/b', '', 5]) {
		const run = hook('worktree-create.ts', { cwd: main, name });
		assert.equal(run.status, 1);
		assert.equal(run.stdout, '');
		assert.match(run.stderr, /refusing the worktree name/);
	}
	const outside = mkdtempSync(path.join(tmp, 'plain-'));
	const run = hook('worktree-create.ts', { cwd: outside, name: 'agent-zz' });
	assert.equal(run.status, 1);
	assert.equal(run.stdout, '');
	assert.equal(hook('worktree-create.ts', {}).status, 1);
	assert.equal(existsSync(path.join(main, '.claude', 'worktrees', '..', 'escape')), false);
});

test('remove deletes the worktree and its merged branch, keeps an unmerged branch and names it', () => {
	const merged = hook('worktree-remove.ts', { cwd: main, hook_event_name: 'WorktreeRemove', worktree_path: created('agent-ab12') });
	assert.equal(merged.status, 0, merged.stderr);
	assert.equal(merged.stdout, '');
	assert.equal(existsSync(created('agent-ab12')), false);
	assert.equal(git(main, 'branch', '--list', 'worktree-agent-ab12'), '');

	writeFileSync(path.join(created('agent-cd34'), 'work.txt'), 'work\n');
	git(created('agent-cd34'), 'add', 'work.txt');
	git(created('agent-cd34'), 'commit', '-q', '-m', 'work');
	const unmerged = hook('worktree-remove.ts', { cwd: main, worktree_path: created('agent-cd34') });
	assert.equal(unmerged.status, 0, unmerged.stderr);
	assert.match(unmerged.stderr, /kept branch worktree-agent-cd34: it is not merged/);
	assert.equal(existsSync(created('agent-cd34')), false);
	assert.match(git(main, 'branch', '--list', 'worktree-agent-cd34'), /worktree-agent-cd34/);

	const gone = hook('worktree-remove.ts', { cwd: main, worktree_path: created('agent-ab12') });
	assert.equal(gone.status, 0, gone.stderr);
});

test('remove never touches a path outside .claude/worktrees', () => {
	const precious = path.join(tmp, 'precious');
	mkdirSync(precious);
	writeFileSync(path.join(precious, 'keep.txt'), 'x');
	for (const target of [precious, main, path.join(main, '.claude', 'worktrees'), path.join(main, '.claude', 'worktrees', '..', '..'), '']) {
		const run = hook('worktree-remove.ts', { cwd: main, worktree_path: target });
		assert.equal(run.status, 1, target);
		assert.match(run.stderr, /refusing to remove/);
	}
	assert.ok(existsSync(path.join(precious, 'keep.txt')));
	assert.ok(existsSync(path.join(main, 'package.json')));
});
