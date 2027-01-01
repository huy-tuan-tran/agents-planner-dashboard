// POST /api/chat/key limits a press before it looks the session up: a refused key (150 ms gap) starts no transport process, so a page cannot
// make the server run tmux, Orca or herdr by pressing fast. Specs: specs/core/routes-and-security.md, "Type into a terminal session".
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, test } from 'bun:test';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { FakeCall } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { sleep } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-key-limits-'));
const SESSION = 'abcdef12-1111-2222-3333-444444444444';
const fakeLog = path.join(tmp, 'tmux.log');
const hooks = path.join(tmp, 'hooks');
let child: ChildProcess | undefined;
let origin = '';

beforeAll(async () => {
	for (const dir of [path.join(tmp, 'root', 'pending'), path.join(tmp, 'root', 'pickup'), path.join(tmp, 'root', 'done'), hooks, path.join(tmp, 'proj', 'p1'), path.join(tmp, 'base')]) mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(tmp, 'proj', 'p1', `${SESSION}.jsonl`), '{}\n');
	writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, tmux: { target: '%7', socket: '/tmp/tmux-501/default' } } }, workers: [] });
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: path.join(tmp, 'root'), DASHBOARD_DB_PATH: path.join(tmp, 'k.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: path.join(tmp, 'proj'), DASHBOARD_ORCA_BIN: path.join(tmp, 'no-orca'), DASHBOARD_HERDR_BIN: path.join(tmp, 'no-herdr'), DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_RATE_LIMIT_SCALE: '1', FAKE_LOG: fakeLog, FAKE_TMUX_DIR: tmp, FAKE_SCREEN: JSON.stringify(['prompt']) },
		stdio: 'ignore',
	});
	await waitForServer(origin);
});
afterAll(() => {
	child?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const calls = (): FakeCall[] => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')) : []);
const press = async (key: string): Promise<number> => (await fetch(`${origin}/api/chat/key`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'tera', key }) })).status;

test('a key refused by the 150 ms gap runs no tmux command', async () => {
	// One press alone shows how many tmux commands an accepted key runs.
	assert.equal(await press('escape'), 200);
	const perKey = calls().length;
	assert.ok(perKey > 0, 'the accepted key reached tmux');
	await sleep(170);
	// Two presses sent in the same tick, so the gap between them cannot grow under load: one is accepted, the other refused.
	const statuses = await Promise.all([press('escape'), press('escape')]);
	assert.deepEqual([...statuses].sort(), [200, 429]);
	assert.equal(calls().length, perKey * 2, 'the refused key started no process');
	await sleep(170);
	assert.equal(await press('escape'), 200);
});
