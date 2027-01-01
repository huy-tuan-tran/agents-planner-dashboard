// Comments on a document become ONE review item per document (Plan document, each doc, the Task
// board, Key findings), so they can be sent to the main session with a single move to pickup.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { afterPoll } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { CommentLogRecord } from '@agent-planner/core/types/comments.ts';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import type { PayloadItem, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-batches-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('filed by the server', async () => {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const repo = mkdtempSync(path.join(tmp, 'repo-'));
	const root = mkdtempSync(path.join(tmp, 'root-'));
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
	let child: ChildProcess | undefined;
	let dir: string;

	const comment = (doc: string, text: string, extra: Record<string, unknown> = {}) => fetch(`${origin}/api/comments`, { method: 'POST', headers, body: JSON.stringify({ plan: 'alpha', doc, text, ...extra }) });
	const state = async () => jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=alpha`));
	const batches = async () => (await state()).pending.filter((item) => item.kind === 'comments');
	const move = (id: string, to?: string) => fetch(`${origin}/api/pending/move`, { method: 'POST', headers, body: JSON.stringify({ plan: 'alpha', id, ...(to ? { to } : {}) }) });

	beforeAll(async () => {
		mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
		writeFileSync(path.join(repo, '.agents', 'plans', 'alpha.md'), ['# Alpha plan', '', 'First paragraph.', '', '- item one', '- item two', ''].join('\n'));
		dir = createPlan(base, { id: 'alpha', title: 'Alpha', planFile: '.agents/plans/alpha.md' });
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 't-1', phase: 'P', title: 'Task one', owner: 'o', status: 'pending' }], findings: [{ severity: 'info', title: 'Finding zero', detail: 'd' }], log: [] }));
		writeFileSync(path.join(dir, 'docs', 'notes.md'), '# Notes\n\nA paragraph.\n');
		writeFileSync(path.join(dir, 'docs', 'other.md'), '# Other\n\nAnother paragraph.\n');
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo, DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(root, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(root, 'c.jsonl') },
			stdio: 'ignore',
		});
		await waitForServer(origin, { path: '/api/state?plan=alpha', ready: async (res) => { const data = await jsonBody<StatePayload>(res); return data.docs.length === 2 && Boolean(data.planDoc) && Boolean(data.tasks?.length); } });
	});

	afterAll(() => child?.kill());

	test('a comment on the Plan document files one review item, and later comments join it (same trace)', async () => {
		const first = await comment('plan:file', 'whole plan note');
		assert.equal(first.status, 201);
		const { reviewItem } = await jsonBody<{ reviewItem?: string }>(first);
		let batch = defined((await batches())[0], 'the Plan document batch');
		assert.equal(batch.id, reviewItem);
		assert.deepEqual([batch.kind, batch.status, batch.group, batch.session], ['comments', 'pending', 'plan-document', 'dashboard-server']);
		assert.equal(batch.title, 'Comments on the Plan document (1 open)');
		assert.equal((await comment('plan:L3', 'rewrite this paragraph', { quote: 'First paragraph.' })).status, 201);
		const all = await batches();
		assert.equal(all.length, 1, 'still one item for the Plan document');
		batch = defined(all[0], 'the Plan document batch');
		assert.equal(batch.title, 'Comments on the Plan document (2 open)');
		assert.match(batch.body, /whole plan note/);
		assert.match(batch.body, /rewrite this paragraph/);
		assert.match(batch.body, /plan line 3: First paragraph\./, 'the line comment says which line');
		const lines = parseJsonLines<CommentLogRecord>(readFileSync(path.join(dir, 'comments.jsonl'), 'utf8'));
		assert.deepEqual([...new Set(lines.map((record) => ('trace' in record ? record.trace : undefined)))], [batch.trace], 'every comment in the batch carries the item trace');
	});

	test('each Decision doc, the Task board and Key findings get their own item', async () => {
		assert.equal((await comment('notes.md', 'fix the intro', { block: 1, quote: 'A paragraph.' })).status, 201);
		assert.equal((await comment('other.md', 'drop this')).status, 201);
		assert.equal((await comment('state:tasks:t-1', 'split this task')).status, 201);
		assert.equal((await comment('state:findings:0', 'is this still true?')).status, 201);
		const all = await batches();
		assert.deepEqual(all.map((item) => item.group).sort(), ['doc-notes', 'doc-other', 'key-findings', 'plan-document', 'task-board']);
		const tasks = defined(all.find((item) => item.group === 'task-board'), 'tasks');
		assert.equal(tasks.title, 'Comments on the Task board (1 open)');
		assert.match(tasks.body, /task t-1: Task one/);
		assert.match(all.find((item) => item.group === 'key-findings')?.body ?? '', /finding #0: Finding zero/);
		assert.match(all.find((item) => item.group === 'doc-notes')?.body ?? '', /On: `A paragraph\.`/);
	});

	test('a comment on an inbox item is not batched', async () => {
		writeFileSync(path.join(dir, 'pending', '20260101-question-plain.md'), '---\nkind: question\ntitle: Plain\n---\nb');
		for (let attempt = 0; attempt < 30 && !(await state()).pending.some((item) => item.id === '20260101-question-plain'); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
		const before = (await batches()).length;
		assert.equal((await comment('pending:20260101-question-plain', 'my answer')).status, 201);
		assert.equal((await batches()).length, before);
	});

	test('after the batch is moved to pickup its content is frozen and a new comment starts a new batch; the whole chain is one trace tree', async () => {
		const first = defined((await batches()).find((item) => item.group === 'plan-document'), 'the Plan document batch');
		assert.equal((await move(first.id)).status, 200);
		const second = await comment('plan:L5', 'add a due date', { quote: '- item one' });
		const { reviewItem } = await jsonBody<{ reviewItem?: string }>(second);
		assert.notEqual(reviewItem, first.id);
		const items = (await state()).pending.filter((item) => item.group === 'plan-document');
		assert.deepEqual(items.map((item) => item.status).sort(), ['pending', 'pickup']);
		const frozen = defined(items.find((item) => item.status === 'pickup'), 'frozen');
		assert.equal(frozen.title, 'Comments on the Plan document (2 open)', 'the picked-up batch is unchanged');
		assert.doesNotMatch(frozen.body, /due date/);
		const fresh = defined(items.find((item) => item.status === 'pending'), 'fresh');
		assert.match(fresh.body, /due date/);
		assert.notEqual(fresh.trace, frozen.trace);
		const events = readTraceEvents(root).concat(readTraceEvents(dir)).filter((event) => event.trace === frozen.trace);
		assert.deepEqual([...new Set(events.map((event) => event.action))].sort(), ['comment.add', 'item.add', 'item.pickup']);
		assert.ok(events.some((event) => event.action === 'item.add' && event.actor === 'daemon'));
		assert.ok(events.filter((event) => event.action === 'comment.add').every((event) => event.actor === 'user'));
	});

	test('a resolved comment stays in its still-pending batch, marked resolved, when another comment joins', async () => {
		const pending = defined((await batches()).find((item) => item.group === 'doc-other'), 'the doc-other batch');
		const commentId = captured(/\((c_[a-z0-9]+)\)/, pending.body);
		appendFileSync(path.join(dir, 'comments.jsonl'), `${JSON.stringify({ type: 'resolve', id: commentId, note: 'done', at: new Date().toISOString(), session: 's', trace: pending.trace })}\n`);
		await afterPoll(); // the server has re-read comments.jsonl
		assert.equal((await comment('other.md', 'one more thing')).status, 201);
		const joined = defined((await batches()).find((item) => item.group === 'doc-other'), 'the doc-other batch');
		assert.equal(joined.id, pending.id);
		assert.match(joined.body, new RegExp(`\\(${commentId}, resolved\\)`));
		assert.equal(joined.title, 'Comments on the doc other.md (1 open)');
	});

	test('the batch can be moved back to review and archived like any item', async () => {
		const pending = defined((await batches()).find((item) => item.group === 'key-findings'), 'the key-findings batch');
		assert.equal((await move(pending.id)).status, 200);
		assert.equal((await move(pending.id, 'review')).status, 200);
		assert.equal((await batches()).find((item) => item.id === pending.id)?.status, 'pending');
	});

	test('archived items take no comments: the server refuses until the item is moved back to review', async () => {
		const id = '20260102-question-archived-no-comments';
		writeFileSync(path.join(dir, 'done', `${id}.md`), '---\nkind: question\ntitle: Archived\n---\nb');
		for (let attempt = 0; attempt < 30 && !(await state()).pending.some((item) => item.id === id); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
		const refused = await comment(`pending:${id}`, 'too late');
		assert.equal(refused.status, 409);
		assert.match((await jsonBody<ErrorReply>(refused)).error ?? '', /move it back to review/);
		assert.equal((await move(id, 'review')).status, 200);
		for (let attempt = 0; attempt < 30 && (await state()).pending.find((item) => item.id === id)?.status !== 'pending'; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal((await comment(`pending:${id}`, 'now it is in review')).status, 201);
	});
});

describe('discard', () => {
	test('discarding a comment batch archives it as discarded, closes its comments, and shows in the trace and the feed', async () => {
		const base = mkdtempSync(path.join(tmp, 'disc-base-'));
		const repo = mkdtempSync(path.join(tmp, 'disc-repo-'));
		mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
		writeFileSync(path.join(repo, '.agents', 'plans', 'd.md'), '# D\n\nText.\n');
		const dir = createPlan(base, { id: 'dd', title: 'DD', planFile: '.agents/plans/d.md' });
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'a', phase: 'P', title: 'Task A', owner: 'o', status: 'pending' }], findings: [], log: [] }));
		const p = await freePort();
		const o = `http://127.0.0.1:${p}`;
		const hdr = { origin: o, 'x-dashboard': '1', 'content-type': 'application/json' };
		const proc = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...process.env, DASHBOARD_PORT: String(p), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo, DASHBOARD_ROOT: mkdtempSync(path.join(tmp, 'disc-root-')), DASHBOARD_DB_PATH: path.join(tmp, 'disc.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'disc-c.jsonl') }, stdio: 'ignore' });
		const get = async () => jsonBody<StatePayload>(await fetch(`${o}/api/state?plan=dd`));
		const post = (route: string, body: Record<string, unknown>) => fetch(`${o}${route}`, { method: 'POST', headers: hdr, body: JSON.stringify({ plan: 'dd', ...body }) });
		try {
			for (let attempt = 0; attempt < 60; attempt += 1) {
				try {
					if (defined((await get()).tasks, 'the task list').length) break;
				} catch {
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
			}
			assert.equal((await post('/api/comments', { doc: 'state:tasks:a', text: 'never mind' })).status, 201);
			assert.equal((await post('/api/comments', { doc: 'plan:L3', text: 'also never mind', quote: 'Text.' })).status, 201);
			const batch = defined((await get()).pending.find((item) => item.group === 'task-board'), 'the Task board batch');
			assert.equal((await post('/api/pending/move', { id: batch.id, to: 'discard' })).status, 200);
			const state = await get();
			// A refresh reads only what is live (specs/core/data-lifecycle.md): the discarded card is read from the archive, one card by id.
			assert.ok(!state.pending.some((item) => item.id === batch.id), 'the archived card is not in the live list');
			const archivedReply = await jsonBody<{ item: PayloadItem }>(await fetch(`${o}/api/archive?plan=dd&id=${batch.id}`));
			const archived = archivedReply.item;
			assert.deepEqual([archived.status, archived.outcome], ['done', 'discarded']);
			assert.deepEqual(state.comments.filter((comment) => comment.doc === 'state:tasks:a').map((comment) => [comment.status, comment.resolvedBy]), [['resolved', 'user']], 'its comment was closed');
			assert.equal(state.comments.find((comment) => comment.doc === 'plan:L3')?.status, 'open', 'comments of other batches are untouched');
			assert.ok(state.activity.some((entry) => entry.kind === 'discard' && 'text' in entry && /You discarded: Comments on the Task board/.test(entry.text ?? '')), 'the live feed shows it');
			const events = readTraceEvents(dir).filter((event) => event.trace === batch.trace).map((event) => [event.action, event.actor]);
			assert.deepEqual(events, [['comment.add', 'user'], ['item.add', 'daemon'], ['item.discard', 'user']]);
			assert.equal((await post('/api/pending/move', { id: batch.id, to: 'discard' })).status, 404, 'only items in Pending review can be discarded');
			assert.equal((await post('/api/pending/move', { id: batch.id, to: 'review' })).status, 200);
			assert.equal((await get()).pending.find((item) => item.id === batch.id)?.outcome, '', 'restoring clears the discard mark');
		} finally {
			proc.kill();
		}
	});
});

describe('comments made before batches existed', () => {
	test('open comments with no batch are filed into Pending review when the server starts, keeping their own trace', async () => {
		const base = mkdtempSync(path.join(tmp, 'legacy-base-'));
		const repo = mkdtempSync(path.join(tmp, 'legacy-repo-'));
		mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
		writeFileSync(path.join(repo, '.agents', 'plans', 'old.md'), '# Old\n\nText.\n');
		const dir = createPlan(base, { id: 'old', title: 'Old', planFile: '.agents/plans/old.md' });
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'a', phase: 'P', title: 'Task A', owner: 'o', status: 'pending' }, { id: 'b', phase: 'P', title: 'Task B', owner: 'o', status: 'pending' }], findings: [], log: [] }));
		const at = '2026-10-12T09:00:00Z';
		const legacy = (id: string, doc: string, text: string, trace?: string, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'comment', id, doc, block: 0, quote: '', text, at, ...(trace ? { trace } : {}), ...extra });
		writeFileSync(path.join(dir, 'comments.jsonl'), [
			legacy('c_legacy_a', 'state:tasks:a', 'this task needs splitting', 'tr_legacytrace01'),
			legacy('c_legacy_b', 'state:tasks:b', 'and this one too', 'tr_legacytrace02'),
			legacy('c_legacy_c', 'plan:L3', 'plan line comment', 'tr_legacytrace03', { quote: 'Text.' }),
			legacy('c_legacy_done', 'state:tasks:a', 'already handled', 'tr_legacytrace04'),
			JSON.stringify({ type: 'resolve', id: 'c_legacy_done', note: 'done', at, session: 's', trace: 'tr_legacytrace04' }),
		].join('\n') + '\n');
		const p = await freePort();
		const o = `http://127.0.0.1:${p}`;
		const proc = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(p), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo, DASHBOARD_ROOT: mkdtempSync(path.join(tmp, 'legacy-root-')), DASHBOARD_DB_PATH: path.join(tmp, 'legacy.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'legacy-c.jsonl'), DASHBOARD_DAEMON_TICK_MS: '300' },
			stdio: 'ignore',
		});
		try {
			let items: PayloadItem[] = [];
			for (let attempt = 0; attempt < 80 && items.length < 2; attempt += 1) {
				await new Promise((resolve) => setTimeout(resolve, 100));
				try {
					items = (await jsonBody<StatePayload>(await fetch(`${o}/api/state?plan=old`))).pending.filter((item) => item.kind === 'comments');
				} catch {
					// not up yet
				}
			}
			assert.deepEqual(items.map((item) => item.group).sort(), ['plan-document', 'task-board']);
			const board = defined(items.find((item) => item.group === 'task-board'), 'the Task board batch');
			assert.equal(board.title, 'Comments on the Task board (2 open)');
			assert.equal(board.trace, 'tr_legacytrace01', "the first comment's own trace leads to the batch");
			assert.deepEqual(board.members, ['c_legacy_b']);
			assert.match(board.body, /this task needs splitting/);
			assert.match(board.body, /and this one too/);
			assert.doesNotMatch(board.body, /already handled/, 'a resolved comment is not filed');
			assert.equal(items.find((item) => item.group === 'plan-document')?.trace, 'tr_legacytrace03');
			await afterPoll(); // a few ticks later
			const again = (await jsonBody<StatePayload>(await fetch(`${o}/api/state?plan=old`))).pending.filter((item) => item.kind === 'comments');
			assert.equal(again.length, 2, 'filed once, not on every tick');
		} finally {
			proc.kill();
		}
	});
});
