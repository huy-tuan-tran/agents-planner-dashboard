// The fingerprint over several repos: a change in any repo the plan's tasks name changes it, a repo no task names is not read, and a lone repo
// hashes as it always did.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, test } from 'bun:test';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { codeFingerprint } from '../../src/verify-fingerprint.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'fingerprint-repos-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const commitOne = (folder: string) => {
	writeFileSync(path.join(folder, 'seed.txt'), 'seed\n');
	for (const args of [['add', '.'], ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'seed']]) {
		assert.equal(spawnSync('git', ['-C', folder, ...args]).status, 0);
	}
};

test('a change in a second repo changes the fingerprint; an unnamed repo is not read', () => {
	const w = repoWorld(tmp, 'multi');
	for (const folder of [w.repos.workspace, w.repos.fe, w.repos.server]) commitOne(folder);
	const exclude = [w.data];
	const both = () => codeFingerprint({ repoRoot: w.repos.workspace, repoRoots: [w.repos.workspace, w.repos.fe], exclude, docsDir: null });
	const homeOnly = () => codeFingerprint({ repoRoot: w.repos.workspace, exclude, docsDir: null });

	const start = both();
	const homeStart = homeOnly();
	assert.match(start ?? '', /^[0-9a-f]{16}$/);
	assert.notEqual(start, homeStart, 'naming a second repo is part of what is hashed');

	writeFileSync(path.join(w.repos.fe, 'app.tsx'), 'export {};\n');
	assert.notEqual(both(), start, 'an untracked file in fe');
	assert.equal(homeOnly(), homeStart, 'the home alone does not see fe');

	const before = both();
	writeFileSync(path.join(w.repos.server, 'main.go'), 'package main\n');
	assert.equal(both(), before, 'a repo no task names is not read');
});

test('a repo that is not a git checkout gives no fingerprint', () => {
	const w = repoWorld(tmp, 'plain');
	commitOne(w.repos.workspace);
	const plain = path.join(w.root, 'plain');
	mkdirSync(plain);
	assert.equal(codeFingerprint({ repoRoot: w.repos.workspace, repoRoots: [w.repos.workspace, plain], exclude: [], docsDir: null }), null);
});
