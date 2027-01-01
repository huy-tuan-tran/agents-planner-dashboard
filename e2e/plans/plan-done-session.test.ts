// `plans.ts status <plan> done` ends the plan's registration in the session registry (packages/core/src/storage/sessions.ts,
// withoutPlanRegistration), so the lines stop naming a done plan's session; an entry that still holds peers is kept.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-plan-done-session-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const PLAN_SESSION = '863f2c92-3fb8-41d8-8605-5c02614831a7';
const OTHER = '33333333-aaaa-bbbb-cccc-000000000003';
const PEER_KEY = 'a'.repeat(32);

function setup() {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const hooks = path.join(base, '.runtime');
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createPlan(base, { id: 'beta', title: 'Beta' });
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: path.join(base, 'transcripts'), CLAUDE_CODE_SESSION_ID: OTHER };
	const status = (plan: string, value: string) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'plans.ts'), 'status', plan, value, '--trace', 'new'], { encoding: 'utf8', env });
	return { hooks, status };
}

describe('plans.ts status done ends the plan\'s registration', () => {
	test('done drops the plan\'s entry and keeps the other plans\'', () => {
		const { hooks, status } = setup();
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: PLAN_SESSION }, beta: { sessionId: OTHER } }, workers: [] });
		const result = status('alpha', 'done');
		assert.equal(result.status, 0, result.stderr);
		const registry = readRegistry(hooks);
		assert.equal(registry.plans.alpha, undefined);
		assert.equal(registry.plans.beta?.sessionId, OTHER);
	});

	test('another status leaves the registration alone', () => {
		const { hooks, status } = setup();
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: PLAN_SESSION } }, workers: [] });
		assert.equal(status('alpha', 'draft').status, 0);
		assert.equal(readRegistry(hooks).plans.alpha?.sessionId, PLAN_SESSION);
	});

	test('an entry that still holds peers is kept, peers and all', () => {
		const { hooks, status } = setup();
		const peer = { key: PEER_KEY, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', state: 'opened', plan: 'alpha', taskPlan: 'alpha', openedBy: PLAN_SESSION, tasks: ['1'] };
		writeTestRegistry(hooks, { plans: { alpha: { sessionId: PLAN_SESSION, peers: { [PEER_KEY]: peer } as never } }, workers: [] });
		assert.equal(status('alpha', 'done').status, 0);
		const kept = readRegistry(hooks).plans.alpha;
		assert.equal(kept?.sessionId, PLAN_SESSION);
		assert.deepEqual(Object.keys(kept?.peers ?? {}), [PEER_KEY]);
	});
});
