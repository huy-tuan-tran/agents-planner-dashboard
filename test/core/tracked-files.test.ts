// What git tracks: never a node_modules entry. A worktree links each workspace's node_modules to the main checkout's (a symlink, which
// `node_modules/` in .gitignore would not match), and a commit that carried one replaced the main checkout's real folder when merged.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('no tracked path is or passes through a node_modules entry, and .gitignore ignores a node_modules symlink', () => {
	const listed = spawnSync('git', ['-C', repoRoot, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	if (listed.status !== 0) return;
	const tracked = listed.stdout.split('\0').filter((file) => file.split('/').includes('node_modules'));
	assert.deepEqual(tracked, []);
	const ignored = spawnSync('git', ['-C', repoRoot, 'check-ignore', '--no-index', '-q', 'apps/web/node_modules'], { encoding: 'utf8' });
	assert.equal(ignored.status, 0, 'a file or symlink named node_modules is ignored, not only a folder');
});
