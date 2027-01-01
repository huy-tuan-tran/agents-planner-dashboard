// Complete session on a session summary card: the store's request stamp, Mark read refused after it, the close with a Results section, and the closer
// (`remind.ts --complete-summary`) that only closes a summary of the session's own project, only after the user's click and its matching trace line.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { completeSummaryCard } from '@agent-planner/core/integrations/session-summary-write.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-complete-session-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const caller = { session: 'test-session', trace: 'tr_testtrace01' };

const storeIn = () => createPendingStore({ root: mkdtempSync(path.join(tmp, 'store-')), dbPath: '', useDb: false });

describe('the store', () => {
	test('requestCompleteSession stamps a summary and leaves it where it is; a second request, another kind and a bad id are refused', () => {
		const store = storeIn();
		const id = store.addItem({ kind: 'summary', title: 'Session summary: alpha (status)', body: 'Body', trace: 'tr_testtrace01' });
		const first = store.requestCompleteSession(id);
		assert.ok(first.ok);
		const card = defined(store.readItem(id), 'the card');
		assert.deepEqual([card.status, card.completeSessionRequested], ['pending', first.ok ? first.at : '']);
		assert.deepEqual([store.requestCompleteSession(id).ok, store.requestCompleteSession(id).status], [false, 409]);
		const review = store.addItem({ kind: 'review', title: 'Work', body: 'B' });
		assert.equal(store.requestCompleteSession(review).status, 400);
		assert.equal(store.requestCompleteSession('../x').status, 400);
		assert.equal(store.requestCompleteSession('20260101-summary-none').status, 404);
	});

	test('Mark read is refused once Complete session was pressed, and the card stays', () => {
		const store = storeIn();
		const id = store.addItem({ kind: 'summary', title: 'Session summary: alpha (status)', body: 'Body' });
		assert.ok(store.requestCompleteSession(id).ok);
		const read = store.markRead(id);
		assert.deepEqual([read.ok, read.status], [false, 409]);
		assert.equal(store.readItem(id)?.status, 'pending');
	});

	test('completeSummary appends the Results and archives as session-completed, but only after the click, and only a summary', () => {
		const store = storeIn();
		const id = store.addItem({ kind: 'summary', title: 'Session summary: alpha (status)', body: 'Body' });
		assert.deepEqual([store.completeSummary(id, { result: 'done' }).ok, store.completeSummary(id, { result: 'done' }).status], [false, 409]);
		assert.ok(store.requestCompleteSession(id).ok);
		assert.equal(store.completeSummary(id, { result: '   ' }).status, 400);
		assert.ok(store.completeSummary(id, { result: 'Docs: 3 files\nEval: same' }).ok);
		const archived = defined(store.readItem(id), 'the archived card');
		assert.deepEqual([archived.status, archived.outcome], ['done', 'session-completed']);
		assert.match(archived.body, /^Body\n\n## Results of Complete session\n\nDocs: 3 files\nEval: same$/);
		const review = store.addItem({ kind: 'review', title: 'Work', body: 'B' });
		assert.equal(store.completeSummary(review, { result: 'x' }).status, 400);
	});
});

describe('the closer (remind.ts --complete-summary)', () => {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	createProject(base, { id: 'proj', title: 'Proj', ...caller });
	createPlan(base, { id: 'alpha', title: 'Alpha plan' });
	addPlans(base, 'proj', ['alpha'], caller);
	const dir = extraPlanDir(base, 'alpha');
	mkdirSync(dir, { recursive: true });
	const store = createPendingStore({ root: dir, dbPath: '', useDb: false });
	const click = (id: string, backed = true) => {
		const stamped = store.requestCompleteSession(id);
		assert.ok(stamped.ok);
		if (backed && stamped.ok) appendTraceEvent(dir, { trace: 'tr_testtrace01', plan: 'alpha', actor: 'user', session: null, action: 'complete-session.request', target: `pending:${id}`, detail: `${stamped.at} Session summary` });
	};
	const close = (item: string, project = 'proj') => completeSummaryCard({ dataDir: base, projectId: project, item, result: 'Docs: ok', sessionId: 's1' });

	test('closes a summary the user pressed Complete session on, with the Results, and writes one main-session trace line', () => {
		const id = store.addItem({ kind: 'summary', title: 'Session summary: alpha (status)', body: 'Body', trace: 'tr_testtrace01' });
		click(id);
		assert.deepEqual(close(id), { plan: 'alpha', item: id, title: 'Session summary: alpha (status)' });
		assert.equal(store.readItem(id)?.outcome, 'session-completed');
	});

	test('refuses a summary nobody pressed Complete session on, a stamp the server did not trace, another kind, an archived card and an unknown id', () => {
		const plain = store.addItem({ kind: 'summary', title: 'Session summary: alpha (paused)', body: 'B' });
		assert.throws(() => close(plain), /did not press Complete session/);
		const forged = store.addItem({ kind: 'summary', title: 'Session summary: alpha (done)', body: 'B' });
		click(forged, false);
		assert.throws(() => close(forged), /no matching Complete session click/);
		const review = store.addItem({ kind: 'review', title: 'Work', body: 'B' });
		assert.throws(() => close(review), /not a session summary/);
		const read = store.addItem({ kind: 'summary', title: 'Session summary: alpha (read)', body: 'B' });
		assert.ok(store.markRead(read).ok);
		assert.throws(() => close(read), /already archived/);
		assert.throws(() => close('20260101-summary-none'), /no summary/);
	});

	test('refuses while wrap-up work is open (a running task, a task started or a question or ticket card filed since the click) and closes once it is finished', () => {
		const id = store.addItem({ kind: 'summary', title: 'Session summary: alpha (all done)', body: 'B', trace: 'tr_testtrace01' });
		click(id);
		const planFile = path.join(dir, 'plan.json');
		const manifest = existsSync(planFile) ? (JSON.parse(readFileSync(planFile, 'utf8')) as object) : {};
		const writeTasks = (tasks: unknown[]) => writeFileSync(planFile, JSON.stringify({ ...manifest, tasks }));
		const later = new Date(Date.now() + 60_000).toISOString();
		writeTasks([{ id: 'old', title: 'Long running', status: 'running', updatedAt: '2020-01-01T00:00:00.000Z' }, { id: 'fix', title: 'Lesson fix', status: 'todo', updatedAt: later }]);
		assert.throws(() => close(id), /stays "Completing session".*task old in alpha \(running\).*task fix in alpha \(todo\)/);
		writeTasks([{ id: 'old', title: 'Long running', status: 'done', updatedAt: later }, { id: 'fix', title: 'Lesson fix', status: 'done', updatedAt: later }]);
		Bun.sleepSync(5);
		const question = store.addItem({ kind: 'question', title: 'Fix the stale cases', body: 'Q' });
		assert.throws(() => close(id), /question card .* in alpha: Fix the stale cases/);
		assert.ok(store.discard(question).ok);
		assert.equal(close(id).item, id);
	});
});
