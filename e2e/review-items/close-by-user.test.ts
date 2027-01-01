// The user's Complete on a review item: POST /api/pending/move { to: 'close' }. The item goes to (or stays in) Ready for pickup marked
// `user-complete`, its open comments are confirmed and resolved, the main session is sent its own one fixed sentence, and
// the main session archives it with `pending.ts done` (final outcome `user-closed`). When the main session cannot be reached the item waits in
// Ready for pickup and the hooks list it, so the event is never lost.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { appendTraceEvent, readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { CloseItemReply, ErrorReply, FakeCall, StopHookReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import type { SpawnSyncReturns } from 'node:child_process';
import type { NewItem, PendingStore } from '@agent-planner/core/types/review-items.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-complete-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
const fakeOrca = path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts');

// One world per test: its own plan folder, registry, transcript and server (the pick-up nudge is rate limited per server process).
type World = {
	dir: string;
	store: PendingStore;
	complete: (body: Record<string, unknown>) => Promise<Response>;
	add: (title: string, extra?: Partial<NewItem>) => string;
	sends: () => FakeCall[];
	hook: (name: string, input: unknown) => SpawnSyncReturns<string>;
	cli: (name: string, ...args: string[]) => SpawnSyncReturns<string>;
	commentsPath: string;
	origin: string;
};

async function world(run: (world: World) => Promise<void>, { registered = true, screen = [] as string[] } = {}) {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const hooks = mkdtempSync(path.join(tmp, 'hooks-'));
	const projects = mkdtempSync(path.join(tmp, 'proj-'));
	const repo = mkdtempSync(path.join(tmp, 'repo-'));
	mkdirSync(path.join(projects, 'p1'));
	const transcript = path.join(projects, 'p1', `${MAIN}.jsonl`);
	const fakeLog = path.join(base, 'orca-calls.log');
	writeFileSync(transcript, '{}\n');
	if (registered) writeTestRegistry(hooks, { plans: { alpha: { sessionId: MAIN, terminal: HANDLE } }, workers: [] });
	const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const env = { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_REPO_ROOT: repo, DASHBOARD_ORCA_BIN: fakeOrca, DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_HANDLE: HANDLE, FAKE_TRANSCRIPT: transcript, FAKE_SCREEN: JSON.stringify(screen) };
	const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env, stdio: 'ignore' });
	try {
		for (let attempt = 0; ; attempt += 1) {
			try {
				await fetch(`${origin}/api/state?plan=alpha`);
				break;
			} catch {
				if (attempt > 60) throw new Error('server did not start');
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		}
		const store = createPendingStore({ root: dir, useDb: false });
		const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
		const complete = (body: Record<string, unknown>) => fetch(`${origin}/api/pending/move`, { method: 'POST', headers, body: JSON.stringify({ plan: 'alpha', to: 'close', ...body }) });
		const add = (title: string, extra: Partial<NewItem> = {}) => store.addItem({ kind: 'review', title, body: 'Body', trace: 'tr_close00001', session: 'main-s', ...extra });
		const sends = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send') : []);
		const hook = (name: string, input: unknown) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', `${name}.ts`)], { input: JSON.stringify(input), encoding: 'utf8', env });
		const cli = (name: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', `${name}.ts`), '--plan', 'alpha', ...args], { encoding: 'utf8', env: { ...env, CLAUDE_CODE_SESSION_ID: MAIN } });
		await run({ dir, store, complete, add, sends, hook, cli, commentsPath: path.join(dir, 'comments.jsonl'), origin });
	} finally {
		child.kill();
	}
}

const addComment = (file: string, id: string, item: string) => writeFileSync(file, `${existsSync(file) ? readFileSync(file, 'utf8') : ''}${JSON.stringify({ type: 'comment', id, trace: 'tr_close00001', doc: `pending:${item}`, block: 0, quote: '', whole: true, text: 'a question', at: '2026-10-14T00:00:00Z' })}\n`);

describe('Complete by the user', () => {
	test('an item in Pending review moves to Ready for pickup marked complete, and the main session gets its own one fixed sentence', () =>
		world(async ({ dir, store, complete, add, sends }) => {
			const id = add('Approved as is');
			const res = await complete({ id, note: '  looks   good  ' });
			assert.equal(res.status, 200);
			assert.deepEqual(await jsonBody<unknown>(res), { id, completed: true, closedComments: 0, notified: true });
			const item = defined(store.readItem(id), 'item');
			assert.deepEqual([item.status, item.outcome, item.reason], ['pickup', 'user-complete', 'looks good']);
			assert.ok(!existsSync(path.join(dir, 'pending', `${id}.md`)));
			const event = defined(readTraceEvents(dir).find((entry) => entry.action === 'item.complete' && entry.target === `pending:${id}`), 'event');
			assert.deepEqual([event.actor, event.trace], ['user', 'tr_close00001']);
			assert.match(event.detail ?? '', /Approved as is: looks good/);
			const typed = sends();
			assert.equal(typed.length, 1, 'exactly one message');
			const text = JSON.stringify(typed);
			assert.match(text, new RegExp(`Dashboard: the user marked 1 item complete in plan alpha: nothing to review or answer\\. Archive it: pending\\.ts done ${id}\\. \\[complete:[0-9a-f]{6}\\]`));
			assert.doesNotMatch(text, /waiting in Ready for pickup|Pick it up/, 'not the pick-up sentence');
			assert.doesNotMatch(text, /Approved as is|looks good/, 'no item title or note is ever typed into the terminal');
		}));

	const RULE = '─'.repeat(40);
	for (const [what, screen, reason] of [
		['unsent text', ['⏺ Done.', RULE, '❯ half a line', RULE], /unsent text/],
		['a permission question', ['Do you want to proceed?', '❯ 1. Yes', '  2. No'], /question or a permission prompt/],
		['a screen with no input box', ['Pick a theme', '❯ Dark', '  Light'], /does not show an input prompt/],
		['the unsent text of a named session', ['⏺ Done.', `${RULE} Fix the login ──`, '❯ half a line', RULE], /unsent text/],
	] as const) {
		test(`nothing is typed over ${what} in the terminal: the item is completed all the same, and the page is told why`, () =>
			world(async ({ store, complete, add, sends }) => {
				const id = add('Not over my text');
				const reply = await jsonBody<CloseItemReply>(await complete({ id }));
				assert.deepEqual([reply.completed, reply.notified], [true, false]);
				assert.match(reply.notifyError ?? '', reason);
				assert.equal(sends().length, 0);
				assert.deepEqual([store.readItem(id)?.status, store.readItem(id)?.outcome], ['pickup', 'user-complete']);
			}, { screen: [...screen] }));
	}

	test('a working session still gets the message: Claude Code queues it', () =>
		world(async ({ complete, add, sends }) => {
			const reply = await jsonBody<CloseItemReply>(await complete({ id: add('While it works') }));
			assert.equal(reply.notified, true);
			assert.equal(sends().length, 1);
		}, { screen: ['✻ Cooking…', RULE, '❯', RULE, '  esc to interrupt'] }));

	test('a session summary is archived as read by Complete, and no session is messaged', () =>
		world(async ({ dir, store, complete, add, sends }) => {
			const id = add('Session summary: alpha (paused)', { kind: 'summary' });
			const res = await complete({ id, note: 'seen' });
			assert.equal(res.status, 200);
			assert.deepEqual(await jsonBody<unknown>(res), { id, completed: true, closedComments: 0, notified: false, read: true });
			const item = defined(store.readItem(id), 'item');
			assert.deepEqual([item.status, item.outcome, item.reason], ['done', 'user-read', 'seen']);
			assert.ok(!existsSync(path.join(dir, 'pickup', `${id}.md`)));
			assert.equal(sends().length, 0, 'nothing is typed into any session');
			const event = defined(readTraceEvents(dir).find((entry) => entry.action === 'item.complete' && entry.target === `pending:${id}`), 'event');
			assert.equal(event.actor, 'user');
		}));

	test('two requests at once for one item: one 200, one 409, one trace event, one message', () =>
		world(async ({ dir, store, complete, add, sends }) => {
			const id = add('Pressed twice');
			const replies = await Promise.all([complete({ id }), complete({ id }), complete({ id })]);
			const statuses = replies.map((reply) => reply.status).sort();
			assert.deepEqual(statuses, [200, 409, 409]);
			const refused = defined(replies.find((reply) => reply.status === 409), 'a refused reply');
			assert.match((await jsonBody<ErrorReply>(refused)).error ?? '', /^already marked complete/);
			assert.equal(readTraceEvents(dir).filter((entry) => entry.action === 'item.complete' && entry.target === `pending:${id}`).length, 1);
			assert.equal(sends().length, 1, 'the main session is messaged once');
			assert.equal(store.readItem(id)?.outcome, 'user-complete');
		}));

	test('an item the main session is already working on is completed too, and still announced', () =>
		world(async ({ dir, store, complete, add, sends }) => {
			const id = add('Being worked on');
			assert.ok(store.moveToPickup(id).ok);
			appendTraceEvent(dir, { trace: 'tr_close00001', plan: 'alpha', actor: 'agent', session: MAIN, action: 'pickup.working', target: `pending:${id}`, detail: 'working' });
			const res = await complete({ id });
			assert.equal(res.status, 200);
			assert.equal((await jsonBody<CloseItemReply>(res)).notified, true);
			assert.deepEqual([store.readItem(id)?.status, store.readItem(id)?.outcome], ['pickup', 'user-complete']);
			assert.equal(sends().length, 1);
		}));

	test('open comments block it until confirmed, then they are resolved together with the item', () =>
		world(async ({ store, complete, add, commentsPath }) => {
			const id = add('With a comment');
			addComment(commentsPath, 'c_open1', id);
			const refused = await complete({ id });
			assert.equal(refused.status, 409);
			assert.deepEqual(await jsonBody<unknown>(refused), { error: '1 open comment on this item would be completed with it', openComments: 1 });
			assert.equal(store.readItem(id)?.status, 'pending', 'nothing changed');
			const done = await complete({ id, closeComments: true });
			assert.equal(done.status, 200);
			assert.equal((await jsonBody<CloseItemReply>(done)).closedComments, 1);
			assert.match(readFileSync(commentsPath, 'utf8'), /"type":"resolve","id":"c_open1","note":"completed by the user together with its review item"/);
		}));

	test('main session unreachable: still completed and waiting in Ready for pickup, and the page is told why', () =>
		world(async ({ store, complete, add, sends }) => {
			const id = add('Nobody home');
			const res = await complete({ id, note: 'fine' });
			assert.equal(res.status, 200);
			const body = await jsonBody<CloseItemReply>(res);
			assert.equal(body.completed, true);
			assert.equal(body.notified, false);
			assert.match(body.notifyError ?? '', /no main session is registered/);
			assert.deepEqual([store.readItem(id)?.status, store.readItem(id)?.outcome], ['pickup', 'user-complete']);
			assert.deepEqual(sends(), []);
		}, { registered: false }));

	test('the reminder and the Stop hook tell the main session to check and archive a completed item', () =>
		world(async ({ store, complete, add, hook }) => {
			const id = add('Check me');
			assert.equal((await complete({ id, note: 'fine' })).status, 200);
			const reminder = hook('remind', { session_id: MAIN, prompt: 'hi' }).stdout;
			assert.match(reminder, new RegExp(`${id}.*THE USER MARKED THIS COMPLETE: "fine": nothing to change.*pending\\.ts" --plan alpha done ${id}`));
			const stop = parseJson<StopHookReply>(hook('finish-check', { session_id: MAIN }).stdout);
			assert.match(stop.reason ?? '', new RegExp(`the USER MARKED ${id} COMPLETE \\(Check me: "fine"\\)`));
			assert.deepEqual([store.readItem(id)?.status, store.readItem(id)?.outcome], ['pickup', 'user-complete']);
		}));

	test("pending.ts done archives it as the user's completion: outcome user-closed, the user's note as the reason", () =>
		world(async ({ store, complete, add, cli }) => {
			const id = add('Archive me');
			assert.equal((await complete({ id, note: 'approved' })).status, 200);
			const done = cli('pending', 'done', id);
			assert.equal(done.status, 0, done.stderr);
			const item = defined(store.readItem(id), 'item');
			assert.deepEqual([item.status, item.outcome, item.reason], ['done', 'user-closed', 'approved']);
		}));

	test('an archived, already-complete or unknown item is refused, and only a guarded POST is accepted', () =>
		world(async ({ store, complete, add, origin }) => {
			const archived = add('Twice');
			assert.equal((await complete({ id: archived })).status, 200);
			const again = await complete({ id: archived });
			assert.equal(again.status, 409);
			assert.match((await jsonBody<ErrorReply>(again)).error ?? '', /already marked complete/);
			assert.ok(store.markDone(archived).ok);
			const gone = await complete({ id: archived });
			assert.equal(gone.status, 409);
			assert.match((await jsonBody<ErrorReply>(gone)).error ?? '', /already archived/);
			assert.equal((await complete({ id: 'no-such-item-xx' })).status, 404);
			const noHeader = await fetch(`${origin}/api/pending/move`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ plan: 'alpha', to: 'close', id: add('Guard') }) });
			assert.equal(noHeader.status, 403);
		}));
});
