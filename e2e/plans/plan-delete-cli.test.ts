// plans.ts delete / deleted / restore and status done: deleting is a move, and everything in flight blocks it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { deleteBlockers } from '@agent-planner/core/domain/plan-delete.ts';
import { createPlan, listDeletedPlans, listPlanIds, planFootprint, readPlanMeta, restorePlan } from '@agent-planner/core/storage/plans.ts';
import type { PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = mkdtempSync(path.join(tmpdir(), 'dashboard-plan-delete-'));
const hooks = path.join(base, 'hooks');
mkdirSync(hooks, { recursive: true });
afterAll(() => rmSync(base, { recursive: true, force: true }));
const plans = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plans.ts'), ...args, '--trace', 'new'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_CODE_SESSION_ID: 'sess-1' } });

test('status done, then delete moves the plan, restore brings it back', () => {
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	assert.equal(plans('status', 'alpha', 'done').status, 0);
	assert.equal(readPlanMeta(path.join(base, 'plans', 'alpha')).status, 'done');
	assert.match(plans('list').stdout, /alpha {2}Alpha \(done\)/);
	assert.equal(plans('delete', 'alpha').status, 2, '--yes is required');
	assert.equal(plans('delete', 'tera', '--yes').status, 2, 'the built-in plan has no folder to move');
	const out = plans('delete', 'alpha', '--yes');
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /moved plan alpha to plans\/_deleted\/alpha-\d{14}/);
	assert.ok(!existsSync(path.join(base, 'plans', 'alpha')));
	const { name } = defined(listDeletedPlans(base)[0], 'the deleted plan');
	assert.match(plans('deleted').stdout, new RegExp(name));
	assert.equal(plans('restore', 'nope').status, 1);
	assert.equal(plans('restore', name).status, 0);
	assert.ok(existsSync(path.join(base, 'plans', 'alpha', 'state.json')));
	assert.equal(listDeletedPlans(base).length, 0);
});

test('blockers: a live main session, items in pickup and open comments; the registry entry goes with a deleted plan', () => {
	const dir = createPlan(base, { id: 'beta', title: 'Beta' });
	writeFileSync(path.join(dir, 'pickup', '20261014-review-x.md'), '---\nkind: review\ntitle: X\n---\nb');
	writeFileSync(path.join(dir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'pending:20261014-review-x', block: 0, quote: '', text: 't', at: '2026-01-01T00:00:00Z' })}\n`);
	assert.equal(deleteBlockers({ dir, mainSession: { sessionId: 'abcdef12-1111-2222-3333-444444444444', terminal: null, registeredAt: '', engine: 'chat', hostPid: process.pid } }).length, 3);
	const refused = plans('delete', 'beta', '--yes');
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /in pickup[\s\S]*open comment/);
	assert.ok(existsSync(dir));
	rmSync(path.join(dir, 'pickup', '20261014-review-x.md'));
	writeFileSync(path.join(dir, 'comments.jsonl'), '');
	writeTestRegistry(hooks, { plans: { beta: { sessionId: 'abcdef12-1111-2222-3333-444444444444' }, other: { sessionId: 'abcdef12-1111-2222-3333-444444444445' } }, workers: [] });
	assert.equal(plans('delete', 'beta', '--yes').status, 0);
	const registry = parseJson<SessionRegistry>(readFileSync(path.join(hooks, 'sessions.json'), 'utf8'));
	assert.deepEqual(Object.keys(registry.plans), ['other']);
	assert.equal(planFootprint(base, 'gamma').archived, 0);
	assert.throws(() => restorePlan(base, '../x'), /folder name/);
	assert.ok(readdirSync(path.join(base, 'plans', '_deleted')).some((entry) => entry.startsWith('beta-')));
});

test('a plan whose id happens to be "tera" behaves like any other plan: done, delete and restore all work', () => {
	const tera = createPlan(base, { id: 'tera', title: 'Tera' });
	assert.ok(listPlanIds(base).includes('tera'));
	assert.equal(plans('status', 'tera', 'done').status, 0);
	assert.equal(readPlanMeta(tera).status, 'done');
	assert.equal(plans('delete', 'tera', '--yes').status, 0);
	assert.ok(!listPlanIds(base).includes('tera'), 'no longer listed');
	const refused = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), 'list'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
	assert.equal(refused.status, 2, 'a CLI without --plan no longer writes into the dashboard folder');
	assert.match(refused.stderr, /unknown plan "tera"/);
	const name = defined(listDeletedPlans(base).find((entry) => entry.id === 'tera'), 'the deleted tera plan').name;
	assert.equal(plans('restore', name).status, 0);
	assert.ok(listPlanIds(base).includes('tera'));
	assert.equal(readPlanMeta(tera).status, 'done', 'it comes back as it was');
});

test('delete refuses while the plan\'s chat host runs, and goes ahead once it has exited', () => {
	const dir = createPlan(base, { id: 'gamma', title: 'Gamma' });
	const chatSession = (hostPid: number) => ({ plans: { gamma: { sessionId: 'abcdef12-1111-2222-3333-444444444446', engine: 'chat' as const, hostPid } }, workers: [] });
	writeTestRegistry(hooks, chatSession(process.pid));
	const refused = plans('delete', 'gamma', '--yes');
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /main session is alive/);
	assert.match(plans('list').stdout, /gamma {2}Gamma +\| main abcdef12 \(alive\)/);
	assert.ok(existsSync(dir));
	writeTestRegistry(hooks, chatSession(defined(spawnSync(process.execPath, ['-e', '']).pid, 'the exited child pid')));
	const moved = plans('delete', 'gamma', '--yes');
	assert.equal(moved.status, 0, moved.stderr);
	assert.ok(!existsSync(dir));
});

test("delete refuses while a peer of the plan still counts; once its tasks are done it goes, and its peers and their early links leave the registry with it", () => {
	const dir = createPlan(base, { id: 'peered', title: 'Peered' });
	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: 't1', status: 'running', title: 't1' }] }));
	const main = 'abcdef12-1111-2222-3333-444444444450';
	const peer = (key: string, plan: string): PeerEntry => ({ key, owner: { kind: 'project', id: 'apd' }, role: 'task-peer', plan, taskPlan: plan, tasks: ['t1'], dispatchIds: ['ctx_1'], orcaTask: `task_${key.slice(0, 4)}`, worktree: 'current', mode: 'terminal', openedBy: main, openedAt: '2026-11-23T10:00:00Z', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [] });
	const mine = peer('a'.repeat(32), 'peered');
	const other = peer('b'.repeat(32), 'elsewhere');
	writeTestRegistry(hooks, { plans: {}, projects: { apd: { sessionId: main, peers: { [mine.key]: mine, [other.key]: other }, peerLinks: { [main.replace('50', '51')]: { sessionId: main.replace('50', '51'), orcaTask: mine.orcaTask, at: '' }, [main.replace('50', '52')]: { sessionId: main.replace('50', '52'), orcaTask: other.orcaTask, at: '' } } } }, workers: [] });
	const refused = plans('delete', 'peered', '--yes');
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /a peer still works on it \(aaaaaaaa t1\): let it finish \(peers\.ts status\) first/);
	assert.ok(existsSync(dir));

	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: 't1', status: 'done', title: 't1' }] }));
	const deleted = plans('delete', 'peered', '--yes');
	assert.equal(deleted.status, 0, deleted.stderr);
	const registry = parseJson<SessionRegistry>(readFileSync(path.join(hooks, 'sessions.json'), 'utf8'));
	assert.deepEqual(Object.keys(registry.projects.apd?.peers ?? {}), [other.key], "only the deleted plan's peer leaves");
	assert.deepEqual(Object.values(registry.projects.apd?.peerLinks ?? {}).map((link) => link.orcaTask), [other.orcaTask], 'with the early link that named it');
});
