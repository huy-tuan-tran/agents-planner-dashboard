// The Brainstorm session's routes and host where no Brainstorm session runs, so no Agent SDK is needed (apps/server/src/addons/chat-engine/routes/ask.ts, chat-host/host.ts
// --ask): every route is off unless DASHBOARD_HEADLESS=on, start is also off with DASHBOARD_SESSION_START=off, each checks its project and
// body, answer needs a live ask, control a running Brainstorm session, GET /api/ask says whether it can start, and none of them touches the sessions registry.
// The host refuses --ask for a plan, for a resume and with a permission mode. The session itself, through the SDK: ask.chat-engine.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { ledgerRuntimeFor, userMessagesSince } from '@agent-planner/core/storage/user-messages.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { CHAT_START_MIN_GAP_MS } from '../../apps/server/src/routes/terminal.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'ask-routes-'));
const servers: ChildProcess[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
type Served = { origin: string; state: string; dir: string; data: string };

/** A dashboard with the project `apd` (its main session registered, a terminal one) and one plan in it. */
function world(name: string): { dir: string; data: string; state: string } {
	const dir = path.join(tmp, name);
	const data = path.join(dir, 'data');
	mkdirSync(path.join(data, 'plans', 'alpha'), { recursive: true });
	writeFileSync(path.join(data, 'plans', 'alpha', 'state.json'), '{"meta":{},"tasks":[{"id":1,"title":"t","status":"pending"}],"findings":[],"log":[]}\n');
	writeFileSync(path.join(data, 'plans', 'alpha', 'plan-meta.json'), JSON.stringify({ title: 'Alpha', status: 'active', project: 'apd' }));
	mkdirSync(path.join(data, 'projects', 'apd'), { recursive: true });
	writeFileSync(path.join(data, 'projects', 'apd', 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent planner', status: 'active', created: '', session: 's', trace: 'tr_abcdefgh1' }));
	const state = path.join(dir, 'rt');
	mkdirSync(path.join(state, 'chat-hosts'), { recursive: true });
	writeTestRegistry(state, { plans: {}, projects: { apd: { sessionId: MAIN, terminal: null } }, workers: [] });
	return { dir, data, state };
}

const envOf = (w: { dir: string; data: string; state: string }): NodeJS.ProcessEnv => ({ ...process.env, DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: w.data, AGENT_PLANNER_DATA: w.data, DASHBOARD_HOOK_STATE_DIR: w.state, DASHBOARD_DB_PATH: path.join(w.dir, 't.db'), AGENT_PLANNER_PROJECT: w.dir, CLAUDE_CONFIG_DIR: path.join(w.dir, 'claude'), CLAUDE_PROJECTS_DIR: path.join(w.dir, 'claude', 'projects'), DASHBOARD_CLAUDE_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-claude-cli.mjs'), DASHBOARD_ORCA_BIN: path.join(w.dir, 'no-orca'), DASHBOARD_TMUX_BIN: path.join(w.dir, 'no-tmux'), DASHBOARD_HERDR_BIN: path.join(w.dir, 'no-herdr') });

const STOPPED_CLOCK = path.join(dashboardDir, 'packages', 'test-support', 'stopped-clock.ts');

/** `stoppedClock`: the server's rate limits never pass (stopped-clock.ts), for a test that asserts a 429. */
async function serve(name: string, env: Record<string, string>, { stoppedClock = false } = {}): Promise<Served> {
	const w = world(name);
	const port = await freePort();
	const server = spawn(process.execPath, [...(stoppedClock ? ['--preload', STOPPED_CLOCK] : []), path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...envOf(w), DASHBOARD_PORT: String(port), ...env }, stdio: 'ignore' });
	servers.push(server);
	const origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
	return { origin, state: w.state, dir: w.dir, data: w.data };
}

async function call(origin: string, route: string, body: unknown): Promise<[number, string | undefined]> {
	const res = await fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
	return [res.status, (await jsonBody<ErrorReply>(res)).error];
}
type AskReply = { project: string; startable: { available: boolean; reason: string | null }; status: unknown; answering: unknown[] };
const read = async (origin: string, project = 'apd') => fetch(`${origin}/api/ask?project=${project}`);

describe('the ask routes without a Brainstorm session', () => {
	test('every POST is off unless DASHBOARD_HEADLESS=on, and GET /api/ask says why it cannot start', async () => {
		const { origin } = await serve('off', {});
		for (const [route, body] of [['/api/ask/start', { project: 'apd' }], ['/api/ask/answer', { project: 'apd', id: 'x' }], ['/api/ask/control', { project: 'apd', action: 'stop' }], ['/api/ask/control', { project: 'apd', action: 'clear' }], ['/api/ask/control', { project: 'apd', action: 'settings', model: 'opus' }]] as const) {
			assert.deepEqual(await call(origin, route, body), [404, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)'], route);
		}
		const reply = await jsonBody<AskReply>(await read(origin));
		assert.deepEqual([reply.project, reply.startable.available, reply.startable.reason, reply.status, reply.answering], ['apd', false, 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)', null, []]);
	});

	test('DASHBOARD_SESSION_START=off refuses start with 403 and GET /api/ask offers no start', async () => {
		const { origin } = await serve('start-off', { DASHBOARD_HEADLESS: 'on', DASHBOARD_SESSION_START: 'off' });
		assert.deepEqual(await call(origin, '/api/ask/start', { project: 'apd' }), [403, 'starting sessions from the dashboard is disabled (DASHBOARD_SESSION_START=off)']);
		assert.equal((await jsonBody<AskReply>(await read(origin))).startable.available, false);
	});

	test('each route checks its project and its body; answer needs a live ask, control a running Brainstorm session; the registry is untouched', async () => {
		const { origin, state, data } = await serve('checks', { DASHBOARD_HEADLESS: 'on' });
		const registry = readFileSync(path.join(state, 'sessions.json'), 'utf8');
		for (const project of ['nope', '../apd', 42, undefined]) {
			assert.deepEqual(await call(origin, '/api/ask/start', { project }), [400, 'unknown project'], String(project));
			assert.deepEqual(await call(origin, '/api/ask/answer', { project, id: 'x' }), [400, 'unknown project'], String(project));
		}
		assert.deepEqual(await call(origin, '/api/ask/answer', { plan: 'nope', id: 'x' }), [400, 'unknown project'], 'an unknown plan has no Brainstorm session');
		assert.equal((await read(origin, 'nope')).status, 400);
		assert.equal((await fetch(`${origin}/api/ask?project=nope&rows=1`)).status, 400, 'the rows read names a project too');
		assert.deepEqual(await call(origin, '/api/ask/answer', { project: 'apd', id: 'missing' }), [404, 'no such ask'], 'no card');
		const store = createPendingStore({ root: path.join(data, 'projects', 'apd'), useDb: false });
		const card = store.addItem({ kind: 'question', title: 'A card', body: 'Q', trace: 'tr_card00001' });
		assert.deepEqual(await call(origin, '/api/ask/answer', { project: 'apd', id: card }), [404, 'no such ask'], 'a question card is not an ask');
		// The plain chat and Save as card: the project, the text and the session are checked before anything is sent or written.
		assert.deepEqual(await call(origin, '/api/ask/chat', { project: 'nope', text: 'hi' }), [400, 'unknown project']);
		assert.deepEqual(await call(origin, '/api/ask/chat', { project: 'apd', text: '   ' }), [400, 'write a message of 1-4000 characters']);
		assert.deepEqual(await call(origin, '/api/ask/chat', { project: 'apd', text: 'x'.repeat(4001) }), [400, 'write a message of 1-4000 characters']);
		assert.deepEqual(await call(origin, '/api/ask/save', { project: 'apd' }), [409, 'no Brainstorm session runs for this project'], 'nothing to save without a session');
		for (const route of ['/api/ask/chat', '/api/ask/save']) {
			const unguarded = await fetch(`${origin}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', text: 'hi' }) });
			assert.ok(unguarded.status === 403 || unguarded.status === 400, `${route} without the page's header is refused (${unguarded.status})`);
		}
		assert.equal(store.scanWithArchive().filter((item) => item.kind === 'ask').length, 0, 'no card was made');
		assert.deepEqual(await call(origin, '/api/ask/control', { project: 'apd', action: 'set-mode' }), [400, 'action must be interrupt, stop, clear, compact or settings']);
		assert.deepEqual(await call(origin, '/api/ask/control', { project: 'apd', action: 'compact' }), [409, 'no Brainstorm session runs for this project'], 'nothing to compact without a session');
		await afterGap(CHAT_START_MIN_GAP_MS);
		assert.deepEqual(await call(origin, '/api/ask/control', { project: 'apd', action: 'stop' }), [409, 'no Brainstorm session runs for this project']);
		await afterGap(CHAT_START_MIN_GAP_MS);
		assert.deepEqual(await call(origin, '/api/ask/control', { project: 'apd', action: 'clear' }), [409, 'no Brainstorm session runs for this project']);
		await afterGap(CHAT_START_MIN_GAP_MS);
		assert.equal(readFileSync(path.join(state, 'sessions.json'), 'utf8'), registry, 'no route wrote the registry');
	});
});

describe("the Brainstorm session's model and effort (POST /api/ask/control {action: settings})", () => {
	const call2 = async (origin: string, body: unknown) => {
		const res = await fetch(`${origin}/api/ask/control`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
		return { status: res.status, body: await jsonBody<Record<string, unknown>>(res) };
	};
	test('only the fixed lists are accepted: anything else is 400 and nothing is saved', async () => {
		const { origin, state } = await serve('settings-refuse', { DASHBOARD_HEADLESS: 'on' });
		const saved = path.join(state, 'ask-settings.json');
		const hostile: unknown[] = ['opus --dangerously-skip-permissions', 'claude-opus-4-1', '../x', '', 'OPUS ', 7, null, ['opus'], { x: 1 }, '__proto__'];
		for (const value of hostile) {
			assert.equal((await call2(origin, { project: 'apd', action: 'settings', model: value })).status, 400, `model ${JSON.stringify(value)}`);
			assert.equal((await call2(origin, { project: 'apd', action: 'settings', effort: value })).status, 400, `effort ${JSON.stringify(value)}`);
		}
		assert.match(String((await call2(origin, { project: 'apd', action: 'settings', model: 'gpt' })).body.error), /^model must be one of: default, fable, opus, sonnet, haiku$/);
		assert.match(String((await call2(origin, { project: 'apd', action: 'settings', effort: 'ultra' })).body.error), /^effort must be one of: default, low, medium, high, xhigh, max$/);
		assert.equal((await call2(origin, { project: 'apd', action: 'settings' })).status, 400, 'a request that names neither is refused');
		assert.equal((await call2(origin, { project: 'nope', action: 'settings', model: 'opus' })).status, 400, 'an unknown project');
		assert.equal(existsSync(saved), false, 'a refused request saved nothing');
		const unguarded = await fetch(`${origin}/api/ask/control`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', action: 'settings', model: 'opus' }) });
		assert.ok(unguarded.status === 403 || unguarded.status === 400, `without the page's header (${unguarded.status})`);
		assert.equal(existsSync(saved), false);
	});

	test('a choice is saved per project, read back by GET /api/ask, rate limited per field, and with no session it applies at the next start (no process is started)', async () => {
		const { origin, state } = await serve('settings-save', { DASHBOARD_HEADLESS: 'on' }, { stoppedClock: true });
		const first = await call2(origin, { project: 'apd', action: 'settings', model: 'sonnet' });
		assert.deepEqual([first.status, first.body.settings, first.body.applied], [200, { model: 'sonnet', effort: 'default' }, 'next start']);
		assert.equal((await call2(origin, { project: 'apd', action: 'settings', model: 'opus' })).status, 429, 'the same field again inside the gap is rate limited');
		const second = await call2(origin, { project: 'apd', action: 'settings', effort: 'high' });
		assert.equal(second.status, 200, 'the other picker is not held up by the first (the gap is per field)');
		assert.deepEqual(second.body.settings, { model: 'sonnet', effort: 'high' }, 'the other field is kept');
		assert.deepEqual(JSON.parse(readFileSync(path.join(state, 'ask-settings.json'), 'utf8')), { projects: { apd: { model: 'sonnet', effort: 'high' } } });
		const reply = await jsonBody<{ settings: unknown; choices: { models: string[]; efforts: string[] }; status: unknown }>(await read(origin));
		assert.deepEqual(reply.settings, { model: 'sonnet', effort: 'high' });
		assert.deepEqual([reply.choices.models.length, reply.choices.efforts.length, reply.status], [5, 6, null]);
		assert.deepEqual(readdirSync(path.join(state, 'chat-hosts')), [], 'saving started no session');
	});
});

describe('the ask chat route', () => {
	test('a valid message is queued (202) or refused for want of a session (409), the next one inside the gap is rate limited, and no card is made', async () => {
		const { origin, data, state } = await serve('chat-rate', { DASHBOARD_HEADLESS: 'on' }, { stoppedClock: true });
		const store = createPendingStore({ root: path.join(data, 'projects', 'apd'), useDb: false });
		const first = await call(origin, '/api/ask/chat', { project: 'apd', text: 'hello' });
		// With the Agent SDK installed the chat starts the session and queues the message (202); without it the start is refused (409). Either way the rate limit counts it.
		assert.ok(first[0] === 202 || first[0] === 409, `queued or refused for want of a session (${first[0]})`);
		assert.deepEqual(await call(origin, '/api/ask/chat', { project: 'apd', text: 'hello again' }), [429, 'sending too fast: wait a moment'], 'rate limited per project');
		assert.equal(store.scan().filter((item) => item.kind === 'ask').length, 0, 'a chat message makes no card');
		// The server records the user's own words (and nothing else does) in the ledger under the project's id, with an id the gated actions cite.
		const recorded = userMessagesSince(ledgerRuntimeFor(data), 'apd', new Date(Date.now() - 3_600_000).toISOString());
		assert.deepEqual(recorded.map((entry) => [entry.channel, entry.text]), [['web-chat', 'hello']], 'the first message is recorded, the rate limited one is not');
		assert.match(recorded[0]?.id ?? '', /^m_[0-9a-z]+$/);
		// What the first send implies: a started session stops (200), none started has nothing to stop (409).
		const stop = await call(origin, '/api/ask/control', { project: 'apd', action: 'stop' });
		assert.equal(stop[0], first[0] === 202 ? 200 : 409, `stop after a first send of ${first[0]}`);
	});
});

describe('host.ts --ask', () => {
	test('refuses a plan, a resume and a permission mode before it starts anything', () => {
		const w = world('host-args');
		const host = (args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'src', 'addons', 'chat-engine', 'chat-host', 'host.ts'), ...args], { env: envOf(w), encoding: 'utf8', timeout: 20_000 });
		const session = ['--session', 'fedcba98-1111-2222-3333-444444444444'];
		for (const args of [['--owner', 'plan:alpha', '--ask', ...session, '--mode', 'new'], ['--owner', 'project:apd', '--ask', ...session, '--mode', 'resume'], ['--owner', 'project:apd', '--ask', ...session, '--mode', 'new', '--permission-mode', 'default']]) {
			const run = host(args);
			assert.equal(run.status, 2, args.join(' '));
			assert.match(run.stderr, /--ask takes --owner project:<id> and --mode new, and no --permission-mode/);
		}
		assert.deepEqual(readFileSync(path.join(w.state, 'sessions.json'), 'utf8').includes(MAIN), true, 'the main session is still registered');
	});

	test('refuses an effort that is not one of the levels before it starts anything', () => {
		const w = world('host-effort');
		const run = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'src', 'addons', 'chat-engine', 'chat-host', 'host.ts'), '--owner', 'project:apd', '--ask', '--session', 'fedcba98-1111-2222-3333-444444444444', '--mode', 'new', '--effort', 'turbo'], { env: envOf(w), encoding: 'utf8', timeout: 20_000 });
		assert.equal(run.status, 2);
		assert.match(run.stderr, /--effort must be low, medium, high, xhigh or max/);
	});
});
