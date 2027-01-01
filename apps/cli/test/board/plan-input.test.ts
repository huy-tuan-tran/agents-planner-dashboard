// What plan.ts takes from an apply file or --into (apps/cli/src/plan-edit.ts, plan-store.ts): only the fields an operation knows, read as
// its own fields (an Object.prototype name such as `constructor` is not one), each with the JSON type plan.json holds.
// The CLI itself (and the log kinds) runs in e2e/board/plan-input.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import { type PlanOp, applyOps } from '../../src/plan-edit.ts';
import { summarize, toStateStatus } from '../../src/plan-store.ts';

const task = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, wave: null, phase: 'Phase 5', title: `Task ${id}`, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'pending', outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-01-01T00:00:00.000Z', ...extra });
const basePlan = (): PlanManifest => ({ tasks: [task('5-1', { status: 'done' }), task('5-2', { depends_on: ['5-1'] })] });

// An apply file is JSON, so an operation can hold anything: these are the ones a careless or hand-made file holds. JSON.parse makes
// `__proto__` an own field, as it is in a real file.
const apply = (json: string) => applyOps(basePlan(), JSON.parse(json) as PlanOp[], 'now');

describe('Object.prototype names', () => {
	test('a field named like an Object.prototype member is an unknown field, never an inherited function', () => {
		for (const name of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__']) {
			assert.throws(() => apply(`[{ "op": "edit", "id": "5-2", "${name}": "x" }]`), new RegExp(`task edit: unknown field "${name}"`), name);
		}
	});

	test('toStateStatus and summarize read only their own statuses', () => {
		assert.equal(toStateStatus('constructor'), 'pending');
		assert.equal(toStateStatus('toString'), 'pending');
		const odd = { tasks: [{ ...task('a'), status: 'constructor' }] } as unknown as PlanManifest;
		assert.deepEqual(summarize(odd), { done: 0, running: 0, 'needs-rerun': 0, ready: 0, blocked: 0, pending: 0, 'waiting-user': 0, draft: 0, constructor: 1 });
	});
});

describe('field types', () => {
	test('every field must have the type plan.json holds', () => {
		const cases: [string, RegExp][] = [
			['{ "op": "add", "id": "5-3", "phase": "Phase 5", "title": "T", "note": 5 }', /task add 5-3: note must be a string \(got a number\)/],
			['{ "op": "add", "id": "5-3", "phase": "Phase 5", "title": "T", "wave": { "n": 1 } }', /task add 5-3: wave must be a string or null \(got an object\)/],
			['{ "op": "add", "id": "5-3", "phase": "Phase 5", "title": ["T"] }', /task add 5-3: title must be a string \(got a list\)/],
			['{ "op": "add", "id": "5-3", "phase": "Phase 5", "title": "T", "depends_on": [5] }', /task add 5-3: depends_on must be a list of strings, or "a,b"/],
			['{ "op": "add", "id": 53, "phase": "Phase 5", "title": "T" }', /task add: id must be a string \(got a number\)/],
			['{ "op": "edit", "id": "5-2", "title": { "text": "T" } }', /task edit 5-2: title must be a string \(got an object\)/],
			['{ "op": "edit", "id": "5-2", "note": true }', /task edit 5-2: note must be a string \(got a boolean\)/],
			['{ "op": "edit", "id": "5-2", "gates": [null] }', /task edit 5-2: gates must be a list of strings, or "a,b"/],
			['{ "op": "remove", "id": "5-2", "rewireTo": 1 }', /task remove 5-2: rewireTo must be a string \(got a number\)/],
			['{ "op": "move", "id": "5-2", "before": null }', /task move 5-2: before must be a string \(got null\)/],
			['{ "op": "rename", "from": "5-2", "to": 7 }', /task rename: to must be a string \(got a number\)/],
			['{ "op": "split", "id": "5-2", "into": [{ "title": "a", "note": 5 }, { "id": "5-2b", "title": "b" }] }', /task split 5-2: sub-task 1: note must be a string \(got a number\)/],
		];
		for (const [op, expected] of cases) assert.throws(() => apply(`[${op}]`), expected, op);
	});

	test('a field an operation does not take is an unknown field, in every operation', () => {
		const cases: [string, RegExp][] = [
			['{ "op": "add", "id": "5-3", "phase": "Phase 5", "title": "T", "depend_on": ["5-1"] }', /task add: unknown field "depend_on"/],
			['{ "op": "remove", "id": "5-2", "rewire_to": "5-1" }', /task remove: unknown field "rewire_to"/],
			['{ "op": "move", "id": "5-2", "before": "5-1", "after_id": "x" }', /task move: unknown field "after_id"/],
			['{ "op": "split", "id": "5-2", "into": [{ "titel": "a" }, { "id": "5-2b", "title": "b" }] }', /task split 5-2: sub-task 1: unknown field "titel"/],
		];
		for (const [op, expected] of cases) assert.throws(() => apply(`[${op}]`), expected, op);
	});

	test('an add checks the kinds it takes like an edit does', () => {
		assert.throws(() => apply('[{ "op": "add", "id": "5-3", "phase": "Phase 5", "title": "T", "agent": "x", "agent_kind": "robot" }]'), /task 5-3: agent kind must be subagent, peer or main/);
		assert.throws(() => apply('[{ "op": "add", "id": "5-3", "phase": "Phase 5", "title": "T", "scope": "global" }]'), /task 5-3: scope must be strict or wildcard/);
	});

	test('gates given as "a,b" become a list in an add, as they do in an edit', () => {
		const added = applyOps(basePlan(), [{ op: 'add', id: '5-3', phase: 'Phase 5', title: 'T', gates: 'tests pass' }], 'now').plan.tasks.find((entry) => entry.id === '5-3');
		assert.deepEqual(added?.acceptance_gates, ['tests pass']);
	});

	test('well-typed operations, and the CLI\'s own (absent flags are undefined), still apply', () => {
		const out = applyOps(basePlan(), [
			{ op: 'add', id: '5-3', phase: 'Phase 5', title: 'T', note: 'n', depends_on: ['5-1'], gates: ['g'], wave: null, before: undefined, after: undefined },
			{ op: 'edit', id: '5-2', title: 'New', depends: '5-1,5-3', agent: 'helper', agent_kind: 'peer' },
			{ op: 'split', id: '5-3', into: [{ title: 'a' }, { id: '5-3b', title: 'b', depends_on: '5-3' }] },
			{ op: 'move', id: '5-3b', before: '5-1', after: undefined },
			{ op: 'remove', id: '5-2', rewireTo: undefined },
		], 'now');
		assert.deepEqual(out.plan.tasks.map((entry) => [entry.id, entry.title, entry.depends_on]), [['5-3b', 'b', ['5-3']], ['5-1', 'Task 5-1', []], ['5-3', 'a', ['5-1']]]);
	});
});
