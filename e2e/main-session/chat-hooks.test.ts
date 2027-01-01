// The hooks inside a dashboard chat session (DASHBOARD_HEADLESS_SESSION=1, set by the chat host): SessionEnd never stops the server and
// SessionStart never starts one, and `remind.ts --register-main` refuses (the host registers the session). A chat host that died leaves its pid
// registered: --register-main clears it when the host's socket refuses, so a reused pid cannot block a new main session.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { registeringAs } from '@agent-planner/test-support/register-env.ts';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { daemonPaths, processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-hooks-'));
const sleepers: number[] = [];
afterAll(() => {
	for (const pid of sleepers) if (processAlive(pid)) process.kill(pid, 'SIGKILL');
	rmSync(tmp, { recursive: true, force: true });
});

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const NEW = 'fedcba98-1111-2222-3333-444444444444';

function world(name: string): { state: string; env: Record<string, string> } {
	const dir = path.join(tmp, name);
	const state = path.join(dir, 'rt');
	mkdirSync(path.join(dir, 'data', 'plans', 'alpha'), { recursive: true });
	writeFileSync(path.join(dir, 'data', 'plans', 'alpha', 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}\n');
	writeFileSync(path.join(dir, 'data', 'plans', 'alpha', 'plan-meta.json'), '{"title":"Alpha","status":"active"}\n');
	mkdirSync(path.join(state, 'chat-hosts'), { recursive: true });
	return { state, env: { DASHBOARD_PLANS_BASE: path.join(dir, 'data'), DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_PROJECTS_DIR: path.join(dir, 'projects'), AGENT_PLANNER_PROJECT: dir } };
}

const run = (script: string, args: string[], env: Record<string, string>, stdin = '{}') => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', script), ...args], { input: stdin, encoding: 'utf8', env: registeringAs(args, { ...process.env, CLAUDE_CODE_SESSION_ID: '', ...env }) });

/**
 * A process standing in for a server a hook started: daemon.json names it, so a SessionEnd that stops the server kills it. It is started
 * through a shell that exits at once, so it is not this test's child: once killed it is gone, not a zombie that still answers kill(0).
 */
function hookStartedServer(state: string): number {
	const pid = Number(spawnSync('sh', ['-c', 'sleep 60 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim());
	assert.ok(Number.isInteger(pid) && pid > 0, 'the stand-in started');
	sleepers.push(pid);
	writeFileSync(daemonPaths(state).info, JSON.stringify({ pid, port: 1, startedBy: 'hook', transport: 'auto', startedAt: new Date().toISOString() }));
	return pid;
}

describe('hooks inside a chat session', () => {
	test('SessionEnd of the main session leaves the server alone inside a chat session, and stops it outside one', async () => {
		const { state, env } = world('end');
		writeTestRegistry(state, { plans: { alpha: { sessionId: MAIN, engine: 'chat', terminal: null } }, workers: [] });
		const pid = hookStartedServer(state);
		assert.equal(run('session-end.ts', [], { ...env, DASHBOARD_HEADLESS_SESSION: '1' }, JSON.stringify({ session_id: MAIN })).status, 0);
		assert.ok(processAlive(pid), 'a chat session ending never stops the dashboard');
		assert.equal(run('session-end.ts', [], env, JSON.stringify({ session_id: MAIN })).status, 0);
		await waitFor(() => !processAlive(pid), 'the same session ending in a terminal stops the hook-started server');
	});

	test('SessionStart inside a chat session starts no server', async () => {
		const { state, env } = world('start');
		const port = await freePort();
		const started = run('session-start.ts', [], { ...env, DASHBOARD_PORT: String(port), DASHBOARD_HEADLESS_SESSION: '1' }, JSON.stringify({ session_id: MAIN }));
		assert.equal(started.status, 0);
		assert.doesNotMatch(started.stdout, /started the dashboard stack/);
		assert.ok(!existsSync(daemonPaths(state).info), 'nothing was started');
	});

	test('--register-main refuses inside a chat session', () => {
		const { state, env } = world('register');
		const refused = run('remind.ts', ['--register-main', '--plan', 'alpha', NEW], { ...env, DASHBOARD_HEADLESS_SESSION: '1' });
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /this is a dashboard chat session: its chat host registers it as the main session/);
		assert.deepEqual(readRegistry(state).plans, {});
	});
});

describe('a chat host that died', () => {
	test('--register-main clears its pid once the host socket refuses, so the plan is taken over without --force; a live host still refuses', async () => {
		const { state, env } = world('stale');
		// This test's own pid runs, so only the refused socket tells that the host is gone.
		writeTestRegistry(state, { plans: { alpha: { sessionId: MAIN, engine: 'chat', hostPid: process.pid, terminal: null } }, workers: [] });
		const taken = run('remind.ts', ['--register-main', '--plan', 'alpha', NEW], env);
		assert.equal(taken.status, 0, taken.stderr);
		assert.match(taken.stdout, /registered fedcba98-1111-2222-3333-444444444444 as the main session of plan "alpha" \(took over from a stale session\)/);
		const entry = defined(readRegistry(state).plans.alpha, 'the new entry');
		assert.deepEqual([entry.sessionId, entry.engine, entry.hostPid, entry.tookOverFrom], [NEW, undefined, undefined, MAIN]);

		const net = await import('node:net');
		const host = net.createServer();
		await new Promise<void>((resolve) => host.listen(path.join(state, 'chat-hosts', 'alpha.sock'), () => resolve()));
		writeTestRegistry(state, { plans: { alpha: { sessionId: MAIN, engine: 'chat', hostPid: process.pid, terminal: null } }, workers: [] });
		const refused = run('remind.ts', ['--register-main', '--plan', 'alpha', NEW], env);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /plan "alpha" has a live main session \(abcdef12\.\.\.\); use --force to take over anyway/);
		host.close();
	});
});
