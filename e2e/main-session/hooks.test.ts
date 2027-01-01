// Single-session behaviour of the hook; multi-plan behaviour lives in plans.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { parseJson } from '@agent-planner/test-support/json.ts';

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'hooks', 'remind.ts');
const stateDir = mkdtempSync(path.join(tmpdir(), 'dashboard-hook-'));
const projects = mkdtempSync(path.join(tmpdir(), 'dashboard-hook-proj-'));
afterAll(() => {
	rmSync(stateDir, { recursive: true, force: true });
	rmSync(projects, { recursive: true, force: true });
});

const run = (args: string[], { stdin = '{}', env = {} }: { stdin?: string; env?: Record<string, string> } = {}) =>
	spawnSync(process.execPath, [hook, ...args], { input: stdin, encoding: 'utf8', env: { ...process.env, DASHBOARD_HOOK_STATE_DIR: stateDir, CLAUDE_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: '', ...env } });

test('with no main session registered, an ordinary session gets the registration hint only', () => {
	const { stdout, status } = run([], { stdin: JSON.stringify({ session_id: 'sess-a', prompt: 'hi' }) });
	assert.equal(status, 0);
	assert.match(stdout, /Plans without a live main session/);
	assert.doesNotMatch(stdout, /open comments/);
});

test('--status reports every plan and the last session seen', () => {
	run([], { stdin: JSON.stringify({ session_id: 'sess-b', prompt: 'hi' }) });
	const status = parseJson<{ plans: Record<string, unknown>; lastSeen?: { sessionId?: string } }>(run(['--status']).stdout);
	assert.ok('tera' in status.plans);
	assert.equal(status.lastSeen?.sessionId, 'sess-b');
});

test('bad stdin never blocks the prompt', () => {
	assert.equal(run([], { stdin: 'not json' }).status, 0);
});
