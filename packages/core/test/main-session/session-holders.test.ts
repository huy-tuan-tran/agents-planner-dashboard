// Which live processes hold a Claude session id (packages/core/src/storage/session-holders.ts): a ~/.claude/sessions/<pid>.json file naming
// the id counts only while its pid runs and that process's command line names the id. CLAUDE_CONFIG_DIR points at a scratch folder.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { sessionHeldBy, sessionHolders, terminalHoldsSession } from '../../src/storage/session-holders.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'session-holders-'));
const env = { CLAUDE_CONFIG_DIR: tmp };
const HELD = 'cbf4a979-1111-2222-3333-444444444444';
const OTHER = 'fedcba98-1111-2222-3333-444444444444';
mkdirSync(path.join(tmp, 'sessions'));
// Stand-ins for a running claude: a process whose command line names the session (as `claude --resume <id>` does), and one that does not.
// Each is a shell group of its own, stopped as a group.
const standIn = (...args: string[]) => spawn('/bin/sh', ['-c', 'sleep 60; :', 'stand-in', ...args], { stdio: 'ignore', detached: true });
const holder = standIn('--resume', HELD);
const unrelated = standIn();
const pidOf = (child: ChildProcess) => defined(child.pid, 'a stand-in process');
const file = (pid: number, fields: Record<string, unknown>) => writeFileSync(path.join(tmp, 'sessions', `${pid}.json`), JSON.stringify({ pid, ...fields }));
afterAll(() => {
	for (const child of [holder, unrelated]) process.kill(-pidOf(child), 'SIGTERM');
	rmSync(tmp, { recursive: true, force: true });
});

test('a live process whose command names the session holds it; a reused pid and a dead one do not', async () => {
	file(pidOf(holder), { sessionId: HELD, entrypoint: 'cli', cwd: '/repo' });
	file(pidOf(unrelated), { sessionId: OTHER, entrypoint: 'cli' });
	file(999_999, { sessionId: HELD, entrypoint: 'cli' });
	await waitFor(() => sessionHeldBy(HELD, env).length > 0, 'the stand-in claude has started');
	assert.deepEqual(sessionHeldBy(HELD, env), [{ pid: pidOf(holder), entrypoint: 'cli', cwd: '/repo', name: null }]);
	assert.equal(terminalHoldsSession(HELD, env), true);
	assert.deepEqual(sessionHolders(OTHER, env).map((entry) => entry.pid), [pidOf(unrelated)], 'the file alone says so');
	assert.deepEqual(sessionHeldBy(OTHER, env), [], 'its command line does not name the session: a reused pid');
	assert.deepEqual(sessionHeldBy('', env), []);
});

test('a chat host\'s child (entrypoint sdk-ts) is no terminal holder; no sessions folder means no holder', () => {
	file(pidOf(holder), { sessionId: HELD, entrypoint: 'sdk-ts' });
	assert.equal(sessionHeldBy(HELD, env).length, 1);
	assert.equal(terminalHoldsSession(HELD, env), false);
	assert.deepEqual(sessionHeldBy(HELD, { CLAUDE_CONFIG_DIR: path.join(tmp, 'missing') }), []);
});
