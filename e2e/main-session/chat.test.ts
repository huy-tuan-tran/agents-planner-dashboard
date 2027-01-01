// Main session chat: the transcript is read, a message is typed into the registered terminal and
// confirmed from the transcript, and none of it can be steered by the request.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { fileURLToPath } from 'node:url';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import type { DeliveryReply, ErrorReply, FakeCall } from '@agent-planner/test-support/payloads.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import WebSocket from 'ws';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import type { ChatPush, ChatReply } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-chat-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SESSION = 'abcdef12-1111-2222-3333-444444444444';
const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
const root = path.join(tmp, 'root');
const hooks = path.join(tmp, 'hooks');
const projects = path.join(tmp, 'proj');
const fakeLog = path.join(tmp, 'orca.log');
const transcript = path.join(projects, 'p1', `${SESSION}.jsonl`);
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
let child: ChildProcess | undefined;

const line = (type: string, content: unknown, uuid: string) => `${JSON.stringify({ type, uuid, timestamp: new Date().toISOString(), message: { role: type, content } })}\n`;
const sends = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send') : []);
const post = (route: string, body: unknown, extra: Record<string, string> = {}) => fetch(`${origin}${route}`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
const chat = async (query = '') => jsonBody<ChatReply>(await fetch(`${origin}/api/chat?plan=tera${query}`));
const highestRev = (reply: ChatReply) => Math.max(0, ...reply.rows.map((row) => row.rev));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function start(env: Record<string, string> = {}) {
	child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_ORCA_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts'), DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_HANDLE: HANDLE, FAKE_TRANSCRIPT: transcript, ...env },
		stdio: 'ignore',
	});
	await waitForServer(origin);
}
const restart = async (env: Record<string, string> = {}) => {
	child?.kill();
	await sleep(300);
	rmSync(fakeLog, { force: true });
	await start(env);
};

beforeAll(async () => {
	for (const dir of [path.join(root, 'pending'), path.join(root, 'pickup'), path.join(root, 'done'), hooks, path.join(projects, 'p1'), path.join(tmp, 'base')]) mkdirSync(dir, { recursive: true });
	writeFileSync(transcript, line('user', 'first prompt', 'u1') + line('assistant', [{ type: 'text', text: 'first answer' }], 'a1'));
	writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, terminal: HANDLE } }, workers: [] });
	await start();
});
afterAll(() => child?.kill());

const RULE = '─'.repeat(40);
const DIALOG = ['Do you want to proceed?', '❯ 1. Yes', '  2. No'];

describe('GET /api/chat', () => {
	test('returns the conversation as rows, then only what is new for a page that already has it', async () => {
		const first = await chat();
		assert.deepEqual([first.session, first.state, first.enabled, first.reset], [SESSION.slice(0, 8), 'alive', true, true]);
		assert.deepEqual(first.rows.map((row) => [row.id, row.kind, row.kind === 'text' ? row.text : '']), [['u1', 'text', 'first prompt'], ['a1', 'text', 'first answer']]);
		const same = await chat(`&since=${highestRev(first)}&epoch=${first.epoch}`);
		assert.deepEqual([same.reset, same.rows.length], [false, 0]);
		appendFileSync(transcript, line('assistant', [{ type: 'text', text: 'second answer' }], 'a2'));
		const next = await chat(`&since=${highestRev(first)}&epoch=${first.epoch}`);
		assert.deepEqual(next.rows.map((row) => row.id), ['a2']);
		assert.equal((await chat('&since=999&epoch=stale')).reset, true, 'a page from before a restart or a takeover is told to start over');
		assert.equal((await fetch(`${origin}/api/chat?plan=ghost`)).status, 404);
	});

	test('a tool result updates its call row with a new rev, found by since=', async () => {
		const all = await chat();
		appendFileSync(transcript, line('assistant', [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }], 'a3'));
		const call = await chat(`&since=${highestRev(all)}&epoch=${all.epoch}`);
		assert.deepEqual(call.rows.map((row) => [row.id, row.kind]), [['toolu_1', 'tool']]);
		appendFileSync(transcript, line('user', [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'a.txt' }], 'u3'));
		const result = await chat(`&since=${highestRev(call)}&epoch=${call.epoch}`);
		const tool = defined(result.rows.find((row) => row.id === 'toolu_1'), 'the updated tool row');
		assert.ok(tool.kind === 'tool' && tool.done && tool.output === 'a.txt' && tool.rev > highestRev(call), 'the result updates its call row');
	});

	test('a message from another session shows as a peer-message row; other meta records do not', async () => {
		const before = await chat();
		const meta = (uuid: string, content: string) => `${JSON.stringify({ type: 'user', isMeta: true, uuid, timestamp: new Date().toISOString(), message: { role: 'user', content } })}\n`;
		appendFileSync(transcript, meta('m1', 'Base directory for this skill: /work/skill') + meta('m2', 'Another Claude session sent a message:\n<agent-message from="peer">please check task 3</agent-message>'));
		const after = await chat(`&since=${highestRev(before)}&epoch=${before.epoch}`);
		assert.deepEqual(after.rows.map((row) => [row.id, row.kind, row.kind === 'status' ? row.status : '', row.kind === 'status' ? row.text : '']), [['m2', 'status', 'peer-message', '<agent-message from="peer">please check task 3</agent-message>']]);
	});

	test('the cache is keyed by session: another main session has its own epoch, and coming back finds the first one again', async () => {
		const first = await chat();
		const other = 'fedcba98-1111-2222-3333-444444444444';
		writeFileSync(path.join(projects, 'p1', `${other}.jsonl`), line('user', 'other session prompt', 'o1'));
		writeTestRegistry(hooks, { plans: { tera: { sessionId: other, terminal: HANDLE } }, workers: [] });
		try {
			const switched = await chat(`&since=${highestRev(first)}&epoch=${first.epoch}`);
			assert.equal(switched.reset, true, 'a takeover tells the page to start over');
			assert.notEqual(switched.epoch, first.epoch);
			assert.deepEqual(switched.rows.map((row) => row.id), ['o1']);
		} finally {
			writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, terminal: HANDLE } }, workers: [] });
		}
		const back = await chat(`&since=${highestRev(first)}&epoch=${first.epoch}`);
		assert.deepEqual([back.reset, back.epoch, back.rows.length], [false, first.epoch, 0], 'the first session is still cached in this server run');
	});

	test('new transcript lines are pushed as SSE event: chat with the plan, the short session and the epoch', async () => {
		const { epoch } = await chat();
		const controller = new AbortController();
		const response = await fetch(`${origin}/events?plan=tera`, { signal: controller.signal });
		const reader = defined(response.body, 'the event stream').getReader();
		const decoder = new TextDecoder();
		let received = '';
		const pushed = (async () => {
			while (!/event: chat\ndata: .*\n\n/.test(received)) {
				const { value, done } = await reader.read();
				if (done) break;
				received += decoder.decode(value, { stream: true });
			}
		})();
		try {
			await sleep(200);
			appendFileSync(transcript, line('assistant', [{ type: 'text', text: 'pushed answer' }], 'a4'));
			await Promise.race([pushed, sleep(5000)]);
		} finally {
			controller.abort();
		}
		const frame = captured(/event: chat\ndata: (.*)\n\n/, received, 1);
		assert.deepEqual(parseJson<ChatPush>(frame), { type: 'chat', plan: 'tera', session: SESSION.slice(0, 8), epoch });
	});

	test('the same push reaches a WebSocket page as a chat frame', async () => {
		const { epoch } = await chat();
		const frames: string[] = [];
		const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?plan=tera`, { headers: { origin } });
		socket.on('message', (data) => frames.push(data.toString()));
		await new Promise((resolve, reject) => {
			socket.on('open', resolve);
			socket.on('error', reject);
		});
		try {
			await waitFor(() => frames.length > 0, 'the snapshot');
			appendFileSync(transcript, line('assistant', [{ type: 'text', text: 'pushed over ws' }], 'a5'));
			const frame = await waitFor(() => frames.find((text) => text.includes('"type":"chat"')), 'the chat frame');
			assert.deepEqual(parseJson<ChatPush>(frame), { type: 'chat', plan: 'tera', session: SESSION.slice(0, 8), epoch });
		} finally {
			socket.terminate();
		}
	});
});

describe('POST /api/chat/send', () => {
	test('refused for an unknown plan, empty or non-string text: nothing typed (the POST guard itself is covered for every route in hardening.test.ts)', async () => {
		assert.equal((await post('/api/chat/send', { plan: 'ghost', text: 'hi' })).status, 400);
		assert.equal((await post('/api/chat/send', { plan: 'tera', text: '   ' })).status, 400);
		assert.equal((await post('/api/chat/send', { plan: 'tera', text: 42 })).status, 400);
		assert.deepEqual(sends(), []);
	});

	test('a message is typed into the registered terminal, confirmed from the transcript, traced and shown', async () => {
		const res = await post('/api/chat/send', { plan: 'tera', text: 'please\nlook at\tthis\u0007 now', terminal: 'term_00000000-0000-0000-0000-000000000000' });
		assert.equal(res.status, 200);
		const sentBody = await jsonBody<{ id?: string }>(res);
		assert.match(sentBody.id ?? '', /^m_[0-9a-z]+$/, 'the message got a ledger id');
		assert.deepEqual({ ...sentBody, id: undefined }, { sent: true, id: undefined, via: 'orca', submitted: true, state: 'submitted', verifiedBy: 'transcript', enterRepeated: false });
		const typed = (...rest: string[]) => ['terminal', 'send', '--terminal', HANDLE, ...rest, '--json'];
		assert.deepEqual(sends(), [typed('--text', 'please'), typed('--text', '\\'), typed('--enter'), typed('--text', 'look at this now'), typed('--enter')], 'the lines are typed with a backslash and Enter between them, control characters dropped; the request cannot pick the terminal');
		const events = readTraceEvents(root).filter((event) => event.action === 'chat.send');
		assert.equal(events.length, 1);
		assert.deepEqual([events[0]?.actor, events[0]?.trace], ['user', 'tr_chat']);
		assert.match(events[0]?.detail ?? '', /"please\nlook at this now" \(submitted\)/);
		assert.ok((await chat()).rows.some((row) => row.kind === 'text' && row.role === 'user' && row.text === 'please\nlook at this now'), 'it shows up in the conversation, its lines kept');
	});

	test('a trailing backslash (a typo next to Enter) is not typed, so the message is submitted', async () => {
		await afterGap(2000); // the chat send rate limit
		const before = sends().length;
		const res = await post('/api/chat/send', { plan: 'tera', text: 'update status\\' });
		assert.equal(res.status, 200);
		assert.deepEqual(sends().slice(before), [['terminal', 'send', '--terminal', HANDLE, '--text', 'update status', '--enter', '--json']]);
		assert.equal((await post('/api/chat/send', { plan: 'tera', text: ' \\ ' })).status, 400, 'only backslashes is an empty message');
	});

	test('rate limited; not alive is refused; very long text is cut', async () => {
		await afterGap(2000); // the chat send rate limit
		// Two at once: the second is inside the gap however slow the terminal is, and both passed the screen check before either was counted.
		const pair = await Promise.all(['again', 'again'].map((text) => post('/api/chat/send', { plan: 'tera', text })));
		assert.deepEqual(pair.map((one) => one.status).sort(), [200, 429]);
		await afterGap(2000); // the chat send rate limit
		const long = await post('/api/chat/send', { plan: 'tera', text: 'x'.repeat(9000) });
		assert.equal(long.status, 200);
		assert.equal(sends()?.at(-1)?.[5]?.length, 4000);
		const old = new Date(Date.now() - 60 * 60 * 1000);
		utimesSync(transcript, old, old);
		const before = sends().length;
		await afterGap(2000); // the chat send rate limit
		const stale = await post('/api/chat/send', { plan: 'tera', text: 'hello?' });
		assert.equal(stale.status, 409);
		assert.match((await jsonBody<ErrorReply>(stale)).error ?? '', /not alive/);
		assert.equal(sends().length, before);
		const now = new Date();
		utimesSync(transcript, now, now);
	});

	test('a registration whose terminal another session started in reads stale, and nothing is typed or pressed there', async () => {
		const other = 'abcdef12-1111-2222-3333-999999999999';
		writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, terminal: HANDLE, displacedBy: other, displacedAt: new Date().toISOString() } }, workers: [] });
		try {
			assert.equal((await chat()).state, 'stale', 'the page offers resume or take over, not the chat box');
			const before = sends().length;
			await afterGap(2000); // the chat send rate limit
			const send = await post('/api/chat/send', { plan: 'tera', text: '/model' });
			assert.equal(send.status, 409);
			assert.match((await jsonBody<ErrorReply>(send)).error ?? '', /the registered session no longer runs in that terminal/);
			const key = await post('/api/chat/key', { plan: 'tera', key: 'interrupt' });
			assert.equal(key.status, 409);
			assert.match((await jsonBody<ErrorReply>(key)).error ?? '', /no longer runs in that terminal/);
			assert.equal(sends().length, before, 'no keys typed');
		} finally {
			writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, terminal: HANDLE } }, workers: [] });
		}
	});

	test('over a question, a permission prompt or unsent text nothing is typed or recorded, and the answer says why', async () => {
		for (const [screen, why] of [[DIALOG, /question or a permission prompt/], [['⏺ Done.', RULE, '❯ rm -rf the', RULE], /unsent text/]] as const) {
			await restart({ FAKE_SCREEN: JSON.stringify(screen) });
			const before = sends().length;
			const res = await post('/api/chat/send', { plan: 'tera', text: 'are you there' });
			assert.equal(res.status, 409);
			const body = await jsonBody<ErrorReply & { id?: string }>(res);
			assert.match(body.error ?? '', why);
			assert.equal(body.id, undefined);
			assert.equal(sends().length, before);
		}
	});

	test('when the text never reaches the transcript and a prompt opened under it, no second Enter is pressed and the answer shows the screen', async () => {
		const screen = path.join(tmp, 'screen.json');
		const opened = path.join(tmp, 'screen-on-type.json');
		writeFileSync(screen, JSON.stringify(['⏺ Done.', RULE, '❯ ', RULE]));
		writeFileSync(opened, JSON.stringify(DIALOG));
		// A two-line message: the fake opens its on-type screen only for text typed without Enter, which a first line is.
		await restart({ FAKE_MODE: 'never', FAKE_SCREEN_FILE: screen, FAKE_SCREEN_ON_TYPE: opened });
		const res = await post('/api/chat/send', { plan: 'tera', text: 'are you\nthere' });
		assert.equal(res.status, 200);
		const body = await jsonBody<DeliveryReply>(res);
		assert.deepEqual([body.submitted, body.state, body.verifiedBy, body.enterRepeated], [false, 'waiting-on-prompt', 'terminal', false]);
		assert.deepEqual(body.screenTail, DIALOG);
	});
});

describe('POST /api/chat/key and GET /api/chat/screen', () => {
	test('only the listed keys exist; anything else is refused; the screen is read-only', async () => {
		await restart();
		assert.equal((await post('/api/chat/key', { plan: 'tera', key: 'rm -rf' })).status, 400);
		assert.equal((await post('/api/chat/key', { plan: 'tera', key: '__proto__' })).status, 400);
		assert.equal((await post('/api/chat/key', { plan: 'tera', key: 'interrupt' }, { origin: 'http://evil.example' })).status, 403);
		assert.deepEqual(sends(), []);
		assert.equal((await post('/api/chat/key', { plan: 'tera', key: 'interrupt' })).status, 200);
		assert.deepEqual(sends(), [['terminal', 'send', '--terminal', HANDLE, '--interrupt', '--json']]);
		await restart({ FAKE_SCREEN: JSON.stringify(['line one', 'line two']) });
		const screen = await jsonBody<{ lines: string[]; id: string }>(await fetch(`${origin}/api/chat/screen?plan=tera`));
		assert.deepEqual(screen.lines, ['line one', 'line two']);
		assert.match(screen.id, /^[0-9a-f]{16}$/);
		assert.deepEqual(sends(), [], 'reading the screen types nothing');
	});

	test('DASHBOARD_CHAT=off removes sending, keys and the screen but not reading', async () => {
		await restart({ DASHBOARD_CHAT: 'off' });
		assert.equal((await post('/api/chat/send', { plan: 'tera', text: 'hi' })).status, 404);
		assert.equal((await post('/api/chat/key', { plan: 'tera', key: 'escape' })).status, 404);
		assert.equal((await fetch(`${origin}/api/chat/screen?plan=tera`)).status, 404);
		const read = await chat();
		assert.equal(read.enabled, false);
		assert.ok(read.rows.length > 0);
		assert.deepEqual(sends(), []);
	});
});
