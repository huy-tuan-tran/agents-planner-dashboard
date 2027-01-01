// dataDir() and projectRoot() inside a linked git worktree (packages/core/src/storage/locations.ts): the child pointer's data folder first, then
// the main checkout's, never the worktree's own tracked copy; a submodule is not a linked worktree. The repos are laid out by hand (.git folders
// and files as git writes them), so no git runs.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { childWorktreeOf, dataDir, gitCheckoutOf, projectRoot } from '@agent-planner/core/storage/locations.ts';
import { writeChildPointer } from '@agent-planner/core/storage/worktree-pointer.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-child-worktree-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));


/** A main checkout with a data folder and a linked worktree `name` beside it whose own tracked copy holds a data folder too. */
function repo(label: string, name = 'impl-t1-ab12') {
	const root = mkdtempSync(path.join(tmp, `${label}-`));
	const main = path.join(root, 'main');
	const child = path.join(root, name);
	const gitdir = path.join(main, '.git', 'worktrees', name);
	mkdirSync(gitdir, { recursive: true });
	writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
	mkdirSync(path.join(main, '.agents', 'dashboard', 'plans'), { recursive: true });
	mkdirSync(path.join(child, '.agents', 'dashboard', 'plans'), { recursive: true });
	mkdirSync(path.join(child, 'src'), { recursive: true });
	writeFileSync(path.join(child, '.git'), `gitdir: ${gitdir}\n`);
	return { root, main, child, name, env: { HOME: root, DASHBOARD_WORKTREE_POINTERS_DIR: path.join(root, 'pointers') } };
}

test('a linked worktree without a pointer uses the main checkout\'s data folder, not its own tracked copy; projectRoot stays the worktree', () => {
	const { main, child, env } = repo('no-pointer');
	const found = defined(gitCheckoutOf(path.join(child, 'src')), 'the checkout');
	assert.deepEqual([found.root, found.linked], [child, true]);
	assert.equal(path.basename(found.mainCheckout), 'main');
	assert.equal(dataDir(env, path.join(child, 'src')), path.join(found.mainCheckout, '.agents', 'dashboard'));
	assert.equal(projectRoot(env, path.join(child, 'src')), child);
	assert.equal(childWorktreeOf(env, child)?.pointer, null);
	assert.equal(dataDir(env, main), path.join(main, '.agents', 'dashboard'));
});

test('the child pointer wins: its data folder, found from the worktree folder\'s name; a configured folder still wins over it', () => {
	const { main, child, name, env } = repo('pointer');
	const elsewhere = path.join(tmp, 'pointer-data');
	writeChildPointer({ mainCheckout: main, dataDir: elsewhere, plan: 'impl', owner: { kind: 'project', id: 'proj' }, childName: name, createdAt: '2026-11-23T00:00:00.000Z' }, env);
	assert.equal(dataDir(env, child), elsewhere);
	assert.equal(dataDir({ ...env, CLAUDE_PROJECT_DIR: child }, tmp), elsewhere);
	assert.deepEqual(childWorktreeOf(env, child)?.pointer?.owner, { kind: 'project', id: 'proj' });
	assert.equal(projectRoot(env, child), child);
	assert.equal(dataDir({ ...env, AGENT_PLANNER_DATA: '/configured' }, child), '/configured');
});

test('a pointer of another worktree name is not this worktree\'s', () => {
	const { main, child, env } = repo('other-name');
	writeChildPointer({ mainCheckout: main, dataDir: path.join(tmp, 'other-data'), plan: 'impl', owner: { kind: 'plan', id: 'impl' }, childName: 'impl-t2-cd34', createdAt: '2026-11-23T00:00:00.000Z' }, env);
	assert.equal(path.basename(path.dirname(path.dirname(dataDir(env, child)))), 'main');
});

test('a submodule is not a linked worktree: the walk up from it decides', () => {
	const root = mkdtempSync(path.join(tmp, 'submodule-'));
	const superRepo = path.join(root, 'super');
	const sub = path.join(superRepo, 'vendor', 'lib');
	mkdirSync(path.join(superRepo, '.git', 'modules', 'lib'), { recursive: true });
	mkdirSync(path.join(superRepo, '.agents', 'dashboard', 'plans'), { recursive: true });
	mkdirSync(sub, { recursive: true });
	writeFileSync(path.join(sub, '.git'), 'gitdir: ../../.git/modules/lib\n');
	assert.equal(gitCheckoutOf(sub), null);
	assert.equal(childWorktreeOf({ HOME: root }, sub), null);
	assert.equal(dataDir({ HOME: root }, sub), path.join(superRepo, '.agents', 'dashboard'));
});
