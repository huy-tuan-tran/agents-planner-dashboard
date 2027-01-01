// The "all done" trigger of the session summary: one card per all-done state while the user's switch is on, none with a task still open.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, test } from 'bun:test';
import { writeAllDoneSummary } from '@agent-planner/core/integrations/all-done-summary.ts';
import { autopilotSwitchPath } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { AutopilotSwitchFile } from '@agent-planner/core/storage/autopilot-switch.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan, extraPlanDir, setPlanStatus } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-all-done-')));
afterAll(() => {
	rmSync(tmp, { recursive: true, force: true });
});

const caller = { session: 'test-session', trace: 'tr_testtrace01' };

describe('writeAllDoneSummary', () => {
	let base: string;
	let stateDir: string;
	let repo: string;
	const switchFile = (on: boolean) => {
		const file = autopilotSwitchPath(stateDir, 'proj');
		mkdirSync(path.dirname(file), { recursive: true });
		const content: AutopilotSwitchFile = { v: 1, on, since: '2026-12-01T09:00:00.000Z', nonce: 'a'.repeat(32), plan: 'alpha', takes: [] };
		writeFileSync(file, JSON.stringify(content));
	};
	const tasks = (dir: string, list: { id: string; status: string; updatedAt?: string }[]) => writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: list.map((task) => ({ title: `Task ${task.id}`, ...task })) }));
	const planTasks = (list: { id: string; status: string; updatedAt?: string }[]) => tasks(extraPlanDir(base, 'alpha'), list);
	const projectTasks = (list: { id: string; status: string; updatedAt?: string }[]) => tasks(projectDir(base, 'proj'), list);
	const run = () => writeAllDoneSummary({ dataDir: base, stateDir, projectId: 'proj', repoRoot: repo });
	const cards = (dir: string) => createPendingStore({ root: dir, dbPath: '', useDb: false }).scanWithArchive().filter((item) => item.kind === 'summary');

	beforeEach(() => {
		base = mkdtempSync(path.join(tmp, 'base-'));
		stateDir = mkdtempSync(path.join(tmp, 'state-'));
		repo = mkdtempSync(path.join(tmp, 'repo-'));
		createProject(base, { id: 'proj', title: 'Proj', ...caller });
		createPlan(base, { id: 'alpha', title: 'Alpha plan' });
		addPlans(base, 'proj', ['alpha'], caller);
		switchFile(true);
	});

	test('fires once when the last task is done, titled all done, and a second Stop writes nothing', () => {
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }]);
		const written = defined(run(), 'the card');
		assert.equal(written.title, 'Session summary: alpha (all done)');
		assert.equal(cards(extraPlanDir(base, 'alpha')).length, 1);
		assert.match(defined(cards(extraPlanDir(base, 'alpha'))[0], 'card').body, /every task of the project is done/);
		assert.equal(run(), null);
		assert.equal(cards(extraPlanDir(base, 'alpha')).length, 1);
		assert.equal(readFileSync(path.join(stateDir, 'session-summary', 'proj.all-done'), 'utf8').trim(), '2026-12-02T10:00:00.000Z');
	});

	test('a task that opens and finishes later makes a new all-done state: the unread card is updated in place and now covers the new work too', () => {
		const later = new Date(Date.now() + 60000).toISOString();
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }]);
		const first = defined(run(), 'first card');
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }, { id: '2', status: 'running', updatedAt: later }]);
		assert.equal(run(), null);
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }, { id: '2', status: 'done', updatedAt: later }]);
		const second = defined(run(), 'second write');
		assert.equal(second.item, first.item, 'one unread card per autopilot session: updated, not a second card');
		assert.equal(cards(extraPlanDir(base, 'alpha')).length, 1);
		const body = defined(cards(extraPlanDir(base, 'alpha')).find((card) => card.id === second.item), 'the card').body;
		assert.match(body, /Tasks done \| 2\n/);
		assert.match(body, /alpha[^\n]* \| 2 \| 2\n/);
	});

	test('once the user marked the card read, the next all-done state files a new card covering only the new work', () => {
		const later = new Date(Date.now() + 60000).toISOString();
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }]);
		const first = defined(run(), 'first card');
		assert.equal(createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false }).markRead(first.item).ok, true);
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }, { id: '2', status: 'done', updatedAt: later }]);
		const second = defined(run(), 'second card');
		assert.notEqual(second.item, first.item);
		const body = defined(cards(extraPlanDir(base, 'alpha')).find((card) => card.id === second.item), 'second card').body;
		assert.match(body, /Tasks done \| 1\n/);
		assert.match(body, /alpha[^\n]* \| 1 \| 1\n/);
	});

	test('a project with one running task writes nothing, and a draft task does not count as open', () => {
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }, { id: '2', status: 'running' }]);
		assert.equal(run(), null);
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }, { id: '2', status: 'draft' }]);
		assert.ok(run());
	});

	test("the project's own tasks count: one open blocks the card, and a project with only its own tasks done gets it in the project's inbox", () => {
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }]);
		projectTasks([{ id: 'imp-1', status: 'ready' }]);
		assert.equal(run(), null);
		projectTasks([{ id: 'imp-1', status: 'done', updatedAt: '2026-12-04T10:00:00.000Z' }]);
		const written = defined(run(), 'the card');
		assert.equal(written.title, 'Session summary: alpha, proj (all done)');
		assert.equal(written.plan, 'proj');
		assert.match(defined(cards(projectDir(base, 'proj'))[0], 'card').body, /Project tasks \| 1 \| 1\n/);
	});

	test('a plan that is already done is covered when its work falls in the window, and a plan with no task in the window is not', () => {
		const beta = createPlan(base, { id: 'beta', title: 'Beta plan' });
		createPlan(base, { id: 'gamma', title: 'Gamma plan' });
		addPlans(base, 'proj', ['beta', 'gamma'], caller);
		tasks(beta, [{ id: 'b-1', status: 'done', updatedAt: '2026-12-03T10:00:00.000Z' }]);
		tasks(extraPlanDir(base, 'gamma'), [{ id: 'g-1', status: 'done', updatedAt: '2026-11-01T10:00:00.000Z' }]);
		setPlanStatus(beta, 'done');
		setPlanStatus(extraPlanDir(base, 'gamma'), 'done');
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }]);
		const written = defined(run(), 'the card');
		assert.equal(written.title, 'Session summary: alpha, beta (all done)');
		assert.match(defined(cards(projectDir(base, 'proj'))[0], 'card').body, /beta: Beta plan \| 1 \| 1\n/);
	});

	test('a project with no task, and a switch that is off write nothing', () => {
		assert.equal(run(), null);
		planTasks([{ id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }]);
		switchFile(false);
		assert.equal(run(), null);
		assert.equal(cards(extraPlanDir(base, 'alpha')).length, 0);
	});

	describe('after a Complete session wrap-up closed the card', () => {
		const alphaStore = () => createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
		const first = { id: '1', status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' };
		const complete = (item: string) => {
			assert.equal(alphaStore().requestCompleteSession(item).ok, true);
			// the wrap-up's own tasks finish after the click and before the card is closed
			planTasks([first, { id: 'wrap-1', status: 'done', updatedAt: new Date().toISOString() }]);
			assert.equal(alphaStore().completeSummary(item, { result: 'wrap-up done' }).ok, true);
		};

		test("the wrap-up's own tasks, done after the click and before the close, file no new card", () => {
			planTasks([first]);
			const card = defined(run(), 'first card');
			complete(card.item);
			assert.equal(run(), null);
			assert.equal(cards(extraPlanDir(base, 'alpha')).length, 1);
		});

		test('a task started after the close and then done files a new card whose window starts where the completed card ended', () => {
			planTasks([first]);
			const card = defined(run(), 'first card');
			complete(card.item);
			const completed = defined(cards(extraPlanDir(base, 'alpha')).find((item) => item.id === card.item), 'completed card');
			const later = new Date(Date.now() + 60000).toISOString();
			planTasks([first, { id: 'wrap-1', status: 'done', updatedAt: completed.archivedAt }, { id: '2', status: 'running', updatedAt: later }]);
			assert.equal(run(), null, 'a task is open');
			planTasks([first, { id: 'wrap-1', status: 'done', updatedAt: completed.archivedAt }, { id: '2', status: 'done', updatedAt: later }]);
			const next = defined(run(), 'new card');
			assert.notEqual(next.item, card.item);
			const written = defined(cards(extraPlanDir(base, 'alpha')).find((item) => item.id === next.item), 'new card');
			assert.equal(written.windowFrom, completed.windowTo);
		});

		test('a card whose Complete session is pressed and not yet closed is not folded into or doubled', () => {
			planTasks([first]);
			const card = defined(run(), 'first card');
			assert.equal(alphaStore().requestCompleteSession(card.item).ok, true);
			planTasks([first, { id: 'wrap-1', status: 'done', updatedAt: new Date(Date.now() + 60000).toISOString() }]);
			assert.equal(run(), null);
			assert.equal(cards(extraPlanDir(base, 'alpha')).length, 1);
		});
	});
});
