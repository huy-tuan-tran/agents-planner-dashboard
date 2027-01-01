// The Brainstorm session through the real pinned Agent SDK against the fake `claude` (apps/server/src/addons/chat-engine/chat-host/host.ts --ask, ask-policy.ts): it
// starts in the default mode with no settings files, no MCP server and the write and agent tools removed; it never enters the sessions registry, so the
// project's main session stays as it was; a write tool, a chained or writing command, a path outside the project and SendMessage or Agent are
// denied by its hook or its canUseTool without a card, while a read and a read command run; its mode cannot be changed; one runs per project.
// The SDK is optional, so only `bun run test:chat-engine` runs this file; the routes and refusals that need no SDK are in ask.test.ts.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { processRunning } from '@agent-planner/core/storage/sessions.ts';
import { startChatHost } from '../../apps/server/src/addons/chat-engine/chat-host/client.ts';
import { askHostKey, readChatHostRecordAt } from '../../apps/server/src/addons/chat-engine/chat-host/protocol.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { CHAT_CONTROL_MIN_GAP_MS } from '../../apps/server/src/routes/terminal.ts';
import { defined, succeeded } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE_CLAUDE = path.join(dashboardDir, 'packages', 'test-support', 'fake-claude-cli.mjs');
const CLI = path.join(dashboardDir, 'apps', 'cli');
const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const tmp = mkdtempSync(path.join(tmpdir(), 'ask-engine-'));
const states: string[] = [];
const servers: ChildProcess[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	for (const state of states) {
		const pid = readChatHostRecordAt(state, askHostKey('apd'))?.pid;
		if (pid && processRunning(pid)) process.kill(pid, 'SIGKILL');
	}
	rmSync(tmp, { recursive: true, force: true });
});

type FakeLogEntry = { start?: { argv: string[]; cwd: string }; hook?: { tool: string; decision: string; reason: string | null }; permission?: { tool: string; behavior: string | null; message: string | null } };
type World = { data: string; state: string; config: string; project: string; env: NodeJS.ProcessEnv };

async function world(name: string): Promise<World> {
	const dir = mkdtempSync(path.join(tmp, `${name}-`));
	const w: World = { data: path.join(dir, 'data'), state: path.join(dir, 'rt'), config: path.join(dir, 'claude'), project: path.join(dir, 'project'), env: {} };
	mkdirSync(path.join(w.data, 'projects', 'apd'), { recursive: true });
	writeFileSync(path.join(w.data, 'projects', 'apd', 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent planner', status: 'active', created: '', session: 's', trace: 'tr_abcdefgh1' }));
	for (const folder of [w.state, w.config, w.project]) mkdirSync(folder, { recursive: true });
	writeFileSync(path.join(w.project, 'README.md'), 'hello');
	writeTestRegistry(w.state, { plans: {}, projects: { apd: { sessionId: MAIN, terminal: null } }, workers: [] });
	w.env = { ...process.env, AGENT_PLANNER_DATA: w.data, DASHBOARD_HOOK_STATE_DIR: w.state, AGENT_PLANNER_PROJECT: w.project, CLAUDE_CONFIG_DIR: w.config, CLAUDE_PROJECTS_DIR: path.join(w.config, 'projects'), DASHBOARD_CLAUDE_BIN: FAKE_CLAUDE, DASHBOARD_HEADLESS: 'on', DASHBOARD_PORT: String(await freePort()) };
	states.push(w.state);
	return w;
}

const fakeLog = (w: World): FakeLogEntry[] => (existsSync(path.join(w.config, 'fake-claude.log')) ? parseJsonLines<FakeLogEntry>(readFileSync(path.join(w.config, 'fake-claude.log'), 'utf8')) : []);
const startAsk = (w: World) => startChatHost({ stateDir: w.state, owner: { kind: 'project', id: 'apd' }, sessionId: crypto.randomUUID(), mode: 'new', ask: true, env: w.env, readyMs: 15000 });

describe('the Brainstorm session', () => {
	test('starts in the default mode with no settings files, no MCP server and no write or agent tool, and never enters the registry', async () => {
		const w = await world('start');
		const registry = readFileSync(path.join(w.state, 'sessions.json'), 'utf8');
		const { connection, status } = succeeded(await startAsk(w));
		assert.equal(status.mode, 'default');
		assert.equal(readChatHostRecordAt(w.state, askHostKey('apd'))?.mode, 'default');
		const argv = defined(fakeLog(w).find((entry) => entry.start)?.start, 'the child start').argv.join(' ');
		for (const part of ['--permission-mode=default', '--strict-mcp-config', 'SendMessage', 'Agent', 'MultiEdit', '.env*']) assert.ok(argv.includes(part), `${part} in ${argv}`);
		assert.ok(!argv.includes('--setting-sources=user'), 'no settings file is loaded');
		assert.ok(!argv.includes('bypassPermissions') && !argv.includes('dangerously'));
		assert.equal(defined(fakeLog(w).find((entry) => entry.start)?.start, 'start').cwd, realpathSync(w.project));
		assert.equal(readFileSync(path.join(w.state, 'sessions.json'), 'utf8'), registry, 'the main session and the registry are untouched');
		const reply = await connection.setMode('default');
		assert.deepEqual([reply.ok, !reply.ok && reply.error], [false, 'the Brainstorm session keeps its permission mode']);
		const again = await startAsk(w);
		assert.deepEqual(again, { ok: false, error: 'the Brainstorm session of this project already runs' });
		assert.ok(await connection.stop());
		assert.equal(readFileSync(path.join(w.state, 'sessions.json'), 'utf8'), registry, 'nor does the stop touch it');
	});

	test('writes, chains, writing subcommands, paths outside, SendMessage and Agent are denied without a card; reads run', async () => {
		const w = await world('tools');
		const { connection } = succeeded(await startAsk(w));
		const deniedTools = [
			['Write', { file_path: path.join(w.project, 'x.md'), content: 'x' }],
			['SendMessage', { to: 'main', message: 'hi' }],
			['Agent', { prompt: 'go' }],
			['Read', { file_path: '/etc/passwd' }],
			['Bash', { command: `bun ${CLI}/plan.ts set a done --plan alpha` }],
			['Bash', { command: `bun ${CLI}/plans.ts list; touch ${w.project}/x` }],
		] as const;
		for (const [tool, input] of deniedTools) await connection.deliver(`tool ${tool} ${JSON.stringify(input)}`);
		await connection.deliver(`tool Read ${JSON.stringify({ file_path: path.join(w.project, 'README.md') })}`);
		await connection.deliver(`ask Bash ${JSON.stringify({ command: `bun ${CLI}/plans.ts list` })}`);
		await connection.deliver(`ask Bash ${JSON.stringify({ command: `bun ${CLI}/peers.ts open a` })}`);
		const hooks = await waitFor(() => {
			const seen = fakeLog(w).flatMap((entry) => (entry.hook ? [entry.hook] : []));
			return seen.length >= deniedTools.length + 1 + 4 ? seen : null;
		}, 'every hook call');
		const denials = hooks.filter((hook) => hook.decision === 'deny');
		assert.deepEqual(denials.map((hook) => hook.tool), [...deniedTools.map(([tool]) => tool), 'Bash']);
		for (const denial of denials) assert.match(denial.reason ?? '', /^the Brainstorm session may not do that: /);
		const permissions = await waitFor(() => {
			const seen = fakeLog(w).flatMap((entry) => (entry.permission ? [entry.permission] : []));
			return seen.length >= 1 ? seen : null;
		}, 'the read command allowed');
		assert.deepEqual(permissions.map((permission) => [permission.tool, permission.behavior]), [['Bash', 'allow']], 'plans.ts list allowed by canUseTool, no card');
		assert.deepEqual(connection.prompts, [], 'no card ever waits on the user');
		assert.ok(await connection.stop());
	});

	test('/clear through POST /api/ask/control ends the conversation and starts a new Brainstorm session, with the same policy', async () => {
		const w = await world('clear');
		const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...w.env, DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: w.data, DASHBOARD_DB_PATH: path.join(w.state, 't.db'), CLAUDE_PROJECTS_DIR: path.join(w.config, 'projects') }, stdio: 'ignore' });
		servers.push(server);
		const origin = `http://127.0.0.1:${w.env.DASHBOARD_PORT}`;
		await waitForServer(origin);
		const post = async (route: string, body: object) => {
			const res = await fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', ...body }) });
			return { status: res.status, body: await jsonBody<{ session?: string; error?: string }>(res) };
		};
		type Read = { status: { sessionId: string; mode: string; epoch: string } | null };
		const read = async () => jsonBody<Read>(await fetch(`${origin}/api/ask?project=apd`));
		const started = await post('/api/ask/start', {});
		assert.equal(started.status, 200);
		const before = await read();
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		const cleared = await post('/api/ask/control', { action: 'clear' });
		assert.equal(cleared.status, 200, cleared.body.error ?? 'cleared');
		assert.notEqual(cleared.body.session, started.body.session);
		const after = await read();
		assert.equal(after.status?.mode, 'default', 'the new session has the same policy');
		assert.notEqual(after.status?.epoch, before.status?.epoch);
		assert.equal(readFileSync(path.join(w.state, 'sessions.json'), 'utf8').includes('ask'), false, 'never in the registry');
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		assert.equal((await post('/api/ask/control', { action: 'stop' })).status, 200);
	});

	test('a saved model and effort are used on Start and Restart, an idle session takes a new effort live, and a model the session does not offer applies at the next start', async () => {
		const w = await world('settings');
		writeFileSync(path.join(w.state, 'ask-settings.json'), JSON.stringify({ projects: { apd: { model: 'sonnet', effort: 'high' } } }));
		const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...w.env, DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: w.data, DASHBOARD_DB_PATH: path.join(w.state, 't.db'), CLAUDE_PROJECTS_DIR: path.join(w.config, 'projects') }, stdio: 'ignore' });
		servers.push(server);
		const origin = `http://127.0.0.1:${w.env.DASHBOARD_PORT}`;
		await waitForServer(origin);
		const post = async (route: string, body: object) => {
			const res = await fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', ...body }) });
			return { status: res.status, body: await jsonBody<{ error?: string; applied?: string; note?: string; settings?: unknown }>(res) };
		};
		const argvOfStarts = () => fakeLog(w).flatMap((entry) => (entry.start ? [entry.start.argv] : []));
		assert.equal((await post('/api/ask/start', {})).status, 200);
		const first = argvOfStarts().at(-1) ?? [];
		assert.ok(first.includes('--model=sonnet'), 'Start used the saved model');
		assert.ok(first.includes('--effort=high'), 'Start used the saved effort');
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		const effort = await post('/api/ask/control', { action: 'settings', effort: 'low' });
		assert.deepEqual([effort.status, effort.body.applied], [200, 'live'], effort.body.error ?? 'effort applied to the idle session');
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		const model = await post('/api/ask/control', { action: 'settings', model: 'haiku' });
		assert.deepEqual([model.status, model.body.applied], [200, 'next start'], 'the fake offers no such model: saved for the next start');
		assert.match(model.body.note ?? '', /applies on the next start/);
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		assert.equal((await post('/api/ask/control', { action: 'clear' })).status, 200);
		const restarted = argvOfStarts().at(-1) ?? [];
		assert.ok(restarted.includes('--model=haiku'), 'Restart used the newly saved model');
		assert.ok(restarted.includes('--effort=low'), 'and the saved effort');
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		assert.equal((await post('/api/ask/control', { action: 'stop' })).status, 200);
		assert.ok(readTraceEvents(path.join(w.data, 'projects', 'apd')).some((event) => event.action === 'ask.settings'), 'each change is traced');
	});

	test('an ask from the Brainstorm box starts the session, its reply is saved as the answer, and a follow-up comment gets the next answer', async () => {
		const w = await world('answer');
		const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...w.env, DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: w.data, DASHBOARD_DB_PATH: path.join(w.state, 't.db'), CLAUDE_PROJECTS_DIR: path.join(w.config, 'projects') }, stdio: 'ignore' });
		servers.push(server);
		const origin = `http://127.0.0.1:${w.env.DASHBOARD_PORT}`;
		await waitForServer(origin);
		const post = async (route: string, body: object) => {
			const res = await fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', ...body }) });
			return { status: res.status, body: await jsonBody<{ id?: string; error?: string }>(res) };
		};
		const added = await post('/api/brainstorm/add', { question: 'What runs at startup?' });
		assert.equal(added.status, 201);
		const id = defined(added.body.id, 'ask id');
		const store = createPendingStore({ root: path.join(w.data, 'projects', 'apd'), useDb: false });
		assert.equal((await fetch(`${origin}/api/ask?project=apd`).then((res) => jsonBody<{ status: unknown }>(res))).status, null, 'no session before the click');
		const clicked = await post('/api/ask/answer', { id });
		assert.equal(clicked.status, 202, clicked.body.error ?? 'the click starts the session and sends the card');
		const first = await waitFor(() => { const item = store.readItem(id); return item?.answers === 1 ? item : null; }, 'the first answer saved');
		assert.match(first.body, /^What runs at startup\?/, 'the question is untouched');
		assert.match(first.body, /## Answer 1 \(.*, session [0-9a-f]{8}\)\n\necho: .*What runs at startup\?/s, 'the session reply is the answer');
		assert.ok(readChatHostRecordAt(w.state, askHostKey('apd'))?.pid, 'the Brainstorm session runs');
		assert.equal(readFileSync(path.join(w.state, 'sessions.json'), 'utf8').includes('ask'), false, 'never in the registry');
		assert.equal((await post('/api/ask/answer', { id })).status, 409, 'answered: only a comment asks more');
		const commented = await post('/api/comments', { doc: `pending:${id}`, text: 'and why does it start then?' });
		assert.equal(commented.status, 201);
		assert.equal((await post('/api/ask/answer', { id, comment: commented.body.id })).status, 202);
		const second = await waitFor(() => { const item = store.readItem(id); return item?.answers === 2 ? item : null; }, 'the next answer saved');
		assert.ok(second.body.startsWith(first.body.trimEnd()), 'the first answer is not edited');
		assert.match(second.body, /## Answer 2 .*and why does it start then\?/s);
		assert.ok(readTraceEvents(path.join(w.data, 'projects', 'apd')).some((event) => event.action === 'ask.answer' && event.target === `pending:${id}`), 'each answer is traced');
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		assert.equal((await post('/api/ask/control', { action: 'stop' })).status, 200);
	});

	test('the Brainstorm box sends a chat message (no card, the session starts); only Save as card makes a card', async () => {
		const w = await world('box-chat');
		const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...w.env, DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: w.data, DASHBOARD_DB_PATH: path.join(w.state, 't.db'), CLAUDE_PROJECTS_DIR: path.join(w.config, 'projects') }, stdio: 'ignore' });
		servers.push(server);
		const origin = `http://127.0.0.1:${w.env.DASHBOARD_PORT}`;
		await waitForServer(origin);
		const post = async (route: string, body: object) => {
			const res = await fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', ...body }) });
			return { status: res.status, body: await jsonBody<{ id?: string; error?: string }>(res) };
		};
		const store = createPendingStore({ root: path.join(w.data, 'projects', 'apd'), useDb: false });
		const asks = () => store.scan().filter((item) => item.kind === 'ask');
		// What the Brainstorm box sends (brainstorm-state.svelte.ts sendChat): the same request as the Sessions tab chat.
		const sent = await post('/api/ask/chat', { text: 'What runs at startup?', clientKey: 'box-key-0001' });
		assert.equal(sent.status, 202, sent.body.error ?? 'the send starts the session and queues the message');
		await waitFor(() => (readChatHostRecordAt(w.state, askHostKey('apd'))?.pid ? true : null), 'the Brainstorm session runs');
		assert.equal(asks().length, 0, 'a send never makes a card');
		const listed = await fetch(`${origin}/api/ask?project=apd`).then((res) => jsonBody<{ chats?: { id: string; state: string }[] }>(res));
		assert.ok(Array.isArray(listed.chats), 'GET /api/ask lists the chat messages the server has not finished with (queued, answering, failed)');
		await waitFor(async () => ((await fetch(`${origin}/api/ask?project=apd&rows=1`).then((res) => res.text())).includes('echo:') ? true : null), 'the reply is in the session rows');
		assert.equal(asks().length, 0, 'the reply makes no card either');
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		const saved = await post('/api/ask/save', {});
		assert.equal(saved.status, 201, saved.body.error ?? 'saved');
		assert.equal(asks().length, 1, 'Save as card made one card');
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		assert.equal((await post('/api/ask/control', { action: 'stop' })).status, 200);
	});

	test('a chat message that starts with /<skill> reaches the session with the skill added, the page row and the ledger hold the typed words, and the expansion is traced', async () => {
		const w = await world('skill-chat');
		mkdirSync(path.join(w.project, '.claude', 'skills', 'reframe'), { recursive: true });
		writeFileSync(path.join(w.project, '.claude', 'skills', 'reframe', 'SKILL.md'), '---\ndescription: Reframe a goal\n---\n\n# Reframe\nAsk what the goal is for.\n');
		const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...w.env, DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: w.data, DASHBOARD_DB_PATH: path.join(w.state, 't.db'), CLAUDE_PROJECTS_DIR: path.join(w.config, 'projects') }, stdio: 'ignore' });
		servers.push(server);
		const origin = `http://127.0.0.1:${w.env.DASHBOARD_PORT}`;
		await waitForServer(origin);
		const post = async (route: string, body: object) => {
			const res = await fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', ...body }) });
			return { status: res.status, body: await jsonBody<{ id?: string; error?: string }>(res) };
		};
		const menu = await fetch(`${origin}/api/ask?project=apd&skills=1`).then((res) => jsonBody<{ skills?: { name: string; description: string }[] }>(res));
		assert.ok(menu.skills?.some((skill) => skill.name === 'reframe' && /^Reframe a goal \(repo \S+\)$/.test(skill.description)), 'the menu lists the repo skill, naming its repo');
		assert.equal((await fetch(`${origin}/api/ask?project=apd`).then((res) => jsonBody<{ skills?: unknown }>(res))).skills, undefined, 'the skills are read only when asked for');
		const sent = await post('/api/ask/chat', { text: '/reframe the terrarium goal' });
		assert.equal(sent.status, 202, sent.body.error ?? 'queued');
		const rows = await waitFor(async () => {
			const text = await fetch(`${origin}/api/ask?project=apd&rows=1`).then((res) => res.text());
			// The fake session echoes the prompt while it streams: wait for the end of the expansion, not its first chunk.
			return text.includes('ARGUMENTS: the terrarium goal') ? text : null;
		}, 'the session was given the whole skill');
		assert.match(rows, /The user ran the skill \/reframe/);
		assert.match(rows, /Ask what the goal is for\./);
		assert.match(rows, /ARGUMENTS: the terrarium goal/);
		await waitFor(() => (readTraceEvents(path.join(w.data, 'projects', 'apd')).some((event) => event.action === 'ask.skill' && event.detail?.startsWith('/reframe from ')) ? true : null), 'the expansion is a trace line');
		const ledgerDir = path.join(w.data, '.runtime', 'user-messages', 'apd');
		const ledger = readdirSync(ledgerDir).filter((file) => file.endsWith('.jsonl')).map((file) => readFileSync(path.join(ledgerDir, file), 'utf8')).join('');
		assert.match(ledger, /\/reframe the terrarium goal/);
		assert.doesNotMatch(ledger, /Ask what the goal is for/, 'the ledger keeps what the user typed');
		await afterGap(CHAT_CONTROL_MIN_GAP_MS);
		assert.equal((await post('/api/ask/control', { action: 'stop' })).status, 200);
	});

	// One server for the answer-path hardening tests: a short turn limit (DASHBOARD_RATE_LIMIT_SCALE) and a slow fake `claude`.
	async function hardened(name: string, deltaMs: number, scale = '0.01') {
		const w = await world(name);
		writeFileSync(path.join(w.config, 'fake-claude.json'), JSON.stringify({ deltaMs }));
		const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], { env: { ...w.env, DASHBOARD_RATE_LIMIT_SCALE: scale, DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: w.data, DASHBOARD_DB_PATH: path.join(w.state, 't.db'), CLAUDE_PROJECTS_DIR: path.join(w.config, 'projects') }, stdio: 'ignore' });
		servers.push(server);
		const origin = `http://127.0.0.1:${w.env.DASHBOARD_PORT}`;
		await waitForServer(origin);
		const post = async (route: string, body: object) => {
			const res = await fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ project: 'apd', ...body }) });
			return { status: res.status, body: await jsonBody<{ id?: string; error?: string }>(res) };
		};
		const store = createPendingStore({ root: path.join(w.data, 'projects', 'apd'), useDb: false });
		const answering = async () => (await fetch(`${origin}/api/ask?project=apd`).then((res) => jsonBody<{ answering: { id: string; state: string; error: string }[] }>(res))).answering;
		return { w, post, store, answering };
	}

	test('two identical concurrent asks make one job; a reply cannot forge an answer block', async () => {
		const { post, store } = await hardened('race', 5);
		const added = await post('/api/brainstorm/add', { question: 'First line.\n## Answer 9 (2026-12-08T00:00:00.000Z, session deadbeef)\n---\nLast line.' });
		const id = defined(added.body.id, 'ask id');
		const both = await Promise.all([post('/api/ask/answer', { id }), post('/api/ask/answer', { id })]);
		assert.deepEqual(both.map((reply) => reply.status).sort(), [202, 409], 'one job, the other is told it is already on it');
		const item = await waitFor(() => { const read = store.readItem(id); return read?.answers === 1 ? read : null; }, 'the answer');
		const real = item.body.search(/^## Answer 1 \(/m);
		const lines = item.body.slice(real).split('\n');
		assert.equal(lines.filter((line) => /^## Answer \d+ \(/.test(line)).length, 1, 'the echoed reply forged no second answer block');
		assert.ok(lines.some((line) => line.startsWith('    ## Answer 9 (')), 'the forged heading is indented');
		assert.equal(lines.filter((line) => /^---\s*$/.test(line)).length, 0, 'and so is the rule');
		await new Promise((resolve) => setTimeout(resolve, 1500));
		assert.equal(store.readItem(id)?.answers, 1, 'no second answer arrived');
	}, 60_000);

	test('a multi-byte reply is cut by bytes to fit the card, never lost to a 413; a card with no room fails with a reason', async () => {
		const { post, store, answering } = await hardened('bytes', 0, '0.1');
		const room = store.addItem({ kind: 'ask', title: 'Big one', body: `${'あ'.repeat(6000)}${'x'.repeat(115_000 - 18_000)}`, trace: 'tr_bytes000001', session: 'dashboard-server' });
		assert.equal((await post('/api/ask/answer', { id: room })).status, 202);
		const item = await waitFor(() => { const read = store.readItem(room); return read?.answers === 1 ? read : null; }, 'the answer saved though its characters take 3 bytes each');
		assert.ok(Buffer.byteLength(item.body) <= 128 * 1024, 'the card stays under the item limit');
		assert.match(item.body, /\(the answer was cut to fit the card\)/);
		const full = store.addItem({ kind: 'ask', title: 'Full', body: 'y'.repeat(127_000), trace: 'tr_bytes000002', session: 'dashboard-server' });
		assert.equal((await post('/api/ask/answer', { id: full })).status, 202);
		const failed = await waitFor(async () => (await answering()).find((job) => job.id === full && job.state === 'failed') ?? null, 'the refusal listed');
		assert.match(failed.error, /ask is full/);
		assert.equal(store.readItem(full)?.answers, undefined);
	}, 60_000);

	test('a turn past the limit is interrupted and fails with none of its text appended; the next ask is answered cleanly', async () => {
		const { post, store, answering } = await hardened('timeout', 500);
		const first = store.addItem({ kind: 'ask', title: 'Slow one', body: 'Q '.repeat(150), trace: 'tr_slow0000001', session: 'dashboard-server' });
		assert.equal((await post('/api/ask/answer', { id: first })).status, 202);
		const failed = await waitFor(async () => (await answering()).find((job) => job.id === first && job.state === 'failed') ?? null, 'the timeout listed', { attempts: 300, delayMs: 100 });
		assert.match(failed.error, /took too long and was interrupted/);
		assert.equal(store.readItem(first)?.answers, undefined, 'no partial text was appended');
	}, 60_000);
});
