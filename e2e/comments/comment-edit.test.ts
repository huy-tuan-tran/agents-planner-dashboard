// Editing a comment: the log stays append-only (an `edit` record is folded on), only open comments on live items,
// screenshots can be kept, removed and added within the limit, and a waiting comment batch shows the new text.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { userWordsAllow } from '@agent-planner/core/domain/user-words.ts';
import { findUserMessage, ledgerRuntimeFor } from '@agent-planner/core/storage/user-messages.ts';
import type { CommentLogRecord } from '@agent-planner/core/types/comments.ts';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { ErrorReply, UploadReply } from '@agent-planner/test-support/payloads.ts';
import type { PayloadItem, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-comment-edit-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('POST /api/comments/edit', async () => {
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const root = path.join(tmp, 'root');
	let child: ChildProcess | undefined;
	const state = async () => jsonBody<StatePayload>(await fetch(`${origin}/api/state`));
	const post = (route: string, body: Record<string, unknown>, extra: Record<string, string> = {}) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json', ...extra }, body: JSON.stringify({ plan: 'tera', ...body }) });
	const upload = async () => (await jsonBody<UploadReply>(await fetch(`${origin}/api/comment-images?plan=tera`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'image/png' }, body: PNG }))).id;
	const addComment = async (body: Record<string, unknown>) => {
		const res = await post('/api/comments', { doc: 'notes.md', block: 0, quote: '', ...body });
		assert.equal(res.status, 201);
		return (await jsonBody<{ id: string }>(res)).id;
	};
	const find = async (id: string) => (await state()).comments.find((comment) => comment.id === id);
	beforeAll(async () => {
		for (const dir of ['pending', 'pickup', 'done', 'reports', 'docs']) mkdirSync(path.join(root, dir), { recursive: true });
		mkdirSync(path.join(tmp, 'hk'), { recursive: true });
		writeFileSync(path.join(root, 'docs', 'notes.md'), '# Notes\n\ntext\n');
		writeFileSync(path.join(root, 'done', '20260101-question-old.md'), '---\nkind: question\ntitle: Old\n---\nbody');
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, 's.db'), DASHBOARD_COMMENTS_PATH: path.join(root, 'comments.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: path.join(tmp, 'hk') }, stdio: 'ignore' });
		await waitForServer(origin);
	});
	afterAll(() => child?.kill());

	test('guards, unknown comment, nothing left, too long', async () => {
		const id = await addComment({ text: 'original' });
		assert.equal((await post('/api/comments/edit', { id, text: 'x' }, { origin: 'http://evil.example' })).status, 403);
		assert.equal((await post('/api/comments/edit', { id: 'c_ghost', text: 'x' })).status, 404);
		assert.equal((await post('/api/comments/edit', { plan: 'ghost', id, text: 'x' })).status, 400);
		assert.equal((await post('/api/comments/edit', { id, text: '  ' })).status, 400, 'no text and no screenshot left');
		assert.equal((await post('/api/comments/edit', { id, text: 'x'.repeat(2001) })).status, 400);
		assert.equal((await find(id))?.text, 'original');
	});

	test('the text changes, the log keeps both lines, an edited mark appears, a waiting batch is refreshed', async () => {
		const id = await addComment({ text: 'before the edit' });
		const edited = await post('/api/comments/edit', { id, text: 'after the edit' });
		assert.equal(edited.status, 200);
		const comment = defined(await find(id), 'the edited comment');
		assert.deepEqual([comment.text, comment.status], ['after the edit', 'open']);
		assert.ok(Date.parse(comment.edited ?? '') > 0);
		const log = readFileSync(path.join(root, 'comments.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => parseJson<CommentLogRecord>(line));
		assert.ok(log.some((record) => record.type === 'comment' && record.id === id && record.text === 'before the edit'), 'the original line is untouched');
		assert.ok(log.some((record) => record.type === 'edit' && record.id === id && record.text === 'after the edit'));
		let batch: PayloadItem | undefined;
		for (let attempt = 0; attempt < 40 && !batch; attempt += 1) {
			batch = (await state()).pending.find((item) => item.kind === 'comments' && item.status === 'pending' && item.body.includes('after the edit'));
			if (!batch) await new Promise((resolve) => setTimeout(resolve, 100));
		}
		assert.ok(batch, 'the batch waiting for review shows the new text');
		assert.ok(!batch.body.includes('before the edit'));
	});

	test('screenshots: keep a subset, add new ones (numbering continues), at most 4, only names the comment has', async () => {
		const id = await addComment({ text: 'with shots', images: [await upload(), await upload()] });
		const dir = path.join(root, 'comment-images', id);
		assert.deepEqual(readdirSync(dir).sort(), ['1.png', '2.png']);
		assert.equal((await post('/api/comments/edit', { id, text: 'with shots', keep: ['9.png'] })).status, 400, 'a name the comment does not have');
		assert.equal((await post('/api/comments/edit', { id, text: 'with shots', keep: ['../1.png'] })).status, 400);
		const swapped = await post('/api/comments/edit', { id, text: 'with shots', keep: ['2.png'], images: [await upload()] });
		assert.equal(swapped.status, 200);
		assert.deepEqual((await find(id))?.images, ['2.png', '3.png'], 'removed 1, kept 2, the new one is numbered after the highest');
		assert.deepEqual(readdirSync(dir).sort(), ['2.png', '3.png'], 'the removed file is gone');
		const tooMany: string[] = [];
		for (let n = 0; n < 3; n += 1) tooMany.push(await upload());
		assert.equal((await post('/api/comments/edit', { id, text: 'x', images: tooMany })).status, 400, '2 kept + 3 new is over 4');
		assert.deepEqual((await find(id))?.images, ['2.png', '3.png']);
		const stripped = await post('/api/comments/edit', { id, text: '', keep: [] });
		assert.equal(stripped.status, 400, 'removing everything with no text leaves nothing');
		const textOnly = await post('/api/comments/edit', { id, text: 'now text only', keep: [] });
		assert.equal(textOnly.status, 200);
		assert.deepEqual([(await find(id))?.images, (await find(id))?.text], [[], 'now text only']);
		assert.ok(!existsSync(path.join(dir, '2.png')));
	});

	test('editing a comment to no text (a screenshot stays) writes a tombstone: the old words unlock nothing', async () => {
		const id = await addComment({ text: 'ready ask-1', images: [await upload()] });
		const runtime = ledgerRuntimeFor(path.join(tmp, 'base'));
		const before = findUserMessage(runtime, id);
		assert.equal(before.ok && before.message.text, 'ready ask-1');
		const gateFor = () => userWordsAllow({ runtime, scope: null, action: 'ready', cardId: 'ask-1', msgId: id, commentDoc: 'notes.md', dryRun: true });
		assert.equal(gateFor().ok, true, 'the words count while the comment says them');
		const stripped = await post('/api/comments/edit', { id, text: '', keep: ['1.png'] });
		assert.equal(stripped.status, 200);
		const after = findUserMessage(runtime, id);
		assert.equal(after.ok, false, 'the latest revision is a tombstone');
		const refused = gateFor();
		assert.equal(refused.ok, false);
		assert.match(refused.ok ? '' : refused.reason, /deleted/);
	});

	test('a resolved comment and a comment under an archived item cannot be edited', async () => {
		const id = await addComment({ text: 'to resolve' });
		const { spawnSync } = await import('node:child_process');
		const resolved = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'close.ts'), 'resolve', id, 'done it'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: path.join(root, 'comments.jsonl'), CLAUDE_CODE_SESSION_ID: 'main-s' } });
		assert.equal(resolved.status, 0, resolved.stderr);
		for (let attempt = 0; attempt < 40 && (await find(id))?.status !== 'resolved'; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
		const refused = await post('/api/comments/edit', { id, text: 'too late' });
		assert.equal(refused.status, 409);
		assert.match((await jsonBody<ErrorReply>(refused)).error ?? '', /already resolved/);
		// a comment that was made on an item that is now archived
		writeFileSync(path.join(root, 'comments.jsonl'), `${readFileSync(path.join(root, 'comments.jsonl'), 'utf8')}${JSON.stringify({ type: 'comment', id: 'c_archived01', doc: 'pending:20260101-question-old', block: 0, quote: '', text: 'old comment', at: '2026-01-01T00:00:00Z' })}\n`);
		for (let attempt = 0; attempt < 40 && !(await find('c_archived01')); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
		const archived = await post('/api/comments/edit', { id: 'c_archived01', text: 'edit' });
		assert.equal(archived.status, 409);
		assert.match((await jsonBody<ErrorReply>(archived)).error ?? '', /archived/);
	});
});
