// Moving a doc to the archive and back (apps/cli/src/archive.ts): never deleted, never replaced, and nothing can leave the folder.
// `docs.ts remove|restore` runs in e2e/docs/archive.test.ts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { moveToArchive } from '../../src/archive.ts';
import { statusOf } from '@agent-planner/test-support/results.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-archive-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('moveToArchive', () => {
	const dir = path.join(tmp, 'lib');
	mkdirSync(dir, { recursive: true });
	test('moves there and back, never replaces, refuses anything but a plain regular file', () => {
		writeFileSync(path.join(dir, 'a.md'), 'A');
		assert.deepEqual(moveToArchive({ dir, name: 'a.md' }), { ok: true });
		assert.ok(!existsSync(path.join(dir, 'a.md')) && readFileSync(path.join(dir, 'archive', 'a.md'), 'utf8') === 'A');
		writeFileSync(path.join(dir, 'a.md'), 'newer A');
		const clash = moveToArchive({ dir, name: 'a.md' });
		assert.deepEqual([clash.ok, statusOf(clash)], [false, 409]);
		assert.equal(readFileSync(path.join(dir, 'archive', 'a.md'), 'utf8'), 'A', 'the archived copy is untouched');
		assert.equal(statusOf(moveToArchive({ dir, name: 'a.md', direction: 'restore' })), 409, 'and a live file is never replaced by a restore');
		rmSync(path.join(dir, 'a.md'));
		assert.deepEqual(moveToArchive({ dir, name: 'a.md', direction: 'restore' }), { ok: true });
		assert.equal(readFileSync(path.join(dir, 'a.md'), 'utf8'), 'A');
		assert.equal(statusOf(moveToArchive({ dir, name: 'nope.md' })), 404);
		for (const bad of ['../x.md', 'a/b.md', '/etc/passwd', '.hidden.md', 'archive', '', 'x\0.md']) assert.equal(statusOf(moveToArchive({ dir, name: bad })), 400, JSON.stringify(bad));
		writeFileSync(path.join(tmp, 'secret.md'), 'S');
		symlinkSync(path.join(tmp, 'secret.md'), path.join(dir, 'link.md'));
		assert.equal(statusOf(moveToArchive({ dir, name: 'link.md' })), 400, 'a symlink is not moved');
		mkdirSync(path.join(dir, 'folder.md'));
		assert.equal(statusOf(moveToArchive({ dir, name: 'folder.md' })), 400);
	});
});
