// Image attachments on review items: the read-only GET route and `pending.ts --attach`. The pure helpers are in
// packages/core/test/review-items/attachments.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { ATTACH_MAX_BYTES, listAttachments } from '@agent-planner/core/storage/attachments.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import type { ChildProcess } from 'node:child_process';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-attach-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ITEM = '20260101-question-attach-me';

describe('GET /api/attachments', async () => {
	const root = mkdtempSync(path.join(tmp, 'srv-root-'));
	const port = await freePort();
	const base = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;

	beforeAll(async () => {
		for (const dir of ['pending', 'pickup', 'done']) mkdirSync(path.join(root, dir));
		mkdirSync(path.join(root, 'attachments', ITEM), { recursive: true });
		writeFileSync(path.join(root, 'attachments', ITEM, 'before-old.png'), PNG);
		writeFileSync(path.join(root, 'attachments', ITEM, 'after-new.png'), PNG);
		writeFileSync(path.join(root, 'attachments', ITEM, 'huge.png'), Buffer.alloc(ATTACH_MAX_BYTES + 10));
		writeFileSync(path.join(root, 'attachments', ITEM, 'vector.svg'), '<svg onload="alert(1)"/>');
		writeFileSync(path.join(tmp, 'outside.png'), PNG);
		symlinkSync(path.join(tmp, 'outside.png'), path.join(root, 'attachments', ITEM, 'sneaky.png'));
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(root, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(root, 'c.jsonl'), DASHBOARD_PLANS_BASE: mkdtempSync(path.join(tmp, 'srv-base-')) },
			stdio: 'ignore',
		});
		await waitForServer(base, { ready: async (res) => Boolean((await jsonBody<StatePayload>(res)).attachments[ITEM]) }); // the attachments are listed on a poll
	});

	afterAll(() => child?.kill());

	test('the payload lists only valid images, labelled and ordered; the page works with none', async () => {
		const state = await jsonBody<StatePayload>(await fetch(`${base}/api/state`));
		assert.deepEqual(state.attachments[ITEM]?.map((file) => [file.name, file.label]), [['before-old.png', 'before: old'], ['after-new.png', 'after: new']]);
		assert.deepEqual(Object.keys(state.attachments), [ITEM]);
	});

	test('a good image is served with its type and the same security headers', async () => {
		const res = await fetch(`${base}/api/attachments/tera/${ITEM}/before-old.png`);
		assert.equal(res.status, 200);
		assert.equal(res.headers.get('content-type'), 'image/png');
		assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
		assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
		assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
		assert.equal((await fetch(`${base}/api/attachments/tera/${ITEM}/before-old.png`, { method: 'HEAD' })).status, 200);
	});

	test('traversal, wrong types, oversize, symlinks, unknown plan/item, extra segments, foreign origin, writes: all refused', async () => {
		const get = async (p: string, init?: RequestInit) => (await fetch(`${base}/api/attachments/${p}`, init)).status;
		assert.equal(await get(`tera/${ITEM}/..%2F..%2Fc.jsonl`), 404);
		assert.equal(await get(`tera/..%2F${ITEM}/before-old.png`), 404);
		assert.equal(await get(`tera/${ITEM}/vector.svg`), 404);
		assert.equal(await get(`tera/${ITEM}/huge.png`), 413);
		assert.equal(await get(`tera/${ITEM}/sneaky.png`), 404);
		assert.equal(await get(`ghost/${ITEM}/before-old.png`), 404);
		assert.equal(await get(`tera/20260101-question-nope/before-old.png`), 404);
		assert.equal(await get(`tera/${ITEM}/before-old.png/more`), 404);
		assert.equal(await get(`tera/${ITEM}/before-old.png`, { headers: { origin: 'http://evil.example' } }), 403);
		assert.equal(await get(`tera/${ITEM}/before-old.png`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), 405);
		assert.equal(await get(`tera/${ITEM}/before-old.png`, { method: 'PUT', body: 'x' }), 405);
	});
});

describe('pending.ts add: images written in the body', () => {
	const root = mkdtempSync(path.join(tmp, 'cli-root-'));
	const src = mkdtempSync(path.join(tmp, 'cli-src-'));
	for (const name of ['before-a.png', 'after-a.png', 'note.txt', 'bad name.png']) writeFileSync(path.join(src, name), PNG);
	writeFileSync(path.join(src, 'huge.png'), Buffer.alloc(ATTACH_MAX_BYTES + 1));
	const add = (body: string, ...extra: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), 'add', 'question', 'With pictures', '--body', `${QUESTION_BODY}\n${body}`, '--trace', 'new', ...extra], { encoding: 'utf8', cwd: src, env: { ...process.env, DASHBOARD_ROOT: root, CLAUDE_CODE_SESSION_ID: 's' } });
	const stored = (id: string) => readFileSync(path.join(root, 'pending', `${id}.md`), 'utf8');

	test('an absolute or relative path in the body is copied into attachments/<item id>/ and the line is rewritten', () => {
		const result = add(`text\n\n![Before](${path.join(src, 'before-a.png')})\n\n  ![](after-a.png)\n`);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /2 image\(s\) embedded/);
		const id = defined(result.stdout.trim().split(/\s+/)[1], 'the new item id');
		assert.deepEqual(listAttachments(path.join(root, 'attachments'))?.[id]?.map((file) => file.name), ['before-a.png', 'after-a.png']);
		assert.match(stored(id), /\n!\[Before\]\(attachments\/before-a\.png\)\n/);
		assert.match(stored(id), /\n {2}!\[after: a\]\(attachments\/after-a\.png\)\n/, 'a relative path resolves against the current directory (the body file folder with --body-file); an empty caption becomes the file name label');
	});

	test('bad images are refused before any item is created: wrong type, missing, too big, a bare attachments/ name', () => {
		const before = readdirSync(path.join(root, 'pending')).length;
		for (const [line, why] of [['note.txt', /cannot embed/], ['missing.png', /cannot embed/], ['huge.png', /cannot embed/], ['attachments/never-copied.png', /is not in this item's attachments/]] as const) {
			const result = add(`![x](${line})`);
			assert.equal(result.status, 2, line);
			assert.match(result.stderr, why);
		}
		assert.equal(readdirSync(path.join(root, 'pending')).length, before, 'no item was created');
	});

	test('a file name with spaces is written to a safe name, two files with one name stay apart, and a repeated path is copied once', () => {
		const other = mkdtempSync(path.join(tmp, 'cli-other-'));
		writeFileSync(path.join(other, 'before-a.png'), Buffer.concat([PNG, Buffer.from('x')]));
		const result = add(`![a](${path.join(src, 'bad name.png')})\n\n![b](${path.join(src, 'before-a.png')})\n\n![c](${path.join(other, 'before-a.png')})\n\n![d](${path.join(src, 'before-a.png')})\n`);
		assert.equal(result.status, 0, result.stderr);
		const id = defined(result.stdout.trim().split(/\s+/)[1], 'the new item id');
		assert.deepEqual(listAttachments(path.join(root, 'attachments'))?.[id]?.map((file) => file.name).sort(), ['bad-name.png', 'before-a-2.png', 'before-a.png']);
		assert.match(stored(id), /!\[d\]\(attachments\/before-a\.png\)/);
	});

	test('images inside a code fence, and http: images, are left as text', () => {
		const result = add('```\n![x](missing.png)\n```\n\n![remote](https://example.com/a.png)\n');
		assert.equal(result.status, 0, result.stderr);
		assert.match(stored(defined(result.stdout.trim().split(/\s+/)[1], 'the new item id')), /!\[x\]\(missing\.png\)[\s\S]*!\[remote\]\(https:\/\/example\.com\/a\.png\)/);
	});

	test('up to 60 images per item, 40 MB together: more of either is refused before anything is created', () => {
		const line = (name: string) => `![](${path.join(src, name)})`;
		const many = [];
		for (let n = 0; n < 61; n += 1) {
			writeFileSync(path.join(src, `shot-${String(n).padStart(2, '0')}.png`), PNG);
			many.push(line(`shot-${String(n).padStart(2, '0')}.png`));
		}
		const tooMany = add(many.join('\n\n'));
		assert.equal(tooMany.status, 2);
		assert.match(tooMany.stderr, /too many images \(max 60/);
		const ok = add(many.slice(0, 60).join('\n\n'));
		assert.equal(ok.status, 0, ok.stderr);
		assert.equal(listAttachments(path.join(root, 'attachments'))[defined(ok.stdout.trim().split(/\s+/)[1], 'the new item id')]?.length, 60);
		const big = [];
		for (let n = 0; n < 9; n += 1) {
			writeFileSync(path.join(src, `big-${n}.png`), Buffer.alloc(ATTACH_MAX_BYTES - 10));
			big.push(line(`big-${n}.png`));
		}
		const heavy = add(big.join('\n\n'));
		assert.equal(heavy.status, 2);
		assert.match(heavy.stderr, /limit is 40 MB per item/);
	});

	test('--attach and --detach are refused with the body syntax that replaces them (never silently ignored)', () => {
		const before = readdirSync(path.join(root, 'pending')).length;
		for (const flag of ['--attach', '--detach']) {
			const result = add('x', flag, path.join(src, 'before-a.png'));
			assert.equal(result.status, 2);
			assert.match(result.stderr, /were removed: put the image in the body.*!\[caption\]\(\/path\/to\/shot\.png\)/);
		}
		assert.equal(readdirSync(path.join(root, 'pending')).length, before);
	});
});
