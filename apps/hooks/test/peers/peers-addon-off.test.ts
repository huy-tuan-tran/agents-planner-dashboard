// The peers and improvement add-ons off (specs/addons/peers.md, improvement.md): their hook lines are not printed, though the peer records stay in
// the registry and plan.json; with them on (the default) the same input prints the line.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import type { PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { closeLines, closablePeerLeftovers, improvementsLine, peerReminderLine, resumeLine } from '../../src/addons/installed.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-peers-off-hooks-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => {
	overrideAddonForTests('peers', null);
	overrideAddonForTests('improvement', null);
});

const MAIN = '11111111-aaaa-bbbb-cccc-000000000001';
const peer = (key: string): PeerEntry => ({ key, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: [], worktree: 'current', mode: 'terminal', openedBy: MAIN, openedAt: '', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [] });
const registry: SessionRegistry = { plans: { alpha: { sessionId: MAIN, terminal: null, registeredAt: '', orcaRun: 'run_0123456789ab', peers: { a: peer('a') } } }, projects: {}, workers: [] };
const owner = { kind: 'plan' as const, id: 'alpha' };

function base(): string {
	const dir = mkdtempSync(path.join(tmp, 'base-'));
	mkdirSync(path.join(dir, 'plans', 'alpha'), { recursive: true });
	writeFileSync(path.join(dir, 'plans', 'alpha', 'plan.json'), JSON.stringify({ tasks: [{ id: 't1', status: 'running' }] }));
	return dir;
}

test('the peer reminder, the resume line and the close lines print while the peers add-on is on and nothing while it is off', () => {
	const dir = base();
	assert.match(peerReminderLine(peer('a')), /^\[agent-planner peer /);
	assert.match(resumeLine(dir, registry, owner), /^\[dashboard\] Plan alpha's peers run in Orca run/);
	overrideAddonForTests('peers', false);
	assert.equal(peerReminderLine(peer('a')), '');
	assert.equal(resumeLine(dir, registry, owner), '');
	assert.equal(closeLines(dir, registry, owner), '');
	assert.deepEqual(closablePeerLeftovers(registry, owner, dir), []);
});

test('the improvements line is printed while the improvement add-on is on and not while it is off', () => {
	const dir = mkdtempSync(path.join(tmp, 'project-'));
	mkdirSync(path.join(dir, 'projects', 'apd'), { recursive: true });
	writeFileSync(path.join(dir, 'projects', 'apd', 'plan.json'), JSON.stringify({ tasks: [{ id: 'imp-1', status: 'waiting-user', kind: 'improvement', improvement: { ticket: 'ticket-1', cause: 'c', source: 's' } }] }));
	assert.match(improvementsLine(dir, 'apd'), /^improvements: 1 waiting on the user's ticket/);
	overrideAddonForTests('improvement', false);
	assert.equal(improvementsLine(dir, 'apd'), '');
});
