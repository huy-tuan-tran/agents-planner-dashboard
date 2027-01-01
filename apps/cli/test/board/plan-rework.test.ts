// The look back before a plan is done: what had to be redone, read from history, review items and comments, and what plan.ts rework prints.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import { reworkLines, reworkOf } from '../../src/plan-rework.ts';

const comment = (doc: string): Comment => ({ type: 'comment', id: `c-${doc}`, doc, block: 0, quote: '', whole: true, text: 'change this', at: '2026-11-26T00:00:00Z', status: 'open', resolution: '', resolvedBy: '' }) as Comment;

test('tasks sent back or reopened, verify rounds that did not pass, follow-ups, withdrawn items and the user\'s comments are rework; a plain finish is not', () => {
	const history = [
		{ op: 'task.edit', id: '1-1', from: 'running', to: 'done' },
		{ id: '1-2', from: 'done', to: 'needs-rerun', evidence: 'failed verification (card v-1, round 1 of 3): g2' },
		{ op: 'task.edit', id: '1-3', from: 'done', to: 'pending', note: 'reopened: the totals were wrong' },
		{ op: 'verify.result', id: 'v-1', round: 1, verdict: 'fail', failing: ['g2'], unsure: ['g3'] },
		{ op: 'verify.result', id: 'v-1', round: 2, verdict: 'pass', failing: [], unsure: [] },
	];
	const items = [
		{ id: 'r2', title: 'Totals again', follows: 'r1', outcome: '', reason: '' },
		{ id: 'r3', title: 'Old draft', follows: '', outcome: 'withdrawn', reason: 'superseded by r2' },
		{ id: 'r1', title: 'Totals', follows: '', outcome: 'user-complete', reason: '' },
	];
	const rework = reworkOf(history, items, [comment('pending:r1'), comment('pending:r1'), comment('plan:file')]);
	assert.deepEqual(rework.sentBack.map((entry) => [entry.task, entry.to]), [['1-2', 'needs-rerun'], ['1-3', 'pending']]);
	assert.deepEqual(rework.failedRounds, [{ card: 'v-1', round: 1, verdict: 'fail', gates: ['g2', 'g3'] }]);
	assert.deepEqual(rework.followUps, [{ item: 'r2', title: 'Totals again', follows: 'r1' }]);
	assert.deepEqual(rework.withdrawn.map((entry) => entry.item), ['r3']);
	assert.deepEqual(rework.userComments, [{ item: 'r1', count: 2 }]);
	const lines = reworkLines('checkout', rework);
	assert.equal(lines[0], 'Rework on plan checkout: what had to be redone (the look back before the plan is done):');
	assert.match(lines.at(-1) ?? '', /^Group these by cause.*a cause behind two or more of them \(two tasks sent back for one cause is a repeat, even in one round\) gets one improvement item before the plan is done/);
});

test('a plan with nothing redone says so and still asks for what the record does not hold', () => {
	const lines = reworkLines('quiet', reworkOf([{ op: 'task.edit', id: '1-1', from: 'running', to: 'done' }], [], []));
	assert.ok(lines.includes('Tasks sent back (0):'));
	assert.match(lines.at(-1) ?? '', /^Nothing recorded was redone\. Add what you know/);
});

test('a task edit that leaves a task in needs-rerun (from equals to) is not sent back again', () => {
	const history = [
		{ id: '1-2', from: 'done', to: 'needs-rerun' },
		{ op: 'task.edit', id: '1-2', from: 'needs-rerun', to: 'needs-rerun', note: 'reworded' },
	];
	assert.deepEqual(reworkOf(history, [], []).sentBack.map((entry) => entry.task), ['1-2']);
});

test('a task sent back shows the evidence it had been finished with just before', () => {
	const history = [
		{ op: 'task.edit', id: '1-2', from: 'running', to: 'done', evidence: 'tax() implemented, rounding added' },
		{ id: '1-2', from: 'done', to: 'needs-rerun', evidence: 'failed verification (card v-1, round 1 of 3): g2' },
		{ op: 'task.edit', id: '1-2', from: 'running', to: 'done', evidence: 'bun test src/tax.test.ts: 1 pass' },
		{ id: '1-3', from: 'done', to: 'needs-rerun', evidence: 'failed verification (card v-1, round 1 of 3): g3' },
	];
	const lines = reworkLines('checkout', reworkOf(history, [], []));
	assert.ok(lines.includes('  1-2 done -> needs-rerun: failed verification (card v-1, round 1 of 3): g2 (it was finished with: "tax() implemented, rounding added")'), lines.join('\n'));
	assert.ok(lines.includes('  1-3 done -> needs-rerun: failed verification (card v-1, round 1 of 3): g3'), 'no earlier evidence: nothing is added');
});

const failed = (id: string, gates: string) => ({ id, from: 'done', to: 'needs-rerun', evidence: `failed verification (card v-1, round 1 of 3): ${gates}` });
const finished = (id: string, evidence: string) => ({ op: 'task.edit', id, from: 'running', to: 'done', evidence });

test('tasks finished without their gate command in the evidence get one shared-cause line before the closing line', () => {
	const history = [
		finished('1-2', 'tax() implemented, rounding added'),
		finished('1-3', 'totals done'),
		failed('1-2', 'g2 `bun test src/tax.test.ts` passes: 1 fail'),
		failed('1-3', 'g3 `bun test src/totals.test.ts` passes: 1 fail'),
	];
	const rework = reworkOf(history, [], []);
	assert.deepEqual(rework.withoutGateCommand, [{ task: '1-2', commands: ['bun test src/tax.test.ts'] }, { task: '1-3', commands: ['bun test src/totals.test.ts'] }]);
	const lines = reworkLines('checkout', rework);
	assert.equal(lines.at(-2), '1-2 and 1-3 were finished without their gate command in the evidence (bun test src/tax.test.ts, bun test src/totals.test.ts): a likely shared cause');
	assert.match(lines.at(-1) ?? '', /^Group these by cause/);
});

test('one task alone says it was finished without its gate command', () => {
	const lines = reworkLines('p', reworkOf([finished('1-2', 'done'), failed('1-2', 'g2 `bun test a.test.ts` passes: x')], [], []));
	assert.ok(lines.includes('1-2 was finished without its gate command in the evidence (bun test a.test.ts): a likely shared cause'), lines.join('\n'));
});

test('no line when the evidence names the command, the failure has no backticks, or the failure is not a gate', () => {
	const present = reworkOf([finished('1-2', 'ran  bun test a.test.ts: 3 pass'), failed('1-2', 'g2 `bun test a.test.ts` passes: x')], [], []);
	assert.deepEqual(present.withoutGateCommand, []);
	assert.deepEqual(reworkOf([finished('1-2', 'done'), failed('1-2', 'g2 tests pass: x')], [], []).withoutGateCommand, []);
	assert.deepEqual(reworkOf([finished('1-2', 'done'), { id: '1-2', from: 'done', to: 'needs-rerun', evidence: 'reopened for `bun test`' }], [], []).withoutGateCommand, []);
	assert.ok(!reworkLines('p', present).some((line) => line.includes('gate command')));
});

test('empty or missing finishing evidence counts as lacking the command; the same command on two tasks is listed once', () => {
	const history = [finished('1-2', ''), failed('1-2', 'g2 `bun test` passes: x'), failed('1-3', 'g3 `bun test` passes: y; g4 `bun lint` passes: z')];
	const rework = reworkOf(history, [], []);
	assert.deepEqual(rework.withoutGateCommand, [{ task: '1-2', commands: ['bun test'] }, { task: '1-3', commands: ['bun test', 'bun lint'] }]);
	assert.ok(reworkLines('p', rework).includes('1-2 and 1-3 were finished without their gate command in the evidence (bun test, bun lint): a likely shared cause'));
});
