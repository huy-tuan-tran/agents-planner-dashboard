// POST /api/comments guards, against a real server on a throwaway port with a
// temp comments file (the real comments.jsonl is never touched).
import { findArchivedCard } from '@agent-planner/core/storage/archive-index.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import type { ChildProcess } from 'node:child_process';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import type { CommentRecord } from '@agent-planner/core/types/comments.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';

const serverPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/server/server.ts');
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const tempDir = mkdtempSync(path.join(tmpdir(), 'dashboard-test-'));
const commentsPath = path.join(tempDir, 'comments.jsonl');
mkdirSync(path.join(tempDir, 'pending'));
mkdirSync(path.join(tempDir, 'pickup'));
mkdirSync(path.join(tempDir, 'docs'));
const itemId = '20260101-question-test-item';
writeFileSync(path.join(tempDir, 'pending', `${itemId}.md`), '---\nkind: question\ntitle: Test item\ncreated: 2026-01-01T00:00:00Z\n---\n\nBody\n');
writeFileSync(path.join(tempDir, 'docs', 'notes.md'), '# Notes\n\ntext\n');
writeFileSync(
	path.join(tempDir, 'state.json'),
	JSON.stringify({ meta: {}, tasks: [{ id: 't-1', phase: 'P', title: 'Task one', owner: 'o', status: 'pending' }], findings: [{ severity: 'info', title: 'Finding zero', detail: 'd' }], log: [] }),
);
let child: ChildProcess | undefined;
let docName: string;
let taskId: string;

const goodHeaders = { origin: base, 'x-dashboard': '1', 'content-type': 'application/json' };
const post = (body: unknown, headers: Record<string, string> = goodHeaders) =>
	fetch(`${base}/api/comments`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const savedLines = () => {
	try {
		return readFileSync(commentsPath, 'utf8').split('\n').filter(Boolean);
	} catch {
		return [];
	}
};

beforeAll(async () => {
	child = spawn(process.execPath, [serverPath], {
		env: {
			...process.env,
			DASHBOARD_PORT: String(port),
			DASHBOARD_COMMENTS_PATH: commentsPath,
			DASHBOARD_ROOT: tempDir,
			DASHBOARD_DB_PATH: path.join(tempDir, 'test.db'),
			DASHBOARD_NO_POLL: '1',
		},
		stdio: 'ignore',
	});
	for (let attempt = 0; attempt < 50; attempt += 1) {
		try {
			const state = await jsonBody<StatePayload>(await fetch(`${base}/api/state`));
			if (state.docs.length && state.tasks?.length && state.pending.length) {
				docName = defined(state.docs[0], 'a doc').name;
				taskId = defined(state.tasks[0], 'a task').id;
				return;
			}
		} catch {
			// server not up yet
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error('server did not start with docs and tasks loaded');
});

afterAll(() => {
	child?.kill();
	rmSync(tempDir, { recursive: true, force: true });
});

describe('POST /api/comments guards', () => {
	test('no Origin header is refused', async () => {
		const { origin: _omit, ...headers } = goodHeaders;
		assert.equal((await post({ doc: docName, text: 'x' }, headers)).status, 403);
	});

	test('foreign Origin is refused', async () => {
		assert.equal((await post({ doc: docName, text: 'x' }, { ...goodHeaders, origin: 'http://evil.example' })).status, 403);
	});

	test('missing x-dashboard header is refused', async () => {
		const { 'x-dashboard': _omit, ...headers } = goodHeaders;
		assert.equal((await post({ doc: docName, text: 'x' }, headers)).status, 403);
	});

	test('wrong content-type is refused', async () => {
		assert.equal((await post({ doc: docName, text: 'x' }, { ...goodHeaders, 'content-type': 'text/plain' })).status, 415);
	});

	test('invalid JSON and non-object bodies are refused', async () => {
		assert.equal((await post('{nope')).status, 400);
		assert.equal((await post('[1,2]')).status, 400);
	});

	test('unknown doc, task id, finding index are refused', async () => {
		assert.equal((await post({ doc: 'nope.md', text: 'x' })).status, 400);
		assert.equal((await post({ doc: '../../etc/passwd', text: 'x' })).status, 400);
		assert.equal((await post({ doc: 'state:tasks:does-not-exist', text: 'x' })).status, 400);
		assert.equal((await post({ doc: 'state:findings:9999', text: 'x' })).status, 400);
	});

	test('empty and over-long text are refused', async () => {
		assert.equal((await post({ doc: docName, text: '   ' })).status, 400);
		assert.equal((await post({ doc: docName, text: 'a'.repeat(2001) })).status, 400);
	});

	test('oversize body is refused with 413', async () => {
		assert.equal((await post({ doc: docName, text: 'a'.repeat(20 * 1024) })).status, 413);
	});

	test('nothing was written by any refused request', () => {
		assert.equal(savedLines().length, 0);
	});

	test('good doc comment is appended', async () => {
		const res = await post({ doc: docName, block: 1, quote: 'q', text: 'hello' });
		assert.equal(res.status, 201);
		const record = parseJson<CommentRecord>(defined(savedLines().at(-1), 'the saved line'));
		assert.deepEqual([record.type, record.doc, record.block, record.text], ['comment', docName, 1, 'hello']);
	});

	test('good task and finding comments are appended', async () => {
		assert.equal((await post({ doc: `state:tasks:${taskId}`, text: 'on a task' })).status, 201);
		assert.equal((await post({ doc: 'state:findings:0', text: 'on a finding' })).status, 201);
		assert.equal(savedLines().length, 3);
	});

	test('other methods and paths are not write paths', async () => {
		assert.equal((await fetch(`${base}/api/state`, { method: 'POST', headers: goodHeaders, body: '{}' })).status, 405);
		assert.equal((await fetch(`${base}/api/comments`, { method: 'PUT', headers: goodHeaders, body: '{}' })).status, 405);
	});

	test('foreign Host header is refused', async () => {
		const status = await new Promise((resolve, reject) => {
			const req = request({ host: '127.0.0.1', port, path: '/api/state', headers: { host: 'evil.example' } }, (res) => {
				res.resume();
				resolve(res.statusCode);
			});
			req.on('error', reject);
			req.end();
		});
		assert.equal(status, 400);
	});
});

describe('POST /api/pending/move guards', () => {
	const move = (body: unknown, headers: Record<string, string> = goodHeaders) => fetch(`${base}/api/pending/move`, { method: 'POST', headers, body: JSON.stringify(body) });

	test('guards: no origin, bad origin, missing header, wrong content-type', async () => {
		const { origin: _o, ...noOrigin } = goodHeaders;
		const { 'x-dashboard': _h, ...noHeader } = goodHeaders;
		assert.equal((await move({ id: itemId }, noOrigin)).status, 403);
		assert.equal((await move({ id: itemId }, { ...goodHeaders, origin: 'http://evil.example' })).status, 403);
		assert.equal((await move({ id: itemId }, noHeader)).status, 403);
		assert.equal((await move({ id: itemId }, { ...goodHeaders, 'content-type': 'text/plain' })).status, 415);
		assert.ok(existsSync(path.join(tempDir, 'pending', `${itemId}.md`)), 'refused requests move nothing');
	});

	test('path-shaped, unknown and missing ids are refused', async () => {
		assert.equal((await move({ id: '../pending/x' })).status, 400);
		assert.equal((await move({ id: `${itemId}.md` })).status, 400);
		assert.equal((await move({ id: 42 })).status, 400);
		assert.equal((await move({})).status, 400);
		assert.equal((await move({ id: '20260101-question-nope-nope' })).status, 404);
	});

	test('comment on a pending item is accepted, on an unknown one refused', async () => {
		assert.equal((await post({ doc: `pending:${itemId}`, text: 'answer' })).status, 201);
		assert.equal((await post({ doc: 'pending:20260101-question-ghost', text: 'answer' })).status, 400);
	});

	test('good move renames pending -> pickup, and never overwrites', async () => {
		const res = await move({ id: itemId });
		assert.equal(res.status, 200);
		assert.ok(!existsSync(path.join(tempDir, 'pending', `${itemId}.md`)));
		assert.ok(existsSync(path.join(tempDir, 'pickup', `${itemId}.md`)));
		assert.equal((await move({ id: itemId })).status, 404);
		writeFileSync(path.join(tempDir, 'pending', `${itemId}.md`), '---\nkind: report\ntitle: Dup\n---\nx');
		assert.equal((await move({ id: itemId })).status, 409);
		const state = await jsonBody<StatePayload>(await fetch(`${base}/api/state`));
		assert.ok(state.pending.some((item) => item.id === itemId && item.status === 'pickup'));
	});

	test('to:"review" undoes the move; invalid targets and overwrites are refused', async () => {
		assert.equal((await move({ id: itemId, to: 'nowhere' })).status, 400);
		assert.equal((await move({ id: itemId, to: 'review' })).status, 409, 'pending already holds a duplicate id: never overwritten');
		rmSync(path.join(tempDir, 'pending', `${itemId}.md`));
		assert.equal((await move({ id: itemId, to: 'review' })).status, 200);
		assert.ok(existsSync(path.join(tempDir, 'pending', `${itemId}.md`)));
		assert.ok(!existsSync(path.join(tempDir, 'pickup', `${itemId}.md`)));
		assert.equal((await move({ id: itemId, to: 'review' })).status, 404, 'nothing left in pickup');
		assert.equal((await move({ id: itemId })).status, 200, 'and the move to pickup can be redone');
	});

	test('GET reads refuse a foreign Origin (state, events, static) but allow our own and none', async () => {
		for (const route of ['/api/state', '/events', '/app.js', '/api/chat?plan=tera']) {
			assert.equal((await fetch(`${base}${route}`, { headers: { origin: 'http://evil.example' } })).status, 403, route);
		}
		assert.equal((await fetch(`${base}/api/state`, { headers: { origin: base } })).status, 200);
		assert.equal((await fetch(`${base}/api/state`)).status, 200);
	});

	test('static files are served no-cache so a rebuilt UI is never mixed with a stale cached script', async () => {
		for (const route of ['/', '/app.js', '/app.css', '/style.css']) {
			const res = await fetch(`${base}${route}`);
			assert.equal(res.headers.get('cache-control'), 'no-cache', route);
		}
	});

	test('an item archived by mistake can be restored to review over HTTP; an id already in review is never overwritten', async () => {
		const doneId = '20260102-question-archived-by-mistake';
		const body = '---\nkind: question\ntitle: Archived by mistake\n---\nbody';
		writeFileSync(path.join(tempDir, 'done', `${doneId}.md`), body);
		const res = await move({ id: doneId, to: 'review' });
		assert.equal(res.status, 200);
		assert.ok(existsSync(path.join(tempDir, 'pending', `${doneId}.md`)) && !existsSync((findArchivedCard(path.join(tempDir, 'done'), doneId) ?? 'no-card')));
		writeFileSync(path.join(tempDir, 'done', `${doneId}.md`), body);
		assert.equal((await move({ id: doneId, to: 'review' })).status, 409, 'review already holds that id');
		assert.ok(existsSync((findArchivedCard(path.join(tempDir, 'done'), doneId) ?? 'no-card')), 'the archived copy stays');
		const trace = readFileSync(path.join(tempDir, 'trace.jsonl'), 'utf8');
		assert.match(trace, /restored from the archive/);
	});

	test('the payload carries a UI build id so open pages can offer a reload after an update', async () => {
		const first = (await jsonBody<StatePayload>(await fetch(`${base}/api/state`))).build;
		assert.match(first, /^[0-9a-z]+-[0-9a-z.]+$/);
		assert.equal((await jsonBody<StatePayload>(await fetch(`${base}/api/state`))).build, first, 'stable while nothing changes');
	});
});
