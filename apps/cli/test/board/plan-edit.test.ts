// The pure helpers behind plan.ts structural edits (apps/cli/src/plan-edit.ts): validation, the edit operations, the phase table and the diff.
// The CLI itself runs in e2e/board/plan-edit.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { applyOps, lineDiff, renderPhaseTable, validatePlan } from '../../src/plan-edit.ts';
import { toStateStatus } from '../../src/plan-store.ts';
import type { DraftTask } from '../../src/plan-edit.ts';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';

const task = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, wave: null, phase: 'Phase 5', title: `Task ${id}`, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'pending', outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-01-01T00:00:00.000Z', ...extra });
// validatePlan takes drafts (a status is any string until it has run), so a bad status can be passed to it.
const draft = (id: string, extra: Partial<DraftTask> = {}): DraftTask => ({ ...task(id), ...extra });
const basePlan = (): PlanManifest => ({ planFile: '.agents/plans/alpha.md', tasks: [task('4-1', { phase: 'Phase 4', status: 'done' }), task('5-1', { status: 'done' }), task('5-2', { depends_on: ['5-1'] }), task('5-3', { depends_on: ['5-2'] }), task('5-4', { depends_on: ['5-2', '5-3'] })] });

describe('pure helpers', () => {
	test('validatePlan: unknown dependency, duplicate id, cycle, empty title, bad status, self-dependency', () => {
		const plan = { tasks: [draft('a', { depends_on: ['ghost'] }), draft('a'), draft('b', { title: '  ' }), draft('c', { status: 'nope' }), draft('d', { depends_on: ['d'] }), draft('x', { depends_on: ['y'] }), draft('y', { depends_on: ['x'] })] };
		const errors = validatePlan(plan).join('\n');
		for (const expected of [/unknown depends_on id "ghost"/, /duplicate task id "a"/, /empty title/, /bad status "nope"/, /depends on itself/, /dependency cycle: x -> y -> x|dependency cycle: y -> x -> y/]) assert.match(errors, expected);
		assert.deepEqual(validatePlan(basePlan()), []);
	});

	test('waiting-user is a status and maps to itself in state.json', () => {
		assert.equal(toStateStatus('waiting-user'), 'waiting-user');
		assert.equal(toStateStatus('needs-rerun'), 'running');
		assert.deepEqual(validatePlan({ tasks: [task('a', { status: 'waiting-user' })] }), []);
	});

	test('split: the first sub-task keeps the old id and every dependent now waits for the LAST new task', () => {
		const out = applyOps(basePlan(), [{ op: 'split', id: '5-2', into: [{ title: 'Part one' }, { id: '5-2b', title: 'Part two', depends_on: ['5-2'] }, { id: '5-2c', title: 'Part three', depends_on: ['5-2b'] }] }], 'now');
		const ids = out.plan.tasks.map((entry) => entry.id);
		assert.deepEqual(ids, ['4-1', '5-1', '5-2', '5-2b', '5-2c', '5-3', '5-4']);
		assert.deepEqual(out.plan.tasks.find((entry) => entry.id === '5-2')?.depends_on, ['5-1'], 'the first inherits the old dependencies');
		assert.deepEqual(out.plan.tasks.find((entry) => entry.id === '5-3')?.depends_on, ['5-2c']);
		assert.deepEqual(out.plan.tasks.find((entry) => entry.id === '5-4')?.depends_on, ['5-2c', '5-3']);
		assert.throws(() => applyOps(basePlan(), [{ op: 'split', id: '5-2', into: [{ id: 'other', title: 'x' }, { id: 'y', title: 'y' }] }], 'now'), /first sub-task keeps the id 5-2/);
	});

	test('add joins the end of its phase; rename rewires dependents; remove needs --rewire-to; move orders', () => {
		let plan = applyOps(basePlan(), [{ op: 'add', id: '5-5', phase: 'Phase 5', title: 'New', owner: 'me', depends: '5-4' }], 'now').plan;
		assert.deepEqual(plan.tasks.map((entry) => entry.id), ['4-1', '5-1', '5-2', '5-3', '5-4', '5-5']);
		plan = applyOps(plan, [{ op: 'rename', from: '5-2', to: '5-two' }], 'now').plan;
		assert.deepEqual(plan.tasks.find((entry) => entry.id === '5-3')?.depends_on, ['5-two']);
		assert.throws(() => applyOps(plan, [{ op: 'remove', id: '5-two' }], 'now'), /5-3, 5-4 depend on it.*--rewire-to/);
		plan = applyOps(plan, [{ op: 'remove', id: '5-two', rewireTo: '5-1' }], 'now').plan;
		assert.deepEqual(plan.tasks.find((entry) => entry.id === '5-3')?.depends_on, ['5-1']);
		plan = applyOps(plan, [{ op: 'move', id: '5-5', before: '5-1' }], 'now').plan;
		assert.equal(plan.tasks[1]?.id, '5-5');
		assert.throws(() => applyOps(plan, [{ op: 'move', id: '5-5' }], 'now'), /--before.*--after/);
	});

	test('the phase table is generated from plan.json; lineDiff shows only changes', () => {
		assert.deepEqual(renderPhaseTable(basePlan(), 'Phase 5').slice(0, 3), ['| # | Task | Owner | Status |', '| --- | --- | --- | --- |', '| 5-1 | Task 5-1 | MAIN | done |']);
		assert.deepEqual(lineDiff('a\nb\nc', 'a\nx\nc'), [' a', '-b', '+x', ' c']);
		assert.deepEqual(lineDiff('same', 'same'), []);
	});
});
