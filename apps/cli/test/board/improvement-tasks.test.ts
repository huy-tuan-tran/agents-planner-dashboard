// An improvement task (a project task of kind 'improvement', made only by `improve.ts propose`): no edit operation can write its kind or its block,
// validatePlan accepts one that is whole, and the gate (apps/cli/src/addons/improvement/gate.ts) is where a later rule refuses its start or finish.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';
import { improvementGateRefusals } from '../../src/addons/improvement/gate.ts';
import { applyOps, validatePlan } from '../../src/plan-edit.ts';

const NOW = '2026-11-26T10:00:00Z';
const improvement = (fields: Partial<ManifestTask> = {}): ManifestTask => ({
	id: 'imp-1',
	status: 'pending',
	title: 'Improve it',
	phase: 'Improvements',
	kind: 'improvement',
	improvement: { ticket: 'ticket-1', cause: 'a cause', source: 'alpha', proposedBy: { session: 'sess-9', trace: 'tr_zzzzzzzz9', repo: '/repo' } },
	...fields,
});
const plan = (...tasks: ManifestTask[]): PlanManifest => ({ tasks });

describe('validatePlan and improvement tasks', () => {
	test('a whole improvement task is valid; one with no block, or with verify state, is not', () => {
		assert.deepEqual(validatePlan(plan(improvement())), []);
		const { improvement: _dropped, ...noBlock } = improvement();
		assert.match(validatePlan(plan(noBlock)).join('\n'), /improvement task has its improvement block and no verify state/);
		assert.match(validatePlan(plan(improvement({ verify: { checks: ['x'], round: 0, max_rounds: 3, state: 'open', rounds: [] } as never }))).join('\n'), /no verify state/);
	});
});

describe('applyOps and improvement tasks', () => {
	test('an apply file cannot give an operation a kind or an improvement block', () => {
		const base = plan({ id: 't1', status: 'pending', title: 'First', phase: 'Work' }, improvement());
		for (const field of ['kind', 'improvement']) {
			assert.throws(() => applyOps(base, [{ op: 'add', id: 't2', phase: 'Work', title: 'Two', [field]: field === 'kind' ? 'improvement' : {} } as never], NOW), /unknown field|not a field/i, `add ${field}`);
			assert.throws(() => applyOps(base, [{ op: 'edit', id: 'imp-1', [field]: field === 'kind' ? 'verify' : { ticket: 'other' } } as never], NOW), /unknown field|not a field/i, `edit ${field}`);
		}
	});

	test('an edit of another field leaves the kind and the block as they were', () => {
		const base = plan(improvement());
		const edited = applyOps(base, [{ op: 'edit', id: 'imp-1', title: 'Retitled' }], NOW).plan.tasks[0];
		assert.deepEqual([edited?.title, edited?.kind, edited?.improvement], ['Retitled', 'improvement', improvement().improvement]);
	});
});

const ticket = (status: 'pending' | 'pickup' | 'done', outcome = ''): LocatedItem => ({ id: 'ticket-1', kind: 'ticket', title: 'T', created: NOW, trace: '', session: '', from: '', follows: '', task: '', group: '', members: [], outcome, reason: '', edited: '', commits: '', worktree: '', improves: ['imp-1'], body: '', status });
const lookupOf = (item: LocatedItem | null) => (id: string) => (id === 'ticket-1' ? item : null);

describe('the improvement gate', () => {
	const start = [{ id: 'imp-1', status: 'running' }];
	const finish = [{ id: 'imp-1', status: 'done' }];

	test('a task whose ticket waits cannot start, run or finish; the message names the ticket and how the user decides', () => {
		for (const after of [start, finish]) {
			const [line] = improvementGateRefusals([improvement()], after, lookupOf(ticket('pending')));
			assert.match(line ?? '', /ticket-1 is waiting for the user.*Approve or Reject.*main session in chat/);
		}
	});

	test('it passes once the ticket is in pickup (or archived approved), and refuses a rejected, withdrawn or missing one', () => {
		assert.deepEqual(improvementGateRefusals([improvement()], start, lookupOf(ticket('pickup'))), []);
		assert.deepEqual(improvementGateRefusals([improvement()], finish, lookupOf(ticket('done', 'approved-in-chat'))), []);
		for (const item of [ticket('done', 'discarded'), ticket('done', 'rejected-in-chat'), ticket('done', 'withdrawn'), null]) {
			assert.equal(improvementGateRefusals([improvement()], start, lookupOf(item)).length, 1, JSON.stringify(item?.outcome));
		}
	});

	test('other status changes and other tasks are not gated', () => {
		const before = [improvement(), { id: 't1', status: 'pending' as const }];
		assert.deepEqual(improvementGateRefusals(before, [{ id: 'imp-1', status: 'draft' }, { id: 't1', status: 'done' }], lookupOf(ticket('pending'))), []);
	});

	test('removal is refused while the ticket is waiting or approved and the task not done; a rejected, withdrawn or done one may go', () => {
		const gone = [{ id: 'other', status: 'pending' }];
		assert.match(improvementGateRefusals([improvement()], gone, lookupOf(ticket('pending')))[0] ?? '', /cannot be removed/);
		assert.equal(improvementGateRefusals([improvement()], gone, lookupOf(ticket('pickup'))).length, 1);
		assert.deepEqual(improvementGateRefusals([improvement()], gone, lookupOf(ticket('done', 'discarded'))), []);
		assert.deepEqual(improvementGateRefusals([improvement()], gone, lookupOf(ticket('done', 'withdrawn'))), []);
		assert.deepEqual(improvementGateRefusals([improvement({ status: 'done' })], gone, lookupOf(ticket('pickup'))), []);
	});
});
