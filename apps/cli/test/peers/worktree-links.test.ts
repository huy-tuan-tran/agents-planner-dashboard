// What worktree-setup.ts links into a child worktree (apps/cli/src/worktree-links.ts): only untracked items that exist in the main checkout and
// are missing in the child, never a tracked file; node_modules shared only when the lockfile matches and no workspace package links into the
// main checkout's code, a frozen install otherwise. The tracked set is given, so no git runs here (e2e/peers/worktree-setup.test.ts runs git).
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { applyWorktreeLinks, isSafeRelativePath, planWorktreeLinks, workspaceFolders } from '../../src/worktree-links.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-worktree-links-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const write = (file: string, text = 'x') => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};

/** A main checkout with env files, the settings file, a bun workspace and node_modules, and an empty child. */
function checkouts(label: string) {
	const root = mkdtempSync(path.join(tmp, `${label}-`));
	const source = path.join(root, 'main');
	const child = path.join(root, 'child');
	const data = path.join(source, '.agents', 'dashboard');
	for (const file of ['.env', '.env.local', '.env.example', '.claude/settings.local.json', 'certs/dev.pem', 'apps/web/package.json']) write(path.join(source, file));
	write(path.join(source, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
	write(path.join(source, 'bun.lock'), 'lock v1');
	write(path.join(source, 'node_modules', 'left-pad', 'index.js'));
	write(path.join(source, 'apps', 'web', 'node_modules', 'vite', 'index.js'));
	mkdirSync(data, { recursive: true });
	write(path.join(child, 'bun.lock'), 'lock v1');
	write(path.join(child, 'apps', 'web', 'package.json'));
	return { source, child, data };
}

const none = () => new Set<string>();

test('links the untracked env files, the settings file and the listed paths; skips tracked, present and unsafe ones', () => {
	const { source, child, data } = checkouts('links');
	write(path.join(data, 'worktree-links.txt'), '# extra links\ncerts/dev.pem\n../outside\n/etc/passwd\n.git/config\nmissing.txt\n');
	write(path.join(child, '.env.local'), 'the child\'s own');
	const plan = planWorktreeLinks({ source, child, dataDir: data, trackedInChild: (paths) => new Set(paths.filter((entry) => entry === '.env.example')) });
	assert.deepEqual(plan.links.sort(), ['.claude/settings.local.json', '.env', 'certs/dev.pem']);
	assert.deepEqual(plan.skipped.map((skip) => `${skip.path}: ${skip.reason}`).sort(), [
		'../outside: not a relative path inside the checkout (worktree-links.txt)',
		'.env.example: tracked by git in the worktree',
		'.env.local: already in the worktree',
		'.git/config: not a relative path inside the checkout (worktree-links.txt)',
		'/etc/passwd: not a relative path inside the checkout (worktree-links.txt)',
	]);
	assert.deepEqual(applyWorktreeLinks(source, child, plan.links), { linked: plan.links, refused: [] });
	assert.equal(readlinkSync(path.join(child, '.claude', 'settings.local.json')), path.join(source, '.claude', 'settings.local.json'));
	assert.deepEqual(applyWorktreeLinks(source, child, plan.links), { linked: [], refused: [] }, 'a second run links nothing');
});

test('node_modules: shared (root and each workspace) when the lockfile matches and nothing links into the checkout', () => {
	const { source, child } = checkouts('share');
	assert.deepEqual(workspaceFolders(source), ['apps/web']);
	const plan = planWorktreeLinks({ source, child, dataDir: null, trackedInChild: none });
	assert.deepEqual(plan.nodeModules, { kind: 'link', paths: ['node_modules', 'apps/web/node_modules'] });
	applyWorktreeLinks(source, child, plan.nodeModules.kind === 'link' ? plan.nodeModules.paths : []);
	assert.ok(lstatSync(path.join(child, 'apps', 'web', 'node_modules')).isSymbolicLink());
});

test('node_modules: a frozen install when a workspace package links into the checkout, or the lockfile differs; nothing without a lockfile', () => {
	const linked = checkouts('workspace-link');
	mkdirSync(path.join(linked.source, 'node_modules', '@scope'), { recursive: true });
	symlinkSync('../../apps/web', path.join(linked.source, 'node_modules', '@scope', 'web'));
	assert.deepEqual(planWorktreeLinks({ source: linked.source, child: linked.child, dataDir: null, trackedInChild: none }).nodeModules, { kind: 'install', command: ['bun', 'install', '--frozen-lockfile'], reason: 'node_modules/@scope/web links into the main checkout\'s own code' });

	const differs = checkouts('lock-differs');
	write(path.join(differs.child, 'bun.lock'), 'lock v2');
	assert.deepEqual(planWorktreeLinks({ source: differs.source, child: differs.child, dataDir: null, trackedInChild: none }).nodeModules, { kind: 'install', command: ['bun', 'install', '--frozen-lockfile'], reason: 'bun.lock differs from the main checkout\'s' });

	const npm = checkouts('npm');
	rmSync(path.join(npm.source, 'bun.lock'));
	write(path.join(npm.source, 'package-lock.json'), '{}');
	assert.equal(planWorktreeLinks({ source: npm.source, child: npm.child, dataDir: null, trackedInChild: none }).nodeModules.kind, 'install');

	// A pnpm workspace is never linked: a later `pnpm install` in the child would write through the link into the main checkout's node_modules.
	const pnpm = checkouts('pnpm');
	rmSync(path.join(pnpm.source, 'bun.lock'));
	rmSync(path.join(pnpm.child, 'bun.lock'));
	write(path.join(pnpm.source, 'pnpm-lock.yaml'), 'lock v1');
	write(path.join(pnpm.child, 'pnpm-lock.yaml'), 'lock v1');
	write(path.join(pnpm.source, 'node_modules', '.pnpm', 'left-pad@1.0.0', 'index.js'));
	const before = JSON.stringify(readdirSync(path.join(pnpm.source, 'node_modules'), { recursive: true }));
	const pnpmPlan = planWorktreeLinks({ source: pnpm.source, child: pnpm.child, dataDir: null, trackedInChild: none }).nodeModules;
	assert.equal(pnpmPlan.kind, 'install');
	assert.deepEqual(pnpmPlan.kind === 'install' ? pnpmPlan.command : [], ['pnpm', 'install', '--frozen-lockfile']);
	// worktree-setup.ts links only what the plan lists, so nothing of node_modules is linked and a later install in the child cannot reach the main checkout.
	assert.throws(() => lstatSync(path.join(pnpm.child, 'node_modules')));
	assert.equal(JSON.stringify(readdirSync(path.join(pnpm.source, 'node_modules'), { recursive: true })), before);

	const unlocked = checkouts('no-lock');
	rmSync(path.join(unlocked.source, 'bun.lock'));
	assert.equal(planWorktreeLinks({ source: unlocked.source, child: unlocked.child, dataDir: null, trackedInChild: none }).nodeModules.kind, 'none');

	const own = checkouts('own-modules');
	write(path.join(own.child, 'node_modules', 'x.js'));
	assert.deepEqual(planWorktreeLinks({ source: own.source, child: own.child, dataDir: null, trackedInChild: none }).nodeModules, { kind: 'none', reason: 'the worktree has its own node_modules' });
});

test('isSafeRelativePath keeps a listed path inside the checkout', () => {
	assert.deepEqual(['a/b.txt', '.env.dev', 'a/./b', 'a/../b', '../a', '/a', '.git', 'x/.git/y', ''].map(isSafeRelativePath), [true, true, false, false, false, false, false, false, false]);
});

test('a link whose folder in the child is a symlink leading outside it is refused, and nothing is created out there', () => {
	const { source, child } = checkouts('escape');
	const outside = mkdtempSync(path.join(tmp, 'outside-'));
	symlinkSync(outside, path.join(child, '.claude'));
	symlinkSync(outside, path.join(child, 'certs'));
	write(path.join(source, 'certs', 'deep', 'dev.pem'));
	const applied = applyWorktreeLinks(source, child, ['.claude/settings.local.json', 'certs/deep/dev.pem', '.env']);
	assert.deepEqual(applied, { linked: ['.env'], refused: ['.claude/settings.local.json', 'certs/deep/dev.pem'] });
	assert.deepEqual(readdirSync(outside), [], 'no link and no folder outside the checkout');
});
