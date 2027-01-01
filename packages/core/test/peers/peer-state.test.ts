// The peer rules every reader shares (packages/core/src/domain/peer-state.ts): the state a peer is in now, whether it still counts toward the
// cap and holds its tasks, and its Orca task title.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { LAUNCH_WINDOW_MS, effectivePeerState, peerCounts, peerTaskTitle, peerTasksLabel, unfinishedTasksOnDisk } from '@agent-planner/core/domain/peer-state.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';

const now = Date.parse('2026-11-23T12:00:00Z');
const peer = (extra: Partial<PeerEntry> = {}): PeerEntry => ({ key: 'a'.repeat(32), owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: [], worktree: 'current', mode: 'terminal', openedBy: '11111111-aaaa-bbbb-cccc-000000000001', openedAt: new Date(now - 60000).toISOString(), trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [], ...extra });
const unfinished = (open: Record<string, string[]>) => (plan: string) => {
	const ids = open[plan];
	return ids ? new Set(ids) : null;
};

describe('the state a peer is in now', () => {
	test('a launch becomes unknown after the launch window; opened and unknown stay as stored', () => {
		assert.equal(effectivePeerState(peer({ state: 'launching' }), now), 'launching');
		assert.equal(effectivePeerState(peer({ state: 'launching', openedAt: new Date(now - LAUNCH_WINDOW_MS - 1000).toISOString() }), now), 'unknown');
		assert.equal(effectivePeerState(peer({ state: 'opened', openedAt: '2020-01-01T00:00:00Z' }), now), 'opened');
		assert.equal(effectivePeerState(peer({ state: 'unknown' }), now), 'unknown');
	});

	test('a start being retried reads as launching for the launch window, then as stored again', () => {
		assert.equal(effectivePeerState(peer({ state: 'unknown', retryingAt: new Date(now - 60000).toISOString() }), now), 'launching');
		assert.equal(effectivePeerState(peer({ state: 'unknown', retryingAt: new Date(now - LAUNCH_WINDOW_MS - 1000).toISOString() }), now), 'unknown');
		assert.equal(effectivePeerState(peer({ state: 'opened', retryingAt: new Date(now - 60000).toISOString() }), now), 'opened', 'an opened peer is opened');
	});
});

describe('whether a peer counts', () => {
	test('a launch in progress or of unknown outcome always counts', () => {
		assert.ok(peerCounts(peer({ state: 'launching' }), unfinished({ alpha: [] }), now));
		assert.ok(peerCounts(peer({ state: 'unknown' }), unfinished({ alpha: [] }), now));
	});

	test('an opened task peer counts while one of its tasks is not done; a plan session while its plan has any', () => {
		const open = unfinished({ alpha: ['t2'], beta: [] });
		assert.equal(peerCounts(peer({ tasks: ['t1'] }), open, now), false);
		assert.equal(peerCounts(peer({ tasks: ['t1', 't2'] }), open, now), true);
		assert.equal(peerCounts(peer({ role: 'plan-session', plan: 'beta', taskPlan: 'beta', tasks: [] }), open, now), false);
		assert.equal(peerCounts(peer({ role: 'plan-session', plan: 'alpha', tasks: [] }), open, now), true);
		assert.equal(peerCounts(peer({ taskPlan: 'alpha-sub', tasks: ['x'] }), unfinished({ 'alpha-sub': ['x'] }), now), true, "a sub plan's tasks are read from the sub plan");
		assert.equal(peerCounts(peer({ taskPlan: 'unreadable' }), open, now), true, 'an unreadable plan counts');
	});

	test('a peer whose plan no longer exists never counts, whatever its state', () => {
		const gone = () => 'gone' as const;
		for (const state of ['opened', 'launching', 'unknown'] as const) assert.equal(peerCounts(peer({ state }), gone, now), false, state);
		assert.equal(peerCounts(peer({ role: 'plan-session', tasks: [] }), gone, now), false);
	});
});

test("unfinishedTasksOnDisk reads each plan's plan.json: a plan without one is unknown, a plan with no folder is gone", () => {
	const base = mkdtempSync(path.join(tmpdir(), 'dashboard-peer-state-'));
	try {
		mkdirSync(path.join(base, 'plans', 'alpha'), { recursive: true });
		writeFileSync(path.join(base, 'plans', 'alpha', 'plan.json'), JSON.stringify({ tasks: [{ id: 't1', status: 'done' }, { id: 't2', status: 'running' }] }));
		mkdirSync(path.join(base, 'plans', 'empty'), { recursive: true });
		const read = unfinishedTasksOnDisk(base);
		const alpha = read('alpha');
		assert.deepEqual(alpha instanceof Set ? [...alpha] : alpha, ['t2']);
		assert.equal(read('empty'), null);
		assert.equal(read('deleted'), 'gone');
		// A project's own tasks (`project:<id>`): no plan.json yet is no tasks; no project.json is gone.
		mkdirSync(path.join(base, 'projects', 'apd'), { recursive: true });
		writeFileSync(path.join(base, 'projects', 'apd', 'project.json'), '{}');
		const none = read('project:apd');
		assert.deepEqual(none instanceof Set ? [...none] : none, []);
		writeFileSync(path.join(base, 'projects', 'apd', 'plan.json'), JSON.stringify({ tasks: [{ id: 'p1', status: 'running' }, { id: 'p2', status: 'done' }] }));
		const own = read('project:apd');
		assert.deepEqual(own instanceof Set ? [...own] : own, ['p1']);
		assert.equal(read('project:gone'), 'gone');
		assert.equal(peerCounts(peer({ owner: { kind: 'project', id: 'apd' }, plan: 'project:apd', taskPlan: 'project:apd', tasks: ['p1'] }), read, now), true);
		assert.equal(peerCounts(peer({ owner: { kind: 'project', id: 'apd' }, plan: 'project:apd', taskPlan: 'project:apd', tasks: ['p2'] }), read, now), false);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test('the Orca task title', () => {
	assert.equal(peerTaskTitle({ role: 'task-peer', taskPlan: 'alpha', tasks: ['t1', 't2'] }), 'alpha: t1, t2');
	assert.equal(peerTaskTitle({ role: 'plan-session', taskPlan: 'alpha', tasks: [] }), 'alpha: plan session');
});

test("a peer's task scope as a line reads: a plan, or a project's own tasks", () => {
	assert.equal(peerTasksLabel('alpha'), 'plan alpha');
	assert.equal(peerTasksLabel('project:apd'), "project apd's own tasks");
});
