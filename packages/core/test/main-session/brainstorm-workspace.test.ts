// The one check for "inside a project's Brainstorm workspace" (packages/core/src/storage/brainstorm-workspace.ts): a real path inside it, no link on the way, no `..`.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { brainstormWorkspaceCheck, ensureBrainstormWorkspace, insideBrainstormWorkspace } from '../../src/storage/brainstorm-workspace.ts';
import { brainstormWorkspace } from '../../src/storage/locations.ts';

const base = mkdtempSync(path.join(tmpdir(), 'brainstorm-workspace-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

test('every project gets the same path, made on first use, and the id cannot climb', () => {
	assert.equal(brainstormWorkspace(base, 'any-project'), path.join(base, 'projects', 'any-project', 'brainstorm', 'temp'));
	assert.equal(existsSync(brainstormWorkspace(base, 'any-project')), false);
	assert.equal(ensureBrainstormWorkspace(base, 'any-project'), brainstormWorkspace(base, 'any-project'));
	assert.ok(existsSync(brainstormWorkspace(base, 'any-project')));
	assert.throws(() => brainstormWorkspace(base, '../escape'));
});

test('inside means a file in it by a path with no link on the way; a link out, a climb and the folder itself are not', () => {
	const workspace = ensureBrainstormWorkspace(base, 'checked');
	const outside = path.join(base, 'outside');
	mkdirSync(outside);
	writeFileSync(path.join(outside, 'secret.txt'), 'x');
	writeFileSync(path.join(workspace, 'a.md'), 'x');
	symlinkSync(outside, path.join(workspace, 'dir-link'));
	symlinkSync(path.join(outside, 'secret.txt'), path.join(workspace, 'file-link'));
	assert.equal(insideBrainstormWorkspace(path.join(workspace, 'a.md'), workspace), true);
	assert.equal(insideBrainstormWorkspace(path.join(workspace, 'new', 'deeper.md'), workspace), true, 'a file not there yet');
	assert.equal(brainstormWorkspaceCheck(path.join(workspace, 'dir-link', 'secret.txt'), workspace).state, 'symlink');
	assert.equal(brainstormWorkspaceCheck(path.join(workspace, 'file-link'), workspace).state, 'symlink');
	assert.equal(brainstormWorkspaceCheck(path.join(workspace, '..', 'outside', 'secret.txt'), workspace).state, 'outside');
	assert.equal(brainstormWorkspaceCheck(workspace, workspace).state, 'outside');
	assert.equal(brainstormWorkspaceCheck(`${workspace}-sibling/x`, workspace).state, 'outside');
});
