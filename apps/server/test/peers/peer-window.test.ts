// A peer window's state (apps/server/src/addons/peers/peer-window.ts): from the peer's registry entry and Orca's view of its latest dispatch.
// The poll that feeds it, the payload and the routes run end to end in e2e/peers/peer-server.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { PeerEntry, WorkerObservation } from '@agent-planner/core/types/sessions.ts';
import { windowState } from '../../src/addons/peers/peer-window.ts';

const NOW = Date.parse('2026-11-23T12:00:00.000Z');
const peer = (fields: Partial<PeerEntry> = {}): PeerEntry => ({ key: 'a'.repeat(32), owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['1'], dispatchIds: ['ctx_000000000001'], worktree: 'current', mode: 'terminal', openedBy: 'abcdef12-1111-2222-3333-444444444444', openedAt: new Date(NOW - 60000).toISOString(), trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [], ...fields });
const worker = (fields: Partial<WorkerObservation> = {}): WorkerObservation => ({ dispatchId: 'ctx_000000000001', state: 'ready', liveness: 'live', terminalState: 'active', waiting: 'not-waiting', ...fields });

test('a launch is launching, then unknown past the launch window, whatever Orca says', () => {
	assert.equal(windowState(peer({ state: 'launching', dispatchIds: [] }), undefined, NOW), 'launching');
	assert.equal(windowState(peer({ state: 'launching', dispatchIds: [], openedAt: new Date(NOW - 11 * 60000).toISOString() }), worker(), NOW), 'unknown');
	assert.equal(windowState(peer({ state: 'unknown' }), worker(), NOW), 'unknown');
});

test('an opened peer: working, waiting on a prompt, done, failed, closed when released, exited when Orca lost it', () => {
	assert.equal(windowState(peer(), undefined, NOW), 'working', 'not polled yet');
	assert.equal(windowState(peer(), worker(), NOW), 'working');
	assert.equal(windowState(peer(), worker({ waiting: 'unknown' }), NOW), 'working', 'an absent wait is not a wait');
	assert.equal(windowState(peer(), worker({ waiting: 'waiting' }), NOW), 'waiting');
	assert.equal(windowState(peer(), worker({ state: 'succeeded' }), NOW), 'done');
	assert.equal(windowState(peer(), worker({ state: 'succeeded', liveness: 'exited' }), NOW), 'done', 'a finished worker that exited is done');
	assert.equal(windowState(peer(), worker({ state: 'succeeded', terminalState: 'released' }), NOW), 'closed');
	assert.equal(windowState(peer(), worker({ state: 'failed', terminalState: 'released' }), NOW), 'failed');
	assert.equal(windowState(peer(), worker({ liveness: 'lost' }), NOW), 'exited');
	assert.equal(windowState(peer(), worker({ liveness: 'exited', waiting: 'waiting' }), NOW), 'exited');
});

test('a delegated session that reported is done, whatever Orca has not said yet', () => {
	const delegate = { host: 'tmux' as const, folder: '/work/tree', branch: 'b', name: 'delegate-aaaaaaaa', permissionMode: 'auto' };
	assert.equal(windowState(peer({ dispatchIds: [], delegate }), undefined, NOW), 'working');
	assert.equal(windowState(peer({ dispatchIds: [], delegate: { ...delegate, reportedAt: new Date(NOW).toISOString() } }), undefined, NOW), 'done');
});
