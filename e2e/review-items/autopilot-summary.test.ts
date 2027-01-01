// `plans.ts status <plan> done` writes the autopilot summary card for the plan's unsummarized takes before it marks the plan done.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan, extraPlanDir, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import type { AutopilotSwitchFile } from '@agent-planner/core/storage/autopilot-switch.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/cli/plans.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-autopilot-done-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const caller = { session: 'test-session', trace: 'tr_testtrace01' };

function world(takes: { item: string; plan: string }[]) {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const state = mkdtempSync(path.join(tmp, 'state-'));
	createProject(base, { id: 'proj', title: 'Proj', ...caller });
	for (const id of ['alpha', 'beta']) createPlan(base, { id, title: id });
	addPlans(base, 'proj', ['alpha', 'beta'], caller);
	const file: AutopilotSwitchFile = {
		v: 1,
		on: false,
		since: '2026-12-01T09:00:00.000Z',
		nonce: 'b'.repeat(32),
		plan: '',
		takes: takes.map(({ item, plan }) => ({ item, plan, task: '', kind: 'routine', option: 'Keep it', optionsHash: 'h', progress: 'none', at: '2026-12-01T10:00:00.000Z' })),
	};
	mkdirSync(path.join(state, 'autopilot'));
	writeFileSync(path.join(state, 'autopilot', 'proj.json'), JSON.stringify(file));
	const env: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: base, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: 'test-session' };
	for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete env[key];
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, '--trace', 'new'], { encoding: 'utf8', env });
	const inbox = (plan: string) => createPendingStore({ root: extraPlanDir(base, plan), dbPath: '', useDb: false }).scanWithArchive().filter((item) => item.status === 'pending');
	const saved = () => parseJson<AutopilotSwitchFile>(readFileSync(path.join(state, 'autopilot', 'proj.json'), 'utf8'));
	return { base, run, inbox, saved };
}

describe('plans.ts status done with autopilot takes', () => {
	test('writes the plan\'s summary card, marks its takes, and leaves the other plan alone', () => {
		const w = world([{ item: 'q-1', plan: 'alpha' }, { item: 'q-2', plan: 'alpha' }, { item: 'q-3', plan: 'beta' }]);
		const done = w.run('status', 'alpha', 'done');
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /autopilot summary card .* lists 2 choices/);
		// The plan's session summary (written right after, reason done) folds the autopilot summary review card into itself: one unread card, whose body lists the choices.
		assert.equal(w.inbox('alpha').filter((item) => item.kind === 'review').length, 0);
		const card = defined(w.inbox('alpha').find((item) => item.kind === 'summary'), 'the session summary card');
		assert.match(card.body, /q-1/);
		assert.match(card.body, /q-2/);
		assert.doesNotMatch(card.body, /q-3/);
		assert.equal(readPlanMeta(extraPlanDir(w.base, 'alpha')).status, 'done');
		assert.deepEqual(w.saved().takes.map((take) => take.summarized), [true, true, undefined]);
		assert.equal(w.inbox('beta').length, 0);
	});

	test('a plan with no takes is marked done with no card', () => {
		const w = world([{ item: 'q-3', plan: 'beta' }]);
		const done = w.run('status', 'alpha', 'done');
		assert.equal(done.status, 0, done.stderr);
		assert.equal(w.inbox('alpha').length, 0);
		assert.equal(w.saved().takes[0]?.summarized, undefined);
	});
});
