// improvementState: the ticket decides where an improvement task stands; improvementCounts: what the project's main session is shown.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { improvementCounts, improvementState } from '../../src/domain/improvement-state.ts';
import type { ManifestTask } from '../../src/types/plans.ts';
import type { ItemStatus } from '../../src/types/review-items.ts';

const ticket = (status: ItemStatus, outcome = '') => ({ kind: 'ticket' as const, status, outcome });

test('the ticket decides: pending waits, pickup is approved, discard and a chat rejection reject, a withdrawal or no ticket is neither', () => {
	assert.equal(improvementState(ticket('pending')), 'waiting');
	assert.equal(improvementState(ticket('pickup', 'user-complete')), 'approved');
	assert.equal(improvementState(ticket('pickup')), 'approved');
	assert.equal(improvementState(ticket('done', 'closed')), 'approved', 'archived after the work, so it was approved first');
	assert.equal(improvementState(ticket('done', 'approved-in-chat')), 'approved');
	assert.equal(improvementState(ticket('done', 'discarded')), 'rejected');
	assert.equal(improvementState(ticket('done', 'rejected-in-chat')), 'rejected');
	assert.equal(improvementState(ticket('done', 'withdrawn')), 'withdrawn');
	assert.equal(improvementState(ticket('done', 'answered-in-chat')), 'withdrawn', 'pending.ts answered never approves a ticket: only improve.ts approve does');
	assert.equal(improvementState(null), 'missing');
	assert.equal(improvementState({ kind: 'question', status: 'pickup', outcome: '' }), 'missing', 'only a ticket item can approve');
});

test('improvementCounts sorts each improvement task by its ticket and its status, and skips other tasks', () => {
	const improvement = (id: string, status: ManifestTask['status'], ticketId: string): ManifestTask => ({ id, status, kind: 'improvement', improvement: { ticket: ticketId, cause: 'c', source: 's', proposedBy: { session: 's', trace: 't', repo: 'r' } } });
	const tickets: Record<string, ReturnType<typeof ticket>> = { a: ticket('pending'), b: ticket('pickup'), c: ticket('done', 'discarded'), d: ticket('pickup') };
	const tasks: ManifestTask[] = [improvement('imp-1', 'waiting-user', 'a'), improvement('imp-2', 'waiting-user', 'b'), improvement('imp-3', 'waiting-user', 'c'), improvement('imp-4', 'running', 'd'), improvement('imp-5', 'done', 'd'), { id: 'plain', status: 'ready' }];
	assert.deepEqual(improvementCounts(tasks, (id) => tickets[id] ?? null), { waiting: 1, ready: 1, running: 1, rejected: 1, done: 1 });
});
