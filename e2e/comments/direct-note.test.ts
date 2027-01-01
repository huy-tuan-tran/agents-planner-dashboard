// "Send to agent now" beside "Add comment": POST /api/comments/direct types the user's own note, with a pointer to the place, into the main
// session at once and saves it as a closed direct comment (no review item).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { readUserMessage } from '@agent-planner/core/storage/user-messages.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { DeliveryReply, ErrorReply, FakeCall } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import type { PendingStore } from '@agent-planner/core/types/review-items.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-direct-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
const fakeOrca = path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts');

type World = {
	dir: string;
	direct: (body: Record<string, unknown>, extraHeaders?: Record<string, string>) => Promise<Response>;
	sends: () => FakeCall[];
	store: PendingStore;
	origin: string;
	commentsPath: string;
	base: string;
};

async function world(run: (world: World) => Promise<void>, { registered = true, screen = [] as string[] } = {}) {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const hooks = mkdtempSync(path.join(tmp, 'hooks-'));
	const projects = mkdtempSync(path.join(tmp, 'proj-'));
	mkdirSync(path.join(projects, 'p1'));
	const transcript = path.join(projects, 'p1', `${MAIN}.jsonl`);
	const fakeLog = path.join(base, 'orca-calls.log');
	writeFileSync(transcript, '{}\n');
	if (registered) writeTestRegistry(hooks, { plans: { alpha: { sessionId: MAIN, terminal: HANDLE } }, workers: [] });
	const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
	writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'a-1', title: 'First task', status: 'pending' }], findings: [], log: [] }));
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const env = { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_REPO_ROOT: mkdtempSync(path.join(tmp, 'repo-')), DASHBOARD_ORCA_BIN: fakeOrca, DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_HANDLE: HANDLE, FAKE_TRANSCRIPT: transcript, FAKE_SCREEN: JSON.stringify(screen) };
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
		const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
		const direct = (body: Record<string, unknown>, extraHeaders: Record<string, string> = {}) => fetch(`${origin}/api/comments/direct`, { method: 'POST', headers: { ...headers, ...extraHeaders }, body: JSON.stringify({ plan: 'alpha', ...body }) });
		const sends = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send') : []);
		const store = createPendingStore({ root: dir, useDb: false });
		await run({ dir, direct, sends, store, origin, commentsPath: path.join(dir, 'comments.jsonl'), base });
	} finally {
		child.kill();
	}
}

describe('POST /api/comments/direct', () => {
	test('over an open question nothing is typed or saved, and the reply says why', () =>
		world(async ({ direct, sends, commentsPath }) => {
			const res = await direct({ doc: 'state:tasks:a-1', block: 0, text: 'Please use the old padding here.' });
			assert.equal(res.status, 409);
			assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /question or a permission prompt/);
			assert.deepEqual(sends(), []);
			assert.equal(existsSync(commentsPath), false);
		}, { screen: ['Do you want to proceed?', '❯ 1. Yes', '  2. No'] }));

	test('types the note and the place into the main session once, saves it as a closed direct comment (no review item) and names its id for the reply', () =>
		world(async ({ dir, direct, sends, store, commentsPath, base }) => {
			const res = await direct({ doc: 'state:tasks:a-1', block: 0, quote: 'the selected words', text: 'Please use the old padding here.' });
			assert.equal(res.status, 200);
			assert.equal((await jsonBody<DeliveryReply>(res)).sent, true);
			const typed = sends();
			assert.equal(typed.length, 1, 'exactly one message');
			const text = JSON.stringify(typed);
			assert.match(text, /Direct note from the user \(plan alpha\) on task a-1 \(\\"First task\\"\)\. Look at: plan\.ts --plan alpha show a-1/);
			assert.match(text, /Selected text: \\"the selected words\\"\./);
			assert.match(text, /Note: Please use the old padding here\. Comment c_[a-z0-9]+: answer it by running comments\.ts --plan alpha reply c_[a-z0-9]+ \\"<your answer>\\" --session <your session id>.* \[direct:[0-9a-f]{6}\]/);
			const saved = foldComments(readFileSync(commentsPath, 'utf8'));
			assert.equal(saved.length, 1, 'one comment was saved');
			assert.deepEqual([saved[0]?.kind, saved[0]?.status, saved[0]?.text, saved[0]?.doc], ['direct', 'resolved', 'Please use the old padding here.', 'state:tasks:a-1']);
			assert.match(text, new RegExp(`reply ${saved[0]?.id}`));
			// The note is the user's own words: recorded in the ledger under its c_ id, so `pending.ts answered <card> --user-msg <c_ id>` can cite it.
			const recorded = readUserMessage(path.join(base, '.runtime'), 'alpha', defined(saved[0], 'comment').id);
			assert.ok(recorded.ok, recorded.ok ? '' : recorded.reason);
			assert.deepEqual([recorded.ok && recorded.message.channel, recorded.ok && recorded.message.doc, recorded.ok && recorded.message.text], ['comment', 'state:tasks:a-1', 'Please use the old padding here.']);
			assert.deepEqual(store.scanWithArchive(), [], 'no review item was created');
			const event = defined(readTraceEvents(dir).find((entry) => entry.action === 'comment.direct'), 'event');
			assert.deepEqual([event.actor, event.target], ['user', 'state:tasks:a-1']);
		}));

	test('sends without a note: the place, and a line saying the user wrote none', () =>
		world(async ({ direct, sends }) => {
			const res = await direct({ doc: 'state:tasks:a-1', block: 0, quote: '', text: '   ' });
			assert.equal(res.status, 200);
			const typed = sends();
			assert.equal(typed.length, 1);
			const text = JSON.stringify(typed);
			assert.match(text, /on task a-1 .*Look at: plan\.ts --plan alpha show a-1/);
			assert.match(text, /The user sent it without a note: look at it and act on what it asks\. \[direct:[0-9a-f]{6}\]/);
			assert.doesNotMatch(text, /Note: /);
		}));

	test('works on a review item and a whole document place, with a block number', () =>
		world(async ({ direct, sends, store, origin }) => {
			const id = store.addItem({ kind: 'review', title: 'Item', body: 'Body', trace: 'tr_x0000000001', session: 's' });
			for (let attempt = 0; attempt < 40; attempt += 1) {
				if ((await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=alpha`))).pending.some((item) => item.id === id)) break;
				await new Promise((resolve) => setTimeout(resolve, 100)); // the server lists pending items on a 2 s poll
			}
			assert.equal((await direct({ doc: `pending:${id}`, block: 2, quote: '', text: 'Looks wrong' })).status, 200);
			const typed = defined(sends()?.[0]?.[5], 'typed');
			assert.equal(typed.replace(/ Comment c_[a-z0-9]+: answer it by running .*\[direct:[0-9a-f]{6}\]$/, ''), `Direct note from the user (plan alpha) on review item ${id} ("Item"), now in Pending review. Look at: pending.ts --plan alpha list  (file plans/alpha/pending/${id}.md). It is still in Pending review: change it in place with pending.ts --plan alpha edit ${id} --body-file <path> --trace new (the same item: it keeps its id, link and comments). Place: block 2. Note: Looks wrong`);
		}));

	test('an ask card never gets its note in the main session: refused (the page sends it to the Brainstorm session), nothing typed; a review card still does', () =>
		world(async ({ direct, sends, store, origin }) => {
			const ask = store.addItem({ kind: 'ask', title: 'What runs?', body: 'What runs at startup?', trace: 'tr_x0000000004', session: 'dashboard-server' });
			const review = store.addItem({ kind: 'review', title: 'Item', body: 'Body', trace: 'tr_x0000000005', session: 's' });
			for (let attempt = 0; attempt < 40; attempt += 1) {
				if ((await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=alpha`))).pending.some((item) => item.id === review)) break;
				await new Promise((resolve) => setTimeout(resolve, 100)); // the server lists pending items on a 2 s poll
			}
			assert.equal((await direct({ doc: `pending:${review}`, block: 0, quote: '', text: 'Looks wrong' })).status, 200);
			assert.equal(sends().length, 1, 'the review card reached the main session');
			const res = await direct({ doc: `pending:${ask}`, block: 0, quote: '', text: 'And at shutdown?' });
			assert.equal(res.status, 409);
			assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /ask card goes to the Brainstorm session, not the main session/);
			assert.equal(sends().length, 1, 'still only the review card\'s note: nothing of the ask card was typed into the main session');
		}));

	test('on a review item it is only for one still in Pending review: Ready for pickup and Archived are refused, nothing typed', () =>
		world(async ({ direct, sends, store, origin }) => {
			const pickup = store.addItem({ kind: 'review', title: 'In pickup', body: 'Body', trace: 'tr_x0000000002', session: 's' });
			const archived = store.addItem({ kind: 'review', title: 'Archived', body: 'Body', trace: 'tr_x0000000003', session: 's' });
			assert.ok(store.moveToPickup(pickup).ok);
			assert.ok(store.moveToPickup(archived).ok);
			assert.ok(store.markDone(archived).ok);
			for (let attempt = 0; attempt < 40; attempt += 1) {
				const state = await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=alpha`));
				if (state.pending.some((item) => item.id === archived && item.status === 'done') && state.pending.some((item) => item.id === pickup && item.status === 'pickup')) break;
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			for (const id of [pickup, archived]) {
				const res = await direct({ doc: `pending:${id}`, block: 0, text: 'fix this' });
				assert.equal(res.status, 409, id);
				assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /only for a review item still in Pending review/);
			}
			assert.deepEqual(sends(), []);
			assert.equal((await direct({ doc: 'state:tasks:a-1', text: 'other places still work' })).status, 200);
		}));

	test('the text is one clean line: newlines and control characters are removed, an over-long quote is cut', () =>
		world(async ({ direct, sends }) => {
			const res = await direct({ doc: 'state:tasks:a-1', block: 0, quote: `${'q'.repeat(400)}\nnext`, text: 'line one\nline two\u0007\r\ttabbed' });
			assert.equal(res.status, 200);
			const typed = JSON.stringify(sends());
			assert.match(typed, /line one line two tabbed/);
			assert.doesNotMatch(typed, /line one\\n|\\u0007|\\r|\\t/);
			assert.ok(!/q{161}/.test(typed), 'the quote is cut at 160 characters');
			assert.ok(/q{160}/.test(typed), 'but 160 characters of it are kept');
		}));

	test('refused with nothing typed: an unknown plan or document (the POST guard is covered in hardening.test.ts)', () =>
		world(async ({ direct, sends }) => {
			assert.equal((await direct({ plan: 'nope', doc: 'state:tasks:a-1', text: 'x' })).status, 400);
			assert.equal((await direct({ doc: 'state:tasks:ghost', text: 'x' })).status, 400);
			assert.equal((await direct({ doc: '../../etc/passwd', text: 'x' })).status, 400);
			assert.deepEqual(sends(), []);
		}));

	test('no live registered main session: refused with the reason, nothing typed, nothing saved', () =>
		world(async ({ direct, sends, commentsPath }) => {
			const res = await direct({ doc: 'state:tasks:a-1', text: 'hello' });
			assert.equal(res.status, 409);
			assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /no main session is registered/);
			assert.deepEqual(sends(), []);
			assert.ok(!existsSync(commentsPath));
		}, { registered: false }));

	test('rate limited: a second note straight after the first waits', () =>
		world(async ({ direct, sends }) => {
			assert.equal((await direct({ doc: 'state:tasks:a-1', text: 'one' })).status, 200);
			assert.equal((await direct({ doc: 'state:tasks:a-1', text: 'two' })).status, 429);
			assert.equal(sends().length, 1);
		}));
});
