// The peer lines the hooks print (apps/hooks/src/addons/peers/lines.ts): a linked task peer's reminder line, and the resume line a main session gets
// while its owner's Orca run has peers with work left in plan.json.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import type { MainSessionEntry, PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { peerReminderLine, resumeLine } from '../../src/addons/peers/lines.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-peer-lines-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = '11111111-aaaa-bbbb-cccc-000000000001';
const now = Date.parse('2026-11-23T12:00:00Z');
const peer = (key: string, extra: Partial<PeerEntry> = {}): PeerEntry => ({ key, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: [], worktree: 'current', mode: 'terminal', openedBy: MAIN, openedAt: new Date(now - 60000).toISOString(), trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [], ...extra });
const entry = (extra: Partial<MainSessionEntry> = {}): MainSessionEntry => ({ sessionId: MAIN, terminal: null, registeredAt: '', ...extra });

function base(plans: Record<string, ManifestTask[]>): string {
	const dir = mkdtempSync(path.join(tmp, 'base-'));
	for (const [plan, tasks] of Object.entries(plans)) {
		mkdirSync(path.join(dir, 'plans', plan), { recursive: true });
		writeFileSync(path.join(dir, 'plans', plan, 'plan.json'), JSON.stringify({ tasks }));
	}
	return dir;
}

test("a linked task peer's line names its plan, its tasks and its opener", () => {
	assert.equal(peerReminderLine(peer('a'.repeat(32), { tasks: ['t1', 't2'] })), "[agent-planner peer aaaaaaaa] You are a peer session of plan alpha, tasks t1, t2, opened by plan alpha's main session: work only these and their owned files, report with Orca's worker_done (ask with Orca's ask), and leave the board to that main session.");
});

describe('the resume line', () => {
	const dir = base({ alpha: [{ id: 't1', status: 'running' }, { id: 't2', status: 'done' }], beta: [{ id: 'b1', status: 'pending' }] });

	test("a plan's: the Run and the two Orca commands, while a peer has work left", () => {
		const registry: SessionRegistry = { plans: { alpha: entry({ orcaRun: 'run_0123456789ab', peers: { a: peer('a'), b: peer('b', { tasks: ['t2'] }) } }) }, projects: {}, workers: [] };
		const line = resumeLine(dir, registry, { kind: 'plan', id: 'alpha' }, now);
		assert.match(line, /^\[dashboard\] Plan alpha's peers run in Orca run run_0123456789ab \(task peers: alpha t1\): run `orca orchestration run-use --id run_0123456789ab`, then `orca orchestration worker-list --run run_0123456789ab`, and follow each `next`\. `bun ".*peers\.ts" status --plan alpha` is the truth about them, not your memory\.$/);
	});

	test("a project's names its plan sessions", () => {
		const registry: SessionRegistry = { plans: {}, projects: { apd: entry({ orcaRun: 'run_aaaaaaaaaaaa', peers: { c: peer('c', { owner: { kind: 'project', id: 'apd' }, role: 'plan-session', plan: 'beta', taskPlan: 'beta', tasks: [] }) } }) }, workers: [] };
		assert.match(resumeLine(dir, registry, { kind: 'project', id: 'apd' }, now), /^\[dashboard\] Project apd's peers run in Orca run run_aaaaaaaaaaaa \(plan sessions: beta\): run `orca orchestration run-use --id run_aaaaaaaaaaaa`.*peers\.ts" status --project apd`/);
	});

	test('nothing without a Run, or when every peer is finished', () => {
		const owner = { kind: 'plan' as const, id: 'alpha' };
		assert.equal(resumeLine(dir, { plans: { alpha: entry({ peers: { a: peer('a') } }) }, projects: {}, workers: [] }, owner, now), '');
		assert.equal(resumeLine(dir, { plans: { alpha: entry({ orcaRun: 'run_0123456789ab', peers: { b: peer('b', { tasks: ['t2'] }) } }) }, projects: {}, workers: [] }, owner, now), '');
		assert.equal(resumeLine(dir, { plans: {}, projects: {}, workers: [] }, owner, now), '');
	});

	test("nothing for a peer whose plan was deleted, even one left as opened with its tasks not done", () => {
		const leftover = peer('d', { owner: { kind: 'project', id: 'apd' }, plan: 'try-peers', taskPlan: 'try-peers', tasks: ['t1'] });
		assert.equal(resumeLine(dir, { plans: {}, projects: { apd: entry({ orcaRun: 'run_aaaaaaaaaaaa', peers: { d: leftover } }) }, workers: [] }, { kind: 'project', id: 'apd' }, now), '');
	});
});
