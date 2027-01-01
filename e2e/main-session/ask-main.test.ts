// POST /api/ask/main and brainstorm.ts where no Brainstorm session runs, so no Agent SDK is needed (the session itself, its replies and the delete gate: ask-main.chat-engine.ts):
// the route is off with the chat engine, serves only the project's registered main session, needs the project and a trace id, starts and sends nothing for anyone else, never
// records the user's words and never touches the registry; the CLI refuses a session that is not the project's main one, a missing project and a bad usage.
import { userMessagesSince } from '@agent-planner/core/storage/user-messages.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(dashboardDir, 'apps', 'cli', 'brainstorm.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'ask-main-routes-'));
const servers: ChildProcess[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const OTHER = 'fedcba98-1111-2222-3333-444444444444';
interface Served {
	origin: string;
	state: string;
	root: string;
	env: NodeJS.ProcessEnv;
}

/** A dashboard with the projects `apd` (its main session MAIN) and `other` (a different main session), and its server. */
async function serve(name: string, extra: Record<string, string>): Promise<Served> {
	const dir = path.join(tmp, name);
	const data = path.join(dir, 'data');
	const state = path.join(dir, 'rt');
	mkdirSync(path.join(state, 'chat-hosts'), { recursive: true });
	for (const id of ['apd', 'other']) {
		mkdirSync(path.join(data, 'projects', id), { recursive: true });
		writeFileSync(path.join(data, 'projects', id, 'project.json'), JSON.stringify({ id, title: id, status: 'active', created: '', session: 's', trace: 'tr_abcdefgh1' }));
	}
	writeTestRegistry(state, { plans: {}, projects: { apd: { sessionId: MAIN, terminal: null }, other: { sessionId: OTHER, terminal: null } }, workers: [] });
	const port = await freePort();
	const env = { ...process.env, DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: data, AGENT_PLANNER_DATA: data, DASHBOARD_HOOK_STATE_DIR: state, DASHBOARD_DB_PATH: path.join(state, 't.db'), DASHBOARD_PORT: String(port), ...extra };
	const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env, stdio: 'ignore' });
	servers.push(server);
	const origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
	return { origin, state, root: path.join(data, 'projects', 'apd'), env };
}

async function call(origin: string, body: Record<string, unknown>): Promise<[number, string | undefined]> {
	const res = await fetch(`${origin}/api/ask/main`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', session: MAIN, trace: 'tr_maintest01', ...body }) });
	return [res.status, (await jsonBody<ErrorReply>(res)).error];
}

describe('POST /api/ask/main', () => {
	test('is off with the chat engine, and with it on serves only the project\'s registered main session', async () => {
		const off = await serve('off', {});
		assert.deepEqual(await call(off.origin, { action: 'status' }), [404, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)']);
		const on = await serve('on', { DASHBOARD_HEADLESS: 'on' });
		const registry = readFileSync(path.join(on.state, 'sessions.json'), 'utf8');
		const only = "only project apd's registered main session may drive its Brainstorm session";
		for (const session of [OTHER, 'nope nope', '', 7, null, undefined]) assert.deepEqual(await call(on.origin, { action: 'status', session }), [403, only], `session ${String(session)}`);
		assert.deepEqual(await call(on.origin, { action: 'status', project: 'other' }), [403, "only project other's registered main session may drive its Brainstorm session"], 'the main session of apd is not the main session of another project');
		assert.deepEqual(await call(on.origin, { action: 'send', text: 'hi', session: OTHER }), [403, only]);
		assert.deepEqual(await call(on.origin, { action: 'status', plan: 'x' }), [400, 'name the project (project), not a plan']);
		assert.deepEqual(await call(on.origin, { action: 'status', trace: 'not-a-trace' }), [400, 'trace must be a trace id (tr_...)']);
		assert.deepEqual(await call(on.origin, { action: 'status', project: 'nope' }), [400, 'unknown project']);
		assert.deepEqual(await call(on.origin, { action: 'frobnicate' }), [400, 'action must be status, start, send, last, compact, clear or stop']);
		assert.equal(readFileSync(path.join(on.state, 'sessions.json'), 'utf8'), registry, 'no call wrote the registry');
		assert.deepEqual(readdirSync(path.join(on.state, 'chat-hosts')), [], 'no call started a session');
		assert.equal(readTraceEvents(on.root).filter((event) => event.actor === 'main-session').length, 0, 'a refused call leaves no main-session line');
		assert.deepEqual(userMessagesSince(on.state, 'apd', new Date(0).toISOString()), [], 'nothing here is the user\'s words');
	});

	test('with no session running: status says so (a trace line), send, compact, clear and stop are refused, last has nothing, and a send never records the user\'s words', async () => {
		const { origin, root, state } = await serve('idle', { DASHBOARD_HEADLESS: 'on' });
		const status = await fetch(`${origin}/api/ask/main`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', session: MAIN, trace: 'tr_maintest01', action: 'status' }) });
		assert.deepEqual(await jsonBody<Record<string, unknown>>(status), { running: false, state: 'stopped', busy: false, inFlight: 0, session: null, model: null, settings: { model: 'default', effort: 'default' } });
		assert.deepEqual(await call(origin, { action: 'send', text: 'hello' }), [409, 'the Brainstorm session is not running: start it first (brainstorm.ts start)']);
		assert.deepEqual(await call(origin, { action: 'send', text: '  ' }), [400, 'write a message of 1-4000 characters']);
		assert.deepEqual(await call(origin, { action: 'send', text: 'x'.repeat(4001) }), [400, 'write a message of 1-4000 characters']);
		for (const action of ['compact', 'stop', 'clear']) {
			await new Promise((resolve) => setTimeout(resolve, 700));
			assert.deepEqual(await call(origin, { action }), [409, 'no Brainstorm session runs for this project'], action);
		}
		const last = await fetch(`${origin}/api/ask/main`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', session: MAIN, trace: 'tr_maintest01', action: 'last' }) });
		assert.deepEqual(await jsonBody<Record<string, unknown>>(last), { state: 'none' });
		const lines = readTraceEvents(root).filter((event) => event.actor === 'main-session');
		assert.deepEqual(lines.map((line) => [line.action, line.session, line.trace]), [['ask.main-status', MAIN, 'tr_maintest01']].map(([action, session, trace]) => [action, session, trace]), 'the one status call is traced by the main session');
		assert.deepEqual(userMessagesSince(state, 'apd', new Date(0).toISOString()), [], 'nothing here is the user\'s words');
	});
});

describe('brainstorm.ts', () => {
	const run = (served: Served, args: string[], extra: Record<string, string> = {}) => {
		const out = spawnSync(process.execPath, [CLI, ...args], { env: { ...served.env, ...extra }, encoding: 'utf8', timeout: 30_000 });
		return { code: out.status, text: `${out.stdout}${out.stderr}` };
	};

	test('prints the server\'s reason when the engine is off, and never tells the session to change the setting itself', async () => {
		const off = await serve('cli-off', {});
		const started = run(off, ['start', '--project', 'apd', '--session', MAIN, '--trace', 'new']);
		assert.equal(started.code, 1);
		assert.match(started.text, /the chat engine is off: headless is off \(the user turns it on: daemon\.ts set headless on\)/);
		assert.doesNotMatch(started.text, /answered 404|older than/);
	});

	test('refuses a session that is not the project\'s main one, a project with none, and a bad usage, before it reaches the server', async () => {
		const served = await serve('cli', { DASHBOARD_HEADLESS: 'on' });
		const session = (id: string) => ['--session', id];
		const notMain = run(served, ['status', '--project', 'apd', ...session(OTHER)]);
		assert.equal(notMain.code, 1);
		assert.match(notMain.text, /only project apd's registered main session may run brainstorm\.ts \(that is abcdef12\.\.\., this session is fedcba98\.\.\.\)/);
		const noMain = run(served, ['status', '--project', 'nobody', ...session(MAIN)]);
		assert.equal(noMain.code, 1);
		assert.match(noMain.text, /project nobody has no main session registered/);
		assert.equal(run(served, ['send', 'hello', '--project', 'apd', ...session(MAIN)]).code, 2, 'a send needs a trace id');
		assert.equal(run(served, ['frob', '--project', 'apd', ...session(MAIN)]).code, 2);
		assert.equal(run(served, ['status', ...session(MAIN)]).code, 2, 'the project is named');
		assert.equal(run(served, ['send', 'a', 'b', '--project', 'apd', '--trace', 'new', ...session(MAIN)]).code, 2, 'one quoted message');
		assert.equal(run(served, ['status', '--project', 'apd'], { CLAUDE_CODE_SESSION_ID: '' }).code, 2, 'a session id is needed');
		const sent = run(served, ['send', 'hello', '--project', 'apd', '--trace', 'new', ...session(MAIN)]);
		assert.equal(sent.code, 1);
		assert.match(sent.text, /not running: start it first/);
	});
});
