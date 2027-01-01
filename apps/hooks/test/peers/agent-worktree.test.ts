// What the WorktreeCreate and WorktreeRemove hooks decide (apps/hooks/src/agent-worktree.ts): the name check, the path and branch Claude Code's own
// default would give, the refusal of any path outside <repo>/.claude/worktrees/, the build step's conditions and the stdin fields.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { HOOK_SPECS } from '@agent-planner/core/integrations/repo-settings.ts';
import { branchFor, buildPlan, isManagedWorktreePath, ownBranchOf, readWorktreeInput, validWorktreeName, worktreePathFor } from '../../src/agent-worktree.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-agent-worktree-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test('a name is a strict slug: agent ids pass, anything that could leave the folder or break a branch is refused', () => {
	for (const good of ['agent-a33874ed1b8c0323d', 'feature_1', 'v1.2', 'A']) assert.equal(validWorktreeName(good), good);
	for (const bad of ['', '.hidden', '-lead', 'a/b', '../x', 'a..b', 'a b', 'x.lock', 'x.', 'a\0b', 'a'.repeat(65), 'a;rm', '$(x)']) assert.equal(validWorktreeName(bad), null, JSON.stringify(bad));
	for (const notText of [undefined, null, 5, {}, ['a']]) assert.equal(validWorktreeName(notText), null);
});

test('the path and the branch are Claude Code\'s own default for the name', () => {
	assert.equal(worktreePathFor('/repo', 'agent-ab12'), '/repo/.claude/worktrees/agent-ab12');
	assert.equal(branchFor('agent-ab12'), 'worktree-agent-ab12');
});

test('only a folder strictly under <root>/.claude/worktrees/ may be removed', () => {
	const root = path.join(tmp, 'repo');
	const base = path.join(root, '.claude', 'worktrees');
	mkdirSync(path.join(base, 'agent-1'), { recursive: true });
	assert.equal(isManagedWorktreePath(root, path.join(base, 'agent-1')), true);
	assert.equal(isManagedWorktreePath(root, path.join(base, 'gone')), true, 'a path already gone is still inside');
	for (const outside of [base, root, tmp, path.join(base, '..', 'settings.json'), path.join(base, 'agent-1', '..', '..'), '/', 'relative/agent-1', '', `${base}\0/x`]) {
		assert.equal(isManagedWorktreePath(root, outside), false, JSON.stringify(outside));
	}
	assert.equal(isManagedWorktreePath(root, path.join(tmp, 'other', '.claude', 'worktrees', 'agent-1')), false, 'another repo\'s worktrees folder');
});

test('a link inside the worktrees folder that leads out of it is refused', () => {
	const root = path.join(tmp, 'linked-repo');
	const base = path.join(root, '.claude', 'worktrees');
	const elsewhere = path.join(tmp, 'elsewhere');
	mkdirSync(base, { recursive: true });
	mkdirSync(elsewhere);
	symlinkSync(elsewhere, path.join(base, 'escape'));
	assert.equal(isManagedWorktreePath(root, path.join(base, 'escape')), false);
});

test('only the branch the create hook made is deleted with its worktree', () => {
	assert.equal(ownBranchOf('/r/.claude/worktrees/agent-1', 'worktree-agent-1'), 'worktree-agent-1');
	for (const other of ['main', 'worktree-agent-2', 'HEAD', '']) assert.equal(ownBranchOf('/r/.claude/worktrees/agent-1', other), null);
});

test('the web build runs only where apps/web and node_modules exist', () => {
	const bare = path.join(tmp, 'bare');
	mkdirSync(bare);
	assert.match((buildPlan(bare) as { skipped: string }).skipped, /no apps\/web/);
	mkdirSync(path.join(bare, 'apps', 'web'), { recursive: true });
	writeFileSync(path.join(bare, 'apps', 'web', 'package.json'), '{}');
	assert.match((buildPlan(bare) as { skipped: string }).skipped, /no node_modules/);
	mkdirSync(path.join(bare, 'node_modules'));
	assert.deepEqual(buildPlan(bare), { command: ['bun', 'run', 'build'] });
});

test('the stdin fields: strings only, anything else reads as empty', () => {
	assert.deepEqual(readWorktreeInput('{"name":"agent-1","cwd":"/r","worktree_path":"/r/.claude/worktrees/agent-1"}'), { name: 'agent-1', cwd: '/r', worktreePath: '/r/.claude/worktrees/agent-1' });
	assert.deepEqual(readWorktreeInput('{"name":5}'), { name: '', cwd: '', worktreePath: '' });
	for (const bad of ['', 'not json', 'null', '[]']) assert.deepEqual(readWorktreeInput(bad), { name: '', cwd: '', worktreePath: '' });
});

test('init.ts writes the hook pair with a timeout that fits an install and a build', () => {
	const specs = HOOK_SPECS.filter(({ event }) => event.startsWith('Worktree'));
	assert.deepEqual(specs.map(({ event, script }) => [event, script]), [['WorktreeCreate', 'worktree-create.ts'], ['WorktreeRemove', 'worktree-remove.ts']]);
	assert.ok((specs[0]?.timeout ?? 0) >= 300);
});
