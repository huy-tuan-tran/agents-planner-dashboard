// The protected config of an eval sandbox (.claude/, .git/config, .git/hooks) is read-only on disk while the session runs: a write is refused
// however its path is spelled, and the runner makes it writable again to clean up.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { setProtectedConfigWritable } from '../../../src/addons/harness-eval/attempt.ts';

const project = mkdtempSync(path.join(tmpdir(), 'he-protected-'));
afterAll(() => {
	setProtectedConfigWritable(project, true);
	rmSync(project, { recursive: true, force: true });
});

test('a locked .claude refuses a new file and a changed file, even through a symlink, and unlocks for cleanup', () => {
	mkdirSync(path.join(project, '.claude', 'skills'), { recursive: true });
	mkdirSync(path.join(project, '.git', 'hooks'), { recursive: true });
	writeFileSync(path.join(project, '.claude', 'settings.local.json'), '{}');
	writeFileSync(path.join(project, '.git', 'config'), '[core]\n');
	symlinkSync(path.join(project, '.claude'), path.join(project, 'innocent'));
	setProtectedConfigWritable(project, false);
	assert.throws(() => writeFileSync(path.join(project, '.claude', 'settings.json'), '{"hooks":{}}'), /EACCES|EPERM/);
	assert.throws(() => writeFileSync(path.join(project, 'innocent', 'settings.local.json'), '{"hooks":{}}'), /EACCES|EPERM/);
	assert.throws(() => writeFileSync(path.join(project, '.git', 'config'), '[core]\nfsmonitor = x\n'), /EACCES|EPERM/);
	assert.throws(() => writeFileSync(path.join(project, '.git', 'hooks', 'pre-commit'), 'x'), /EACCES|EPERM/);
	writeFileSync(path.join(project, 'replacement'), '[core]\nfsmonitor = x\n');
	assert.throws(() => renameSync(path.join(project, 'replacement'), path.join(project, '.git', 'config')), /EACCES|EPERM/, 'a rename over .git/config (how an editor saves)');
	assert.throws(() => renameSync(path.join(project, 'replacement'), path.join(project, '.claude', 'settings.json')), /EACCES|EPERM/, 'a rename into .claude/');
	writeFileSync(path.join(project, 'src.ts'), 'ok', 'utf8');
	setProtectedConfigWritable(project, true);
	writeFileSync(path.join(project, '.claude', 'settings.json'), '{}');
	assert.ok(existsSync(path.join(project, '.claude', 'settings.json')));
});
