// `taskKindOf` (apps/cli/src/addons/autopilot/gate.ts): an improvement task counts as approved only when the user approved its ticket
// (the user's decision of 2026-12-17); an unreadable ticket is not approved.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { taskKindOf } from '../../src/addons/autopilot/gate.ts';
import { autopilotDecision, autopilotMergeDecision } from '../../src/addons/autopilot/decision.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const scratch = mkdtempSync(path.join(os.tmpdir(), 'task-kind-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function project(name: string, ticketId: string | null, approve: boolean): string {
	const dir = path.join(scratch, name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: 'imp-1', kind: 'improvement', improvement: { ticket: ticketId ?? 'nope' } }, { id: 't1' }] }));
	if (ticketId) {
		const store = createPendingStore({ root: dir, useDb: false });
		const id = store.addItem({ kind: 'ticket', title: 'Improvement: x', body: '## What\n\nx', improves: ['imp-1'] });
		assert.ok(id);
		if (approve) assert.equal(store.moveToPickup(id).ok, true);
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: 'imp-1', kind: 'improvement', improvement: { ticket: id } }, { id: 't1' }] }));
	}
	return dir;
}

describe('taskKindOf on an improvement task', () => {
	test('a ticket the user approved: improvement-approved', () => assert.equal(taskKindOf(project('approved', 't', true), 'imp-1'), 'improvement-approved'));
	test('a ticket still waiting: improvement', () => assert.equal(taskKindOf(project('waiting', 't', false), 'imp-1'), 'improvement'));
	test('a ticket that cannot be read: improvement', () => assert.equal(taskKindOf(project('missing', null, false), 'imp-1'), 'improvement'));
	test('a plain task is unchanged', () => assert.equal(taskKindOf(project('plain', 't', true), 't1'), 'plain'));
});

// From the task kind the plan folder gives to the decision: an approved ticket lets the merge be kept and an implementation card be taken; an unapproved one makes the card wait.
describe('an improvement ticket through to the autopilot decisions', () => {
	const COMMIT = 'a'.repeat(40);
	const mergeOf = (taskKind: ReturnType<typeof taskKindOf>) =>
		autopilotMergeDecision({
			plan: 'alpha', project: 'terra', task: 'imp-1', taskKind, title: 'Merge imp-1', commit: COMMIT, takes: [],
			body: '## Summary\n\nMerged.\n\n## Checks\n\n- typecheck: pass\n- tests: pass\n- build: pass\n- eval: not needed\n- stop kinds: none\n- beyond: none\n',
			git: { parents: 2, onMain: true, unsigned: [], cleanMerge: true },
		});
	const cardOf = (taskKind: ReturnType<typeof taskKindOf>) => autopilotDecision({ plan: 'alpha', project: 'terra', title: 'Name the helper', body: QUESTION_BODY, kind: 'implementation', task: 'imp-1', taskKind, failing: '', progress: 'p1', takes: [] });

	test('the ticket approved: improvement-approved, the merge is taken and an implementation card is taken', () => {
		const kind = taskKindOf(project('chain-approved', 't', true), 'imp-1');
		assert.equal(kind, 'improvement-approved');
		const decision = mergeOf(kind);
		assert.equal(decision.take, true, JSON.stringify(decision));
		if (decision.take) assert.equal(decision.option, `merge ${COMMIT}`);
		assert.equal(cardOf(kind).take, true);
	});

	test('the ticket not approved: improvement, and an implementation card waits', () => {
		const kind = taskKindOf(project('chain-waiting', 't', false), 'imp-1');
		assert.equal(kind, 'improvement');
		const decision = cardOf(kind);
		assert.equal(decision.take, false);
		if (!decision.take) assert.match(decision.reason, /ticket is not approved/);
	});
});
