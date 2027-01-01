// The peers add-on off (specs/addons/peers.md): core stops telling sessions to close peers (no peer-finished drift finding), but a peer's record
// stays readable and the plan-delete guard still counts a peer that has work left: an off add-on never skips a guard.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { deleteBlockers, peersOfPlan } from '@agent-planner/core/domain/plan-delete.ts';
import { peerFindings } from '@agent-planner/core/domain/plan-drift.ts';
import { allPeers, readRegistry, updateRegistry } from '@agent-planner/core/storage/sessions.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';

const base = mkdtempSync(path.join(tmpdir(), 'dashboard-peers-off-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => overrideAddonForTests('peers', null));
const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });

const KEY = 'a'.repeat(32);
const peer: PeerEntry = { key: KEY, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: [], orcaTask: 'task_aaaa', worktree: 'current', mode: 'terminal', openedBy: 'main', openedAt: '', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [] };

test('with the add-on off no peer-finished finding is raised, though the record is in the registry', () => {
	updateRegistry(base, (registry) => ({ ...registry, plans: { alpha: { sessionId: '11111111-aaaa-bbbb-cccc-000000000001', terminal: null, registeredAt: '', peers: { [KEY]: peer } } } }));
	overrideAddonForTests('peers', false);
	assert.deepEqual(peerFindings(base, base, 'alpha', Date.now(), base), []);
	assert.deepEqual(allPeers(readRegistry(base)).map((entry) => entry.key), [KEY], 'the record stays readable');
});

test('with the add-on off plan delete still refuses while a peer has work left', () => {
	overrideAddonForTests('peers', false);
	const registry = readRegistry(base);
	assert.deepEqual(peersOfPlan(registry, 'alpha').map((entry) => entry.key), [KEY]);
	assert.deepEqual(deleteBlockers({ dir, mainSession: undefined, countingPeers: peersOfPlan(registry, 'alpha') }), ['a peer still works on it (aaaaaaaa t1): let it finish (peers.ts status) first']);
});
