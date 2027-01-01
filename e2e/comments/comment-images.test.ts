// Screenshots on comments: the upload route and its guards, content sniffing, claiming uploads into a comment, the
// read-only route, and what the main session gets to see.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { PayloadItem, StatePayload } from '../../apps/server/src/types.ts';
import type { UploadReply } from '@agent-planner/test-support/payloads.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-comment-images-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);

describe('the server', async () => {
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const root = path.join(tmp, 'root');
	let child: ChildProcess | undefined;
	const state = async () => jsonBody<StatePayload>(await fetch(`${origin}/api/state`));
	const upload = (bytes: Uint8Array<ArrayBuffer>, type = 'image/png', extra: Record<string, string> = {}, plan = 'tera') => fetch(`${origin}/api/comment-images?plan=${plan}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': type, ...extra }, body: bytes });
	const comment = (body: Record<string, unknown>) => fetch(`${origin}/api/comments`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'tera', doc: 'notes.md', block: 0, quote: '', ...body }) });
	beforeAll(async () => {
		for (const dir of ['pending', 'pickup', 'done', 'reports', 'docs']) mkdirSync(path.join(root, dir), { recursive: true });
		mkdirSync(path.join(tmp, 'hk'), { recursive: true });
		writeFileSync(path.join(root, 'docs', 'notes.md'), '# Notes\n\ntext\n');
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, 's.db'), DASHBOARD_COMMENTS_PATH: path.join(root, 'comments.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: path.join(tmp, 'hk') }, stdio: 'ignore' });
		await waitForServer(origin);
	});
	afterAll(() => child?.kill());

	test('the upload route has every POST guard, takes only real images, and bounds the size', async () => {
		assert.equal((await upload(PNG, 'image/png', { origin: 'http://evil.example' })).status, 403);
		const noHeader = await fetch(`${origin}/api/comment-images?plan=tera`, { method: 'POST', headers: { origin, 'content-type': 'image/png' }, body: PNG });
		assert.equal(noHeader.status, 403);
		assert.equal((await upload(PNG, 'text/plain')).status, 415);
		assert.equal((await upload(PNG, 'image/svg+xml')).status, 415);
		assert.equal((await upload(Buffer.from('<svg onload=alert(1)>'), 'image/png')).status, 415, 'a png label on other bytes');
		assert.equal((await upload(PNG, 'image/png', {}, 'ghost')).status, 400);
		assert.equal((await fetch(`${origin}/api/comment-images?plan=tera`, { method: 'PUT', headers: { origin, 'x-dashboard': '1', 'content-type': 'image/png' }, body: PNG })).status, 405);
		const big = await upload(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]));
		assert.equal(big.status, 413);
		const ok = await upload(PNG);
		assert.equal(ok.status, 201);
		assert.match((await jsonBody<UploadReply>(ok)).id, /^u_[a-z0-9]{16}$/);
	});

	test('a comment claims its screenshots; they are served; image-only is allowed; bad ids, reuse and empty are refused', async () => {
		const first = (await jsonBody<UploadReply>(await upload(PNG))).id;
		const second = (await jsonBody<UploadReply>(await upload(JPG, 'image/jpeg'))).id;
		const made = await comment({ text: 'look at this', images: [first, second] });
		assert.equal(made.status, 201);
		const saved = defined((await state()).comments.find((entry) => entry.text === 'look at this'), 'the saved comment');
		assert.deepEqual(saved.images, ['1.png', '2.jpg']);
		const served = await fetch(`${origin}/api/comment-images/tera/${saved.id}/1.png`);
		assert.deepEqual([served.status, served.headers.get('content-type'), served.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
		assert.deepEqual(Buffer.from(await served.arrayBuffer()), PNG);
		for (const route of [`tera/${saved.id}/..%2F1.png`, `tera/${saved.id}/1.svg`, 'tera/c_nope123456/1.png', `ghost/${saved.id}/1.png`, `tera/${saved.id}`]) assert.equal((await fetch(`${origin}/api/comment-images/${route}`)).status, 404, route);
		assert.equal((await fetch(`${origin}/api/comment-images/tera/${saved.id}/1.png`, { headers: { origin: 'http://evil.example' } })).status, 403);
		assert.equal((await comment({ text: 'again', images: [first] })).status, 400, 'an upload is used once');
		assert.equal((await comment({ text: 'x', images: ['u_notuploaded0000'] })).status, 400);
		assert.equal((await comment({ text: 'x', images: 'nope' })).status, 400);
		assert.equal((await comment({ text: '' })).status, 400, 'no text and no image');
		const lone = (await jsonBody<UploadReply>(await upload(PNG))).id;
		assert.equal((await comment({ text: '', images: [lone] })).status, 201, 'a screenshot alone is a comment');
		const files = [];
		for (let n = 0; n < 5; n += 1) files.push((await jsonBody<UploadReply>(await upload(PNG))).id);
		assert.equal((await comment({ text: 'five', images: files })).status, 400, 'at most 4');
	});

	test('the main session can find them: the comments CLI lists real files, and a batch item names them', async () => {
		const id = (await jsonBody<UploadReply>(await upload(PNG))).id;
		assert.equal((await comment({ text: 'with a shot', images: [id] })).status, 201);
		let batch: PayloadItem | undefined;
		for (let attempt = 0; attempt < 40 && !batch; attempt += 1) {
			batch = (await state()).pending.find((item) => item.kind === 'comments' && /Screenshot: `[^`]+comment-images\/c_[a-z0-9]+\/1\.png`/.test(item.body));
			if (!batch) await new Promise((resolve) => setTimeout(resolve, 100));
		}
		assert.ok(batch, 'the batch body has the screenshot path');
		const { spawnSync } = await import('node:child_process');
		const listed = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'comments.ts'), 'list'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: path.join(root, 'comments.jsonl') } });
		const line = /screenshot: (\S+)/.exec(listed.stdout)?.[1];
		assert.ok(line && existsSync(line), 'a listed screenshot is a real file the main session can read');
		assert.equal(readFileSync(line).subarray(0, 4).toString('latin1'), '\x89PNG');
	});
});
