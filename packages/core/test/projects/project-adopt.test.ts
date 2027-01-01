// planAdoption (packages/core/src/storage/project-adopt.ts) refusals that need no process: an umbrella whose main session runs in a dashboard
// chat session, one that is not a root plan or not quiet, and the caller's refusal for a chat host from before projects; and the registration
// applyAdoption carries to the project, peers included. The adoption through the CLI runs in e2e/projects/project-adopt.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { applyAdoption, planAdoption } from '@agent-planner/core/storage/project-adopt.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { failed, succeeded } from '@agent-planner/test-support/values.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-adopt-unit-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test('a live chat session refuses; a parked one moves; a waiting item refuses; the default id is the umbrella\'s', () => {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const state = path.join(base, '.runtime');
	createPlan(base, { id: 'impl', title: 'Umbrella' });
	writeFileSync(path.join(extraPlanDir(base, 'impl'), 'plan.json'), JSON.stringify({ tasks: [{ id: 'a', status: 'running', title: 'a' }] }));
	createPlan(base, { id: 'sub', title: 'Sub', subplanOf: { plan: 'impl', task: 'a' } });
	const session = 'abcdef12-1111-2222-3333-444444444444';
	writeTestRegistry(state, { plans: { impl: { sessionId: session, engine: 'chat', hostPid: process.pid } }, workers: [] });
	assert.match(failed(planAdoption(base, state, 'impl')).error, /runs in a dashboard chat session: stop it first/);
	writeTestRegistry(state, { plans: { impl: { sessionId: session, engine: 'chat' } }, workers: [] });
	const planned = succeeded(planAdoption(base, state, 'impl'));
	assert.deepEqual([planned.id, planned.title, planned.subplans.map((sub) => sub.id), planned.registration?.sessionId], ['impl', 'Umbrella', ['sub'], session]);
	writeFileSync(path.join(extraPlanDir(base, 'sub'), 'pending', '20261123-review-x.md'), '---\nkind: review\ntitle: X\n---\nb');
	assert.match(failed(planAdoption(base, state, 'impl')).error, /plan sub has review items waiting: 20261123-review-x \(to review\)/);
	assert.match(failed(planAdoption(base, state, 'impl', 'Bad id')).error, /project id must be/);
});

test('the refusal of a chat host from before projects (legacyChatHostRefusal, checked by the caller) refuses the adoption with it', () => {
	const base = mkdtempSync(path.join(tmp, 'legacy-'));
	const state = path.join(base, '.runtime');
	createPlan(base, { id: 'impl', title: 'Umbrella' });
	const refusal = 'plan "other" has a chat session started before projects existed: stop it first';
	assert.equal(failed(planAdoption(base, state, 'impl', '', refusal)).error, refusal);
	assert.equal(succeeded(planAdoption(base, state, 'impl', '', null)).id, 'impl');
});

test('the registration moves to the project with its Orca run, and each peer it opened is owned by the project in the same write', () => {
	const base = mkdtempSync(path.join(tmp, 'peers-'));
	const state = path.join(base, '.runtime');
	createPlan(base, { id: 'impl', title: 'Umbrella' });
	writeFileSync(path.join(extraPlanDir(base, 'impl'), 'plan.json'), JSON.stringify({ tasks: [{ id: 'a', status: 'running', title: 'a' }] }));
	createPlan(base, { id: 'sub', title: 'Sub', subplanOf: { plan: 'impl', task: 'a' } });
	const session = 'abcdef12-1111-2222-3333-444444444444';
	const key = 'a'.repeat(32);
	const peer = { key, owner: { kind: 'plan' as const, id: 'impl' }, role: 'task-peer' as const, plan: 'impl', taskPlan: 'sub', tasks: ['t1'], dispatchIds: ['ctx_0123456789ab'], worktree: 'current', mode: 'terminal' as const, openedBy: session, openedAt: '2026-11-23T00:00:00.000Z', trace: 'trace-1', state: 'opened' as const, sessionIds: [], transcriptPaths: [] };
	writeTestRegistry(state, { plans: { impl: { sessionId: session, terminal: null, project: 'stale', orcaRun: 'run_0123456789ab', peers: { [key]: peer } } }, workers: [] });
	applyAdoption(base, state, succeeded(planAdoption(base, state, 'impl', 'proj')), { session, trace: 'trace-1' });
	const registry = readRegistry(state);
	const moved = registry.projects.proj;
	assert.equal(registry.plans.impl, undefined);
	assert.deepEqual([moved?.sessionId, moved?.project, moved?.orcaRun], [session, undefined, 'run_0123456789ab']);
	assert.deepEqual(moved?.peers?.[key], { ...peer, owner: { kind: 'project', id: 'proj' } });
});
