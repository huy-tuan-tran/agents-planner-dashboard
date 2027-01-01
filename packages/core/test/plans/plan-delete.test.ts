// deleteBlockers (packages/core/src/domain/plan-delete.ts): the main session blocks deleting while mainSessionLiveness says it is alive, which for a
// chat session means its host process runs. plans.ts delete and the page's delete run in e2e/plans/plan-delete-cli.test.ts and plan-management.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { deleteBlockers, peersOfPlan, withoutDeletedPlan } from '@agent-planner/core/domain/plan-delete.ts';
import type { PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const base = mkdtempSync(path.join(tmpdir(), 'dashboard-plan-delete-unit-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
const chatSession = (hostPid: number) => ({ sessionId: '11111111-aaaa-bbbb-cccc-000000000001', terminal: null, registeredAt: '', engine: 'chat' as const, hostPid });
const ALIVE = /main session is alive/;

test('a running chat host blocks deleting, whatever the transcript', () => {
	const blockers = deleteBlockers({ dir, mainSession: chatSession(process.pid) });
	assert.equal(blockers.length, 1);
	assert.match(defined(blockers[0], 'the blocker'), ALIVE);
});

test('a chat session whose host has exited, an unknown terminal session and no session do not block', () => {
	const exited = defined(spawnSync('true').pid, 'the exited child pid');
	assert.deepEqual(deleteBlockers({ dir, mainSession: chatSession(exited) }), []);
	assert.deepEqual(deleteBlockers({ dir, mainSession: { sessionId: '11111111-aaaa-bbbb-cccc-00000000dead', terminal: null, registeredAt: '' } }), [], 'no transcript found');
	assert.deepEqual(deleteBlockers({ dir, mainSession: undefined }), []);
});

const peer = (key: string, plan: string, extra: Partial<PeerEntry> = {}): PeerEntry => ({ key, owner: { kind: 'project', id: 'apd' }, role: 'task-peer', plan, taskPlan: plan, tasks: ['t1'], dispatchIds: [], orcaTask: `task_${key.slice(0, 4)}`, worktree: 'current', mode: 'terminal', openedBy: 'main', openedAt: '', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [], ...extra });

test('a peer that still counts blocks deleting, named by its key and tasks', () => {
	assert.deepEqual(deleteBlockers({ dir, mainSession: undefined, countingPeers: [peer('a'.repeat(32), 'alpha')] }), ['a peer still works on it (aaaaaaaa t1): let it finish (peers.ts status) first']);
});

test("withoutDeletedPlan drops the plan's entry and its peers that no longer count with the early links naming them, in one registry", () => {
	const mine = peer('a'.repeat(32), 'alpha');
	const sub = peer('c'.repeat(32), 'root', { taskPlan: 'alpha' });
	const other = peer('b'.repeat(32), 'beta');
	const registry: SessionRegistry = {
		plans: { alpha: { sessionId: 's1', terminal: null, registeredAt: '' }, beta: { sessionId: 's2', terminal: null, registeredAt: '' } },
		projects: { apd: { sessionId: 's3', terminal: null, registeredAt: '', peers: { [mine.key]: mine, [sub.key]: sub, [other.key]: other }, peerLinks: { l1: { sessionId: 'l1', orcaTask: mine.orcaTask, at: '' }, l2: { sessionId: 'l2', orcaTask: 'task_zzzz', at: '' } } } },
		workers: [],
	};
	assert.deepEqual(peersOfPlan(registry, 'alpha').map((entry) => entry.key), [mine.key, sub.key], 'its root plan or its task plan');
	const next = withoutDeletedPlan(registry, 'alpha', (plan) => (plan === 'alpha' ? 'gone' : new Set(['t1'])));
	assert.deepEqual(Object.keys(next?.plans ?? {}), ['beta']);
	assert.deepEqual(Object.keys(next?.projects.apd?.peers ?? {}), [other.key]);
	assert.deepEqual(Object.keys(next?.projects.apd?.peerLinks ?? {}), ['l2']);
	assert.equal(withoutDeletedPlan(registry, 'gamma', () => 'gone'), null, 'nothing to change');
	const counting = withoutDeletedPlan({ ...registry, plans: {} }, 'alpha', () => new Set(['t1']));
	assert.equal(counting, null, 'a peer that still counts is kept');
});
