// The child pointer (packages/core/src/storage/worktree-pointer.ts): one file per child worktree, keyed by the repo's git common dir, so the
// main session's checkout, a linked worktree it runs in, and the child itself all find the same file; and it reads back only when well formed.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { childWorktreeOf } from '@agent-planner/core/storage/locations.ts';
import { childPointerPath, gitCommonDir, listChildPointers, readChildPointer, removeChildPointer, writeChildPointer } from '@agent-planner/core/storage/worktree-pointer.ts';
import type { ChildPointer } from '@agent-planner/core/storage/worktree-pointer.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-worktree-pointer-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A repo laid out as git does, without git: the main checkout, a linked worktree (the main session's), a child worktree, a submodule. */
function repo() {
	const root = mkdtempSync(path.join(tmp, 'repo-'));
	const main = path.join(root, 'main');
	const commonDir = path.join(main, '.git');
	const linked = (name: string) => {
		const checkout = path.join(root, name);
		const gitdir = path.join(commonDir, 'worktrees', name);
		mkdirSync(checkout, { recursive: true });
		mkdirSync(gitdir, { recursive: true });
		writeFileSync(path.join(checkout, '.git'), `gitdir: ${gitdir}\n`);
		writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
		return checkout;
	};
	mkdirSync(commonDir, { recursive: true });
	const submodule = path.join(main, 'vendor', 'lib');
	mkdirSync(path.join(commonDir, 'modules', 'lib'), { recursive: true });
	mkdirSync(submodule, { recursive: true });
	writeFileSync(path.join(submodule, '.git'), 'gitdir: ../../.git/modules/lib\n');
	return { main, commonDir, mainSession: linked('apd-a-rich-chat'), child: linked('alpha-t1-3f2a'), submodule };
}

const env = (dir: string): NodeJS.ProcessEnv => ({ DASHBOARD_WORKTREE_POINTERS_DIR: dir });
const pointer = (mainCheckout: string, extra: Partial<ChildPointer> = {}): ChildPointer => ({ mainCheckout, dataDir: path.join(mainCheckout, '.agents', 'dashboard'), plan: 'alpha', owner: { kind: 'plan', id: 'alpha' }, childName: 'alpha-t1-3f2a', createdAt: '2026-11-23T12:00:00.000Z', ...extra });

describe('gitCommonDir', () => {
	test('a main checkout, a linked worktree and a submodule', () => {
		const layout = repo();
		assert.equal(gitCommonDir(layout.main), layout.commonDir);
		assert.equal(gitCommonDir(layout.mainSession), layout.commonDir);
		assert.equal(gitCommonDir(layout.child), layout.commonDir);
		assert.equal(gitCommonDir(layout.submodule), path.join(layout.commonDir, 'modules', 'lib'), 'a submodule is its own repo');
		assert.equal(gitCommonDir(tmp), null);
		const nested = path.join(layout.mainSession, 'packages', 'app', 'src');
		mkdirSync(nested, { recursive: true });
		assert.equal(gitCommonDir(nested), layout.commonDir, 'a folder inside a checkout finds its .git above');
	});
});

describe('the pointer', () => {
	test("written from the main session's linked worktree, it is found from the child, from the main checkout, and listed", () => {
		const layout = repo();
		const dir = mkdtempSync(path.join(tmp, 'pointers-'));
		const file = writeChildPointer(pointer(layout.mainSession), env(dir));
		assert.equal(path.dirname(file), dir);
		assert.match(path.basename(file), /^[0-9a-f]{12}-alpha-t1-3f2a\.json$/);
		for (const from of [layout.child, layout.main, layout.mainSession]) assert.equal(childPointerPath(from, 'alpha-t1-3f2a', env(dir)), file);
		assert.deepEqual(readChildPointer(layout.child, 'alpha-t1-3f2a', env(dir)), pointer(layout.mainSession));
		assert.deepEqual(listChildPointers(layout.main, env(dir)).map((listed) => listed.pointer.childName), ['alpha-t1-3f2a']);
		removeChildPointer(layout.child, 'alpha-t1-3f2a', env(dir));
		assert.equal(existsSync(file), false);
		assert.equal(readChildPointer(layout.child, 'alpha-t1-3f2a', env(dir)), null);
	});

	test('a monorepo package as the project: written from it, the child reads it from its own top folder (childWorktreeOf)', () => {
		const layout = repo();
		const dir = mkdtempSync(path.join(tmp, 'pointers-'));
		const project = path.join(layout.mainSession, 'packages', 'app');
		mkdirSync(project, { recursive: true });
		writeChildPointer(pointer(project), env(dir));
		const childFolder = path.join(layout.child, 'packages', 'app');
		mkdirSync(childFolder, { recursive: true });
		const found = childWorktreeOf({ ...env(dir), CLAUDE_PROJECT_DIR: childFolder }, childFolder);
		assert.deepEqual(found?.pointer, pointer(project));
	});

	test('only this user reads and writes it: a 0700 folder, a 0600 file, and a symlinked pointer is refused', () => {
		const layout = repo();
		const dir = path.join(mkdtempSync(path.join(tmp, 'pointers-')), 'worktrees');
		const file = writeChildPointer(pointer(layout.main), env(dir));
		assert.equal(statSync(dir).mode & 0o777, 0o700);
		assert.equal(statSync(file).mode & 0o777, 0o600);
		const elsewhere = path.join(tmp, `elsewhere-${path.basename(dir)}.json`);
		writeFileSync(elsewhere, JSON.stringify(pointer(layout.main, { dataDir: '/somewhere/else' })));
		rmSync(file);
		symlinkSync(elsewhere, file);
		assert.equal(readChildPointer(layout.main, 'alpha-t1-3f2a', env(dir)), null);
		assert.throws(() => writeChildPointer(pointer(layout.main), env(dir)), /is a symlink/);
		assert.match(readFileSync(elsewhere, 'utf8'), /somewhere/, 'the link target is untouched');
	});

	test('two repos with the same plan ids keep apart', () => {
		const [first, second] = [repo(), repo()];
		const dir = mkdtempSync(path.join(tmp, 'pointers-'));
		writeChildPointer(pointer(first.main), env(dir));
		assert.equal(readChildPointer(second.main, 'alpha-t1-3f2a', env(dir)), null);
		assert.deepEqual(listChildPointers(second.main, env(dir)), []);
	});

	test('a malformed pointer, a name that is not a worktree name, or another child name in the file reads as none', () => {
		const layout = repo();
		const dir = mkdtempSync(path.join(tmp, 'pointers-'));
		const file = writeChildPointer(pointer(layout.main), env(dir));
		for (const bad of ['{', JSON.stringify({ ...pointer(layout.main), dataDir: 'relative' }), JSON.stringify({ ...pointer(layout.main), childName: 'other' }), JSON.stringify({ ...pointer(layout.main), owner: { kind: 'user', id: 'x' } })]) {
			writeFileSync(file, bad);
			assert.equal(readChildPointer(layout.main, 'alpha-t1-3f2a', env(dir)), null, bad);
		}
		assert.throws(() => childPointerPath(layout.main, '../escape', env(dir)), /invalid child worktree name/);
		assert.throws(() => childPointerPath(layout.main, 'current', env(dir)), /invalid child worktree name/);
		assert.equal(readChildPointer(layout.main, '../escape', env(dir)), null);
	});

	test('without the override the folder is ~/.cache/agent-planner/worktrees', () => {
		assert.equal(path.dirname(childPointerPath(tmp, 'alpha-t1-3f2a', { HOME: '/home/someone' })), '/home/someone/.cache/agent-planner/worktrees');
	});
});

describe('the test preload', () => {
	// packages/test-support/setup.ts: a test run inside a peer's child worktree must not read that peer's real pointer, or a hook acts as the peer.
	test('points every test at an empty pointers folder of its own, so no checkout a test runs in finds the pointer of a real peer', () => {
		const folder = process.env.DASHBOARD_WORKTREE_POINTERS_DIR ?? '';
		assert.ok(folder.startsWith(process.env.AGENT_PLANNER_DATA ?? '\0'), 'the folder sits in the test data folder');
		assert.equal(childWorktreeOf(process.env, path.resolve(import.meta.dir, '..', '..', '..', '..'))?.pointer ?? null, null);
	});
});
