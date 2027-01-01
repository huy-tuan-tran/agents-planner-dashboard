// Atomic writes and file locks (packages/core/src/storage/fs-safe.ts). Several CLI writers at once run in e2e/board/concurrency.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { withFileLock, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-conc-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('fs-safe', () => {
	test('writeFileAtomic replaces the file, leaves no temp files, and writes through a symlink to the real file', () => {
		const dir = mkdtempSync(path.join(tmp, 'atomic-'));
		const real = path.join(dir, 'real.json');
		writeFileSync(real, 'old');
		spawnSync('ln', ['-s', 'real.json', path.join(dir, 'link.json')]);
		writeFileAtomic(path.join(dir, 'link.json'), 'new');
		assert.equal(readFileSync(real, 'utf8'), 'new');
		assert.equal(spawnSync('ls', ['-A', dir], { encoding: 'utf8' }).stdout.split('\n').filter((name) => name.endsWith('.tmp')).length, 0);
	});

	test('writeFileAtomic keeps the mode of the file it replaces (a 0600 settings file stays 0600)', () => {
		const dir = mkdtempSync(path.join(tmp, 'mode-'));
		const file = path.join(dir, 'settings.json');
		writeFileSync(file, 'old');
		chmodSync(file, 0o600);
		writeFileAtomic(file, 'new');
		assert.equal(readFileSync(file, 'utf8'), 'new');
		assert.equal(statSync(file).mode & 0o777, 0o600);
	});

	test('withFileLock serialises, releases after an error, and breaks a stale lock', () => {
		const lock = path.join(tmp, 'x.lock');
		assert.throws(() => withFileLock(lock, () => { throw new Error('boom'); }), /boom/);
		assert.ok(!existsSync(lock), 'released after the error');
		mkdirSync(lock);
		const old = new Date(Date.now() - 60 * 1000);
		spawnSync('touch', ['-t', old.toISOString().replace(/[-:T]/g, '').slice(0, 12), lock]);
		assert.equal(withFileLock(lock, () => 'got it', { staleMs: 5000 }), 'got it');
		mkdirSync(lock);
		assert.throws(() => withFileLock(lock, () => 1, { timeoutMs: 150, staleMs: 60000 }), /could not get the lock/);
		rmSync(lock, { recursive: true });
	});
});
