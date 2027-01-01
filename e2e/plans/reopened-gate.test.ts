// plan.ts start / finish / set of a task whose autopilot choice the user reopened (apps/cli/src/addons/autopilot/reopened-gate.ts): refused while the card is back in
// Pending review, allowed once it is answered, and not touching a task with no reopened card.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import type { AutopilotSwitchFile } from '@agent-planner/core/storage/autopilot-switch.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/cli/plan.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-reopened-gate-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const caller = { session: 'test-session', trace: 'tr_testtrace01' };

function world(change: Record<string, string> = {}) {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const state = path.join(base, '.runtime');
	createProject(base, { id: 'proj', title: 'Proj', ...caller });
	createPlan(base, { id: 'alpha', title: 'alpha' });
	addPlans(base, 'proj', ['alpha'], caller);
	const env: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: base, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: 'test-session' };
	for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete env[key];
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, '--plan', 'alpha', ...args, '--trace', 'new'], { encoding: 'utf8', env });
	for (const id of ['t1', 't2']) {
		const added = run('task', 'add', '--id', id, '--phase', 'Phase 1', '--title', `Task ${id}`, '--owner', 'main', '--status', 'ready');
		assert.equal(added.status, 0, added.stderr);
	}
	const store = createPendingStore({ root: extraPlanDir(base, 'alpha'), dbPath: '', useDb: false });
	const item = store.addItem({ kind: 'question', title: 'Pick one', body: 'body', task: 't1', trace: caller.trace });
	const take = { item, plan: 'alpha', task: 't1', kind: 'design', option: 'A', optionsHash: 'h', progress: 'g', at: '2026-12-01T10:00:00.000Z', reopened: true as const, ...change };
	const file: AutopilotSwitchFile = { v: 1, on: false, since: '2026-12-01T09:00:00.000Z', nonce: 'c'.repeat(32), plan: '', takes: [take] };
	mkdirSync(path.join(state, 'autopilot'), { recursive: true });
	writeFileSync(path.join(state, 'autopilot', 'proj.json'), JSON.stringify(file));
	return { run, store, item };
}

describe('a task with a reopened autopilot choice', () => {
	test('start, finish and set to running or done are refused, naming the card and saying to wait for the user', () => {
		const w = world();
		for (const args of [['start', 't1'], ['finish', 't1', 'done it'], ['set', 't1', 'running', 'x'], ['set', 't1', 'done', 'x']]) {
			const result = w.run(...args);
			assert.equal(result.status, 2, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
			assert.ok(result.stderr.includes(w.item), result.stderr);
			assert.match(result.stderr, /Wait for the user's answer/);
		}
	});

	test('another task of the plan is not held', () => {
		const w = world();
		const result = w.run('start', 't2');
		assert.equal(result.status, 0, result.stderr);
	});

	test('once the user answered the card, the task may start', () => {
		const w = world();
		assert.equal(w.run('start', 't1').status, 2);
		const closed = w.store.discard(w.item, { outcome: 'resolved', reason: 'answered' });
		assert.equal(closed.ok, true);
		const result = w.run('start', 't1');
		assert.equal(result.status, 0, result.stderr);
	});
});

describe('a task whose autopilot merge the user reopened', () => {
	test('the refusal says to revert the merge commit with a signed revert first', () => {
		const sha = 'f'.repeat(40);
		const w = world({ kind: 'merge', option: `merge ${sha}`, commit: sha });
		const result = w.run('start', 't1');
		assert.equal(result.status, 2, result.stdout);
		assert.ok(result.stderr.includes(w.item), result.stderr);
		assert.ok(result.stderr.includes(`git revert -S -m 1 --no-edit ${sha}`), result.stderr);
	});
});
