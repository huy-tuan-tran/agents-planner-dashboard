// POST /api/chat/key against a terminal main session (tmux and herdr fakes): Stop and Esc at any time, the other keys only against the screen
// the page showed (GET /api/chat/screen `id`), a changed screen gives 409 and presses nothing, one key per 150 ms and Stop once per 1.5 s,
// and a key the dashboard does not know is refused. Specs: specs/core/routes-and-security.md, "Type into a terminal session".
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { ErrorReply, FakeCall, ScreenReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { sleep } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-chat-keys-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const SESSION = 'abcdef12-1111-2222-3333-444444444444';
const MENU = ['Do you want to proceed?', '❯ 1. Yes', '  2. No'];
const KEY_GAP_MS = 170;
const STOP_GAP_MS = 1600;

type KeyReply = ErrorReply & Partial<ScreenReply> & { sent?: boolean; key?: string; id?: string };

function serverOf(name: string, registryEntry: Record<string, unknown>, bins: Record<string, string>) {
	const root = path.join(tmp, `${name}-root`);
	const hooks = path.join(tmp, `${name}-hooks`);
	const fakeLog = path.join(tmp, `${name}.log`);
	let child: ChildProcess | undefined;
	let origin = '';
	const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${origin}/api/chat/key`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
	const key = async (body: Record<string, unknown>): Promise<[number, KeyReply]> => {
		const res = await post({ plan: 'tera', ...body });
		return [res.status, await jsonBody<KeyReply>(res)];
	};
	const screen = async () => jsonBody<KeyReply>(await fetch(`${origin}/api/chat/screen?plan=tera`));
	const presses = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call.includes('send-keys')) : []);
	async function start(env: Record<string, string> = {}) {
		child?.kill();
		await sleep(250);
		rmSync(fakeLog, { force: true });
		const port = await freePort();
		origin = `http://127.0.0.1:${port}`;
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, `${name}.db`), DASHBOARD_COMMENTS_PATH: path.join(tmp, `${name}-c.jsonl`), DASHBOARD_PLANS_BASE: path.join(tmp, `${name}-base`), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: path.join(tmp, `${name}-proj`), DASHBOARD_ORCA_BIN: path.join(tmp, 'no-orca'), DASHBOARD_TMUX_BIN: path.join(tmp, 'no-tmux'), DASHBOARD_HERDR_BIN: path.join(tmp, 'no-herdr'), ...bins, DASHBOARD_RATE_LIMIT_SCALE: '1', FAKE_LOG: fakeLog, FAKE_TMUX_DIR: tmp, FAKE_SCREEN: JSON.stringify(MENU), ...env },
			stdio: 'ignore',
		});
		await waitForServer(origin);
	}
	const setup = async () => {
		for (const dir of [path.join(root, 'pending'), path.join(root, 'pickup'), path.join(root, 'done'), hooks, path.join(tmp, `${name}-proj`, 'p1'), path.join(tmp, `${name}-base`)]) mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(tmp, `${name}-proj`, 'p1', `${SESSION}.jsonl`), '{}\n');
		writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, ...registryEntry } }, workers: [] });
		await start();
	};
	return { start, setup, key, screen, presses, post, root, stop: () => child?.kill() };
}

const fake = (file: string) => path.join(dashboardDir, 'packages', 'test-support', file);

describe('keys through tmux', () => {
	const server = serverOf('tmux', { tmux: { target: '%7', socket: '/tmp/tmux-501/default' } }, { DASHBOARD_TMUX_BIN: fake('fake-tmux.ts') });
	beforeAll(server.setup);
	afterAll(server.stop);
	const lastPress = () => server.presses().at(-1)?.slice(-4);

	test('GET /api/chat/screen gives the lines and an id that stays while only a timer line ticks', async () => {
		const first = await server.screen();
		assert.deepEqual(first.lines, MENU);
		assert.match(first.id ?? '', /^[0-9a-f]{16}$/);
		await server.start({ FAKE_SCREEN: JSON.stringify([...MENU, '✻ Thinking… (12s · esc to interrupt)']) });
		const withTimer = await server.screen();
		await server.start({ FAKE_SCREEN: JSON.stringify([...MENU, '✻ Thinking… (13s · esc to interrupt)']) });
		assert.equal((await server.screen()).id, withTimer.id);
		await server.start({ FAKE_SCREEN: JSON.stringify(['Do you want to proceed?', '  1. Yes', '❯ 2. No']) });
		assert.notEqual((await server.screen()).id, first.id);
		await server.start();
		assert.equal((await server.screen()).id, first.id);
	});

	test('a key with the id of the screen shown is pressed with its constant name', async () => {
		const { id } = await server.screen();
		assert.deepEqual(server.presses(), [], 'reading the screen presses nothing');
		const [status, body] = await server.key({ key: 'down', screen: id });
		assert.deepEqual([status, body.sent, body.key], [200, true, 'down']);
		assert.deepEqual(lastPress(), ['send-keys', '-t', '%7', 'Down']);
		await sleep(KEY_GAP_MS);
		assert.equal((await server.key({ key: '2', screen: id }))[0], 200);
		assert.deepEqual(server.presses().at(-1)?.slice(-3), ['-l', '--', '2']);
		const traced = readTraceEvents(server.root).filter((event) => event.action === 'chat.key');
		assert.match(traced.at(0)?.detail ?? '', new RegExp(`^down screen ${id?.slice(0, 8)}`));
	});

	test('a key with an old id gets 409 with the new screen and presses nothing', async () => {
		await sleep(KEY_GAP_MS);
		const before = server.presses().length;
		const [status, body] = await server.key({ key: 'enter', screen: '0123456789abcdef' });
		assert.equal(status, 409);
		assert.deepEqual(body.lines, MENU);
		assert.equal(body.id, (await server.screen()).id);
		assert.match(body.error ?? '', /screen changed/);
		assert.equal(server.presses().length, before);
	});

	test('a key with no screen id is refused, except Stop and Esc', async () => {
		await sleep(KEY_GAP_MS);
		const before = server.presses().length;
		for (const key of ['up', 'down', 'left', 'right', 'space', 'tab', 'enter', '1', '9']) {
			assert.equal((await server.key({ key }))[0], 400, key);
			await sleep(10);
		}
		assert.equal((await server.key({ key: 'up', screen: 42 }))[0], 400, 'the id is a string');
		assert.equal(server.presses().length, before);
		assert.equal((await server.key({ key: 'escape' }))[0], 200, 'Esc needs no screen');
		await sleep(KEY_GAP_MS);
		assert.equal((await server.key({ key: 'interrupt' }))[0], 200, 'Stop needs no screen');
		assert.deepEqual(lastPress(), ['send-keys', '-t', '%7', 'C-c']);
		await sleep(STOP_GAP_MS);
	});

	test('Shift+Tab, 0, other Ctrl keys, free text and the wrong types are 400 and press nothing', async () => {
		const { id } = await server.screen();
		const before = server.presses().length;
		for (const key of ['shift+tab', 'btab', 'S-Tab', '0', '10', 'ctrl+d', 'C-d', 'y', 'rm -rf', '1\n', '__proto__', 'toString', '', 'UP', 1, null, ['up'], { up: 1 }]) {
			const [status] = await server.key({ key, screen: id });
			assert.equal(status, 400, JSON.stringify(key));
			await sleep(5);
		}
		assert.equal((await server.key({ screen: id }))[0], 400);
		assert.equal(server.presses().length, before);
	});

	test('a request from another origin is refused before anything else', async () => {
		const res = await server.post({ plan: 'tera', key: 'interrupt' }, { origin: 'http://evil.example' });
		assert.equal(res.status, 403);
	});

	test('one key per 150 ms per main session: the next one in the gap is 429 and presses nothing', async () => {
		await server.start();
		const { id } = await server.screen();
		// The gap cannot be widened (DASHBOARD_RATE_LIMIT_SCALE tops out at 1) and a request can outlast it on a busy machine, so the three keys are sent
		// in the same tick: the gap between them is the server's own, and exactly one is accepted. Esc is a key too.
		await sleep(KEY_GAP_MS);
		const before = server.presses().length;
		const replies = await Promise.all([server.key({ key: 'up', screen: id }), server.key({ key: 'down', screen: id }), server.key({ key: 'escape' })]);
		assert.deepEqual(replies.map((reply) => reply[0]).sort(), [200, 429, 429]);
		assert.equal(server.presses().length, before + 1, 'only the accepted key pressed anything');
		await sleep(KEY_GAP_MS);
		assert.equal((await server.key({ key: 'down', screen: id }))[0], 200);
	}, 30_000);

	test('Stop at most once per 1.5 s: a second Stop is 429, a key after Stop is fine once its own gap passed', async () => {
		await server.start();
		assert.equal((await server.key({ key: 'interrupt' }))[0], 200);
		await sleep(KEY_GAP_MS);
		const before = server.presses().length;
		assert.equal((await server.key({ key: 'interrupt' }))[0], 429, 'a second Ctrl-C quits an idle session');
		assert.equal(server.presses().length, before);
		await sleep(KEY_GAP_MS);
		assert.equal((await server.key({ key: 'escape' }))[0], 200);
		await sleep(STOP_GAP_MS);
		assert.equal((await server.key({ key: 'interrupt' }))[0], 200);
	});
});

describe('keys through herdr', () => {
	const server = serverOf('herdr', { herdr: { pane: 'w7:p8' } }, { DASHBOARD_HERDR_BIN: fake('fake-herdr.ts') });
	beforeAll(server.setup);
	afterAll(server.stop);

	test('a matching screen id presses the herdr key name, a stale one presses nothing', async () => {
		const { id } = await server.screen();
		assert.equal((await server.key({ key: 'tab', screen: id }))[0], 200);
		assert.deepEqual(server.presses().at(-1)?.slice(1), ['pane', 'send-keys', 'w7:p8', 'tab']);
		await sleep(KEY_GAP_MS);
		const before = server.presses().length;
		assert.equal((await server.key({ key: 'space', screen: 'ffffffffffffffff' }))[0], 409);
		assert.equal(server.presses().length, before);
	});
});
