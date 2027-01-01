// Images pasted into the Main session chat of a terminal session: POST /api/chat/image stores one under its content hash after a check of its
// bytes, /api/chat/send types one `[image: <path>]` token per image after the text, the row shows the images through the attachments route.
// (The POST guard itself is covered for every route in hardening.test.ts.)
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ErrorReply, FakeCall } from '@agent-planner/test-support/payloads.ts';
import type { ChatReply, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-paste-image-'));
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
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(20)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
let child: ChildProcess | undefined;

const upload = async (bytes: Uint8Array<ArrayBuffer>, type = 'image/png', plan = 'tera') => {
	await afterGap(150); // the upload's own gap per page
	return fetch(`${origin}/api/chat/image?plan=${plan}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': type }, body: bytes });
};
const send = (body: Record<string, unknown>) => fetch(`${origin}/api/chat/send`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'tera', ...body }) });
const typed = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send').map((call) => call[5]) : []);
const stored = async (res: Response) => jsonBody<{ name: string; type: string }>(res);

beforeAll(async () => {
	for (const dir of [path.join(root, 'pending'), path.join(root, 'pickup'), path.join(root, 'done'), hooks, path.join(projects, 'p1'), path.join(tmp, 'base')]) mkdirSync(dir, { recursive: true });
	writeFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'first prompt' } })}\n`);
	writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, terminal: HANDLE } }, workers: [] });
	child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_ORCA_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts'), DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_HANDLE: HANDLE, FAKE_TRANSCRIPT: transcript },
		stdio: 'ignore',
	});
	await waitForServer(origin);
});
afterAll(() => child?.kill());

describe('POST /api/chat/image', () => {
	test('takes png, jpeg, webp and gif by their bytes, names the file by its content hash and keeps it in the data folder', async () => {
		const png = await upload(PNG);
		assert.equal(png.status, 201);
		const { name, type } = await stored(png);
		assert.equal(type, 'image/png');
		assert.equal(name, `${createHash('sha256').update(PNG).digest('hex').slice(0, 32)}.png`);
		assert.ok(existsSync(path.join(root, 'attachments', 'chat-paste', name)), 'stored under the dashboard data folder');
		assert.equal((await stored(await upload(PNG))).name, name, 'the same bytes are one file');
		assert.match((await stored(await upload(GIF, 'image/gif'))).name, /^[0-9a-f]{32}\.gif$/);
		assert.match((await stored(await upload(JPG, 'image/jpeg'))).name, /^[0-9a-f]{32}\.jpg$/);
		const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(16)]);
		assert.match((await stored(await upload(webp, 'image/webp'))).name, /^[0-9a-f]{32}\.webp$/);
	});

	test('refuses what is not an image by its bytes, a type that is not listed, an image over 5 MB and an unknown page', async () => {
		assert.equal((await upload(Buffer.from('<svg onload=alert(1)>'), 'image/png')).status, 415, 'a png label on other bytes');
		assert.equal((await upload(JPG, 'image/png')).status, 415, 'the bytes are not the type the request says');
		assert.equal((await upload(PNG, 'image/svg+xml')).status, 415);
		assert.equal((await upload(PNG, 'text/html')).status, 415);
		assert.equal((await upload(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]))).status, 413);
		assert.equal((await upload(PNG, 'image/png', 'ghost')).status, 400);
		const files = readdirSync(path.join(root, 'attachments', 'chat-paste'));
		assert.ok(files.every((file) => /^[0-9a-f]{32}\.(png|jpg|webp|gif)$/.test(file)), 'only hash names are stored');
	});
});

describe('a send with pasted images', () => {
	test('types the text and one [image: <absolute path>] token per image on one line; the row shows them through the attachments route', async () => {
		await afterGap(2000);
		const one = (await stored(await upload(PNG))).name;
		const two = (await stored(await upload(JPG, 'image/jpeg'))).name;
		const res = await send({ text: 'what is this', pasted: [one, two] });
		assert.equal(res.status, 200);
		const line = defined(typed().at(-1), 'the typed line');
		const folder = path.join(root, 'attachments', 'chat-paste');
		assert.equal(line, `what is this [image: ${path.join(folder, one)}] [image: ${path.join(folder, two)}]`);
		assert.ok(path.isAbsolute(captured(/\[image: ([^\]]+)\]/, line, 1)));
		const chat = await jsonBody<ChatReply>(await fetch(`${origin}/api/chat?plan=tera`));
		const row = defined(chat.rows.find((one) => one.kind === 'text' && one.role === 'user' && one.text === 'what is this'), 'the user row without its tokens');
		assert.deepEqual(row.kind === 'text' ? row.pasted : null, [one, two]);
		const served = await fetch(`${origin}/api/attachments/tera/chat-paste/${one}`);
		assert.equal(served.status, 200);
		assert.equal(served.headers.get('content-type'), 'image/png');
		assert.equal((await fetch(`${origin}/api/attachments/tera/chat-paste/..%2F${one}`)).status, 404);
		assert.equal((await fetch(`${origin}/api/attachments/tera/chat-paste/${'a'.repeat(32)}.png`)).status, 404, 'a name that is not stored');
		const state = await jsonBody<StatePayload>(await fetch(`${origin}/api/state`));
		assert.ok(!JSON.stringify(state.attachments ?? {}).includes('chat-paste'), 'the review items list does not hold the chat images');
	});

	test('names only stored images, at most five, and no command; an images-only message is a message', async () => {
		await afterGap(2000);
		const before = typed().length;
		const one = (await stored(await upload(PNG))).name;
		assert.equal((await send({ text: 'x', pasted: ['/etc/passwd'] })).status, 400);
		assert.equal((await send({ text: 'x', pasted: [`${'b'.repeat(32)}.png`] })).status, 400, 'an image that was never uploaded');
		assert.equal((await send({ text: 'x', pasted: Array(6).fill(one) })).status, 400);
		assert.equal((await send({ text: 'x', pasted: 'nope' })).status, 400);
		assert.equal((await send({ text: '/clear', pasted: [one] })).status, 400);
		assert.equal(typed().length, before, 'nothing was typed');
		const only = await send({ text: '', pasted: [one] });
		assert.equal(only.status, 200);
		assert.match(defined(typed().at(-1), 'the typed line'), /^\[image: \/.*\/chat-paste\/[0-9a-f]{32}\.png\]$/);
		assert.equal((await jsonBody<ErrorReply>(await send({ text: '' }))).error, 'message is empty');
	});
});
