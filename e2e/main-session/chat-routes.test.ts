// The chat engine's routes where no chat session runs, so no Agent SDK is needed: start, control and attach are off unless
// DASHBOARD_HEADLESS=on and check their body first; start is also off with DASHBOARD_SESSION_START=off, and refuses a sub plan, a live main
// session and a resume with nothing to resume; a parked chat session (its host gone) is never reached (send, keys) and has no terminal screen;
// GET /api/chat and the plan list say what the chat engine is doing; /clear and /resume's routes check their guards and need a running chat
// session, and /resume's list holds only the plan's repo folder's transcripts. The routes against a running host are in chat-routes.chat-engine.ts.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import type { ChatReply, PlanSummary } from '../../apps/server/src/types.ts';
import type { ChatConversationsReply } from '../../apps/server/src/addons/chat-engine/routes/chat-host.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-routes-'));
const servers: ChildProcess[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const PARKED = 'abcdef12-1111-2222-3333-444444444444';
const LIVE = 'fedcba98-1111-2222-3333-444444444444';

type Served = { origin: string; state: string; config: string };

async function serve(name: string, env: Record<string, string> = { DASHBOARD_HEADLESS: 'on' }): Promise<Served> {
	const dir = path.join(tmp, name);
	for (const [plan, meta] of [['alpha', { title: 'Alpha', status: 'active' }], ['beta', { title: 'Beta', status: 'active' }], ['sub', { title: 'Sub', status: 'active', kind: 'subplan', parent: 'alpha', parentTask: '1' }]] as const) {
		mkdirSync(path.join(dir, 'data', 'plans', plan), { recursive: true });
		writeFileSync(path.join(dir, 'data', 'plans', plan, 'state.json'), '{"meta":{},"tasks":[{"id":1,"title":"t","status":"pending"}],"findings":[],"log":[]}\n');
		writeFileSync(path.join(dir, 'data', 'plans', plan, 'plan-meta.json'), JSON.stringify(meta));
	}
	const state = path.join(dir, 'rt');
	const config = path.join(dir, 'claude');
	mkdirSync(path.join(state, 'chat-hosts'), { recursive: true });
	mkdirSync(path.join(config, 'projects', 'p'), { recursive: true });
	const port = await freePort();
	const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: path.join(dir, 'data'), DASHBOARD_HOOK_STATE_DIR: state, DASHBOARD_DB_PATH: path.join(dir, 't.db'), AGENT_PLANNER_PROJECT: dir, CLAUDE_CONFIG_DIR: config, CLAUDE_PROJECTS_DIR: path.join(config, 'projects'), DASHBOARD_CLAUDE_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-claude-cli.mjs'), DASHBOARD_ORCA_BIN: path.join(dir, 'no-orca'), DASHBOARD_TMUX_BIN: path.join(dir, 'no-tmux'), DASHBOARD_HERDR_BIN: path.join(dir, 'no-herdr'), ...env },
		stdio: 'ignore',
	});
	servers.push(server);
	const origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
	return { origin, state, config };
}

const headers = (origin: string) => ({ origin, 'x-dashboard': '1', 'content-type': 'application/json' });
async function call(origin: string, route: string, body: unknown): Promise<[number, string | undefined]> {
	const res = await fetch(`${origin}${route}`, { method: 'POST', headers: headers(origin), body: JSON.stringify(body) });
	return [res.status, (await jsonBody<ErrorReply>(res)).error];
}
async function attach(origin: string, bytes: typeof PNG, type = 'image/png'): Promise<[number, string | undefined]> {
	const res = await fetch(`${origin}/api/chat/attach?plan=alpha`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': type }, body: bytes });
	return [res.status, (await jsonBody<ErrorReply>(res)).error];
}
const chat = async (origin: string, plan = 'alpha') => jsonBody<ChatReply>(await fetch(`${origin}/api/chat?plan=${plan}`));

describe('the chat engine routes without a chat session', () => {
	test('start, control and attach are off unless DASHBOARD_HEADLESS=on; GET /api/chat says why the engine is off', async () => {
		const { origin } = await serve('off', {});
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'alpha', mode: 'new' }), [404, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)']);
		assert.deepEqual(await call(origin, '/api/chat/control', { plan: 'alpha', action: 'interrupt' }), [404, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)']);
		assert.deepEqual(await attach(origin, PNG), [404, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)']);
		const engine = (await chat(origin)).engine;
		assert.deepEqual([engine.engine, engine.available, engine.reason, engine.host, engine.ended, engine.resumeCommand], ['terminal', false, 'the chat engine is off: set DASHBOARD_HEADLESS=on to turn it on', null, null, null]);
	});

	test('DASHBOARD_SESSION_START=off refuses start with 403, and GET /api/chat offers no chat start', async () => {
		const { origin } = await serve('session-start-off', { DASHBOARD_HEADLESS: 'on', DASHBOARD_SESSION_START: 'off' });
		const disabled = 'starting chat sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)';
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'alpha', mode: 'new' }), [403, disabled]);
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'alpha', mode: 'resume' }), [403, disabled]);
		const engine = (await chat(origin)).engine;
		assert.deepEqual([engine.available, engine.reason], [false, disabled]);
	});

	test('start checks the plan, the mode, a sub plan, a live main session and a resume with nothing to resume', async () => {
		const { origin, state, config } = await serve('start');
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'nope', mode: 'new' }), [400, 'unknown plan']);
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'sub', mode: 'new' }), [409, '"sub" is a sub plan: it uses the chat session of "alpha"']);
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'alpha', mode: 'fresh' }), [400, 'mode must be new or resume']);
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'beta', mode: 'resume' }), [409, 'there is no session to resume: start a new chat session']);
		writeFileSync(path.join(config, 'projects', 'p', `${LIVE}.jsonl`), '{}\n');
		writeTestRegistry(state, { plans: { alpha: { sessionId: LIVE, terminal: null } }, workers: [] });
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'alpha', mode: 'new' }), [409, 'plan "alpha" has a live main session (fedcba98...): stop it first']);
		await afterGap(3000);
		assert.deepEqual(await call(origin, '/api/chat/start', { plan: 'alpha', mode: 'resume' }), [409, 'the terminal session is still active: stop it first (Continue in chat needs the terminal gone)']);
	});

	test('control and attach check their body and need a running chat session', async () => {
		const { origin } = await serve('control');
		assert.deepEqual(await call(origin, '/api/chat/control', { plan: 'alpha', action: 'reboot' }), [400, 'action must be interrupt, stop, permission-mode or model']);
		assert.deepEqual(await call(origin, '/api/chat/control', { plan: 'alpha', action: 'permission-mode', value: 'bypassPermissions' }), [400, 'value must be default, plan, acceptEdits or auto']);
		assert.deepEqual(await call(origin, '/api/chat/control', { plan: 'alpha', action: 'model', value: 'a model; rm -rf /' }), [400, 'value must be one of the models the session offers']);
		assert.deepEqual(await call(origin, '/api/chat/control', { plan: 'alpha', action: 'interrupt' }), [409, 'no chat session runs for this plan']);
		assert.deepEqual(await attach(origin, Buffer.from('not an image at all')), [400, 'the bytes are not of type image/png']);
		assert.deepEqual(await attach(origin, PNG, 'image/jpeg'), [400, 'the bytes are not of type image/jpeg']);
		assert.deepEqual(await attach(origin, PNG), [409, 'no main session is registered for this plan']);
	});

	test('an attached image is at most 3,932,160 bytes: 5 MiB of base64, the most Claude Code takes', async () => {
		const { origin } = await serve('attach-cap');
		const largest = Buffer.concat([PNG, Buffer.alloc(3_932_160 - PNG.length)]);
		assert.deepEqual(await attach(origin, largest), [409, 'no main session is registered for this plan'], 'the cap itself passes the size check');
		assert.deepEqual(await attach(origin, Buffer.concat([largest, Buffer.alloc(1)])), [413, 'image too large']);
	});

	test('two attaches of one plan closer than 250 ms: the second is refused; after the gap one goes again', async () => {
		const { origin } = await serve('attach-gap');
		// Sent in the same tick, so a busy machine cannot stretch the gap between them: one goes through to the session lookup, the other is refused.
		const together = await Promise.all([attach(origin, PNG), attach(origin, PNG)]);
		assert.deepEqual(together.map((reply) => reply[0]).sort(), [409, 429]);
		assert.deepEqual(together.map((reply) => reply[1]).sort(), ['attaching too fast: wait a moment', 'no main session is registered for this plan']);
		await afterGap(250);
		assert.deepEqual(await attach(origin, PNG), [409, 'no main session is registered for this plan']);
	});
});

describe('a parked chat session', () => {
	test('is never reached, has no screen, and GET /api/chat shows how it ended and how to continue it in a terminal; the plan list marks it', async () => {
		const { origin, state } = await serve('parked');
		writeTestRegistry(state, { plans: { alpha: { sessionId: PARKED, engine: 'chat', terminal: null } }, workers: [] });
		writeFileSync(path.join(state, 'chat-hosts', 'alpha.json'), JSON.stringify({ pid: null, plan: 'alpha', sessionId: PARKED, epoch: 'e1', mode: 'default', model: null, state: 'crashed', reason: 'claude exited with code 3: boom', updatedAt: new Date().toISOString() }));
		const notRunning = [409, 'the chat session is not running: start it again with Resume in chat'];
		assert.deepEqual(await call(origin, '/api/chat/send', { plan: 'alpha', text: 'hello' }), notRunning);
		assert.deepEqual(await call(origin, '/api/chat/send', { plan: 'sub', text: 'hello' }), notRunning, 'a sub plan reaches its root plan\'s session');
		assert.deepEqual(await call(origin, '/api/chat/key', { plan: 'alpha', key: 'interrupt' }), notRunning);
		const screen = await fetch(`${origin}/api/chat/screen?plan=alpha`);
		assert.deepEqual([screen.status, (await jsonBody<ErrorReply>(screen)).error], [404, 'a chat session has no terminal screen']);
		const engine = (await chat(origin, 'sub')).engine;
		assert.deepEqual([engine.engine, engine.host, engine.ended], ['chat', null, { state: 'crashed', reason: 'claude exited with code 3: boom' }]);
		assert.match(engine.resumeCommand ?? '', new RegExp(`^cd '.+' && claude --resume ${PARKED}$`));

		writeTestRegistry(state, { plans: { alpha: { sessionId: PARKED, engine: 'chat', hostPid: process.pid, terminal: null } }, workers: [] });
		writeFileSync(path.join(state, 'chat-hosts', 'alpha.json'), JSON.stringify({ pid: process.pid, plan: 'alpha', sessionId: PARKED, epoch: 'e2', mode: 'default', model: null, state: 'waiting', updatedAt: new Date().toISOString() }));
		const summary = await waitFor(async () => (await jsonBody<{ plans: PlanSummary[] }>(await fetch(`${origin}/api/plans`))).plans.find((plan) => plan.id === 'alpha' && plan.main.chatState === 'waiting'), 'the plan list marks the waiting chat session');
		assert.equal(summary.main.state, 'alive', 'a chat session is alive while its host runs');
	});
});

describe('/clear and /resume of a chat session, with none running', () => {
	test('clear and resume-conversation are off unless DASHBOARD_HEADLESS=on, 403 with DASHBOARD_SESSION_START=off, guarded, and need a running chat session', async () => {
		const off = await serve('session-cmd-off', {});
		assert.deepEqual(await call(off.origin, '/api/chat/clear', { plan: 'alpha' }), [404, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)']);
		assert.deepEqual(await call(off.origin, '/api/chat/resume-conversation', { plan: 'alpha', session: LIVE }), [404, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)']);
		assert.equal((await fetch(`${off.origin}/api/chat/conversations?plan=alpha`)).status, 404);
		const noStart = await serve('session-cmd-no-start', { DASHBOARD_HEADLESS: 'on', DASHBOARD_SESSION_START: 'off' });
		const disabled = 'starting chat sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)';
		assert.deepEqual(await call(noStart.origin, '/api/chat/clear', { plan: 'alpha' }), [403, disabled]);
		assert.deepEqual(await call(noStart.origin, '/api/chat/resume-conversation', { plan: 'alpha', session: LIVE }), [403, disabled]);
		const { origin } = await serve('session-cmd');
		const unguarded = await fetch(`${origin}/api/chat/clear`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'alpha' }) });
		assert.equal(unguarded.status, 403, 'a POST without the dashboard header is refused');
		assert.deepEqual(await call(origin, '/api/chat/clear', { plan: 'nope' }), [400, 'unknown plan']);
		assert.deepEqual(await call(origin, '/api/chat/clear', { plan: 'alpha' }), [409, 'no chat session runs for this plan: start one first']);
		assert.deepEqual(await call(origin, '/api/chat/resume-conversation', { plan: 'alpha', session: LIVE }), [409, 'no chat session runs for this plan: start one first']);
	});

	test('GET /api/chat/conversations lists the transcripts of the plan\'s repo folder only, newest first, first prompts as text; a cross-site read is refused', async () => {
		const { origin, config } = await serve('conversations');
		const repo = realpathSync(path.join(tmp, 'conversations'));
		const dir = path.join(config, 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
		mkdirSync(dir, { recursive: true });
		const older = path.join(dir, `${PARKED}.jsonl`);
		writeFileSync(older, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Fix the <b>build</b>' } })}\n`);
		utimesSync(older, 1000, 1000);
		writeFileSync(path.join(dir, `${LIVE}.jsonl`), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Newest' } })}\n`);
		writeFileSync(path.join(config, 'projects', 'p', `${randomUUID()}.jsonl`), '{}\n');
		const reply = await jsonBody<ChatConversationsReply>(await fetch(`${origin}/api/chat/conversations?plan=alpha`));
		assert.deepEqual(reply.conversations.map((conversation) => [conversation.sessionId, conversation.firstPrompt]), [[LIVE, 'Newest'], [PARKED, 'Fix the <b>build</b>']]);
		assert.equal(reply.current, null);
		assert.equal((await fetch(`${origin}/api/chat/conversations?plan=nope`)).status, 404);
		assert.equal((await fetch(`${origin}/api/chat/conversations?plan=alpha`, { headers: { origin: 'http://evil.example' } })).status, 403);
	});
});
