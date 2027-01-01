// What the board says about verify tasks: failures a card sent back, cards waiting on the user, the user's request for a card, open cards.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { openCards, repeatedGateLine, repeatedGates, verifyFailures, verifyRequested, verifyWaiting } from '@agent-planner/core/domain/verify-board.ts';
import { newVerifyCard } from '@agent-planner/core/domain/verify-cards.ts';
import type { ManifestTask, VerifyCard } from '@agent-planner/core/types/plans.ts';

const card = (id: string, verify: Partial<VerifyCard> = {}, checks = ['1-1', '1-2']): ManifestTask => ({ id, status: 'pending', kind: 'verify', depends_on: checks, verify: { ...newVerifyCard(checks), ...verify } });
const sentBack = (id: string, cardId: string, round = 1, reason = 'g2 `bun test` 3 errors'): ManifestTask => ({ id, status: 'needs-rerun', outcome: `failed verification (card ${cardId}, round ${round} of 3): ${reason}` });

test('verifyFailures lists the checked tasks an open card sent back, with round, limit and reason', () => {
	const tasks = [sentBack('1-1', 'v-1', 2), { id: '1-2', status: 'done' as const }, card('v-1', { round: 2 })];
	assert.deepEqual(verifyFailures({ tasks }), [{ card: 'v-1', task: '1-1', round: 2, max: 3, reason: 'g2 `bun test` 3 errors', repeated: [] }]);
});

test('verifyFailures ignores a needs-rerun task for other reasons, a task the card does not check, and a closed card', () => {
	const closed = [sentBack('1-1', 'v-1'), card('v-1', { state: 'accepted' })];
	assert.deepEqual(verifyFailures({ tasks: closed }), []);
	const unrelated = [{ id: '1-1', status: 'needs-rerun' as const, outcome: 'flaky, rerun it' }, sentBack('9-9', 'v-1'), card('v-1')];
	assert.deepEqual(verifyFailures({ tasks: unrelated }), []);
	const done = [{ ...sentBack('1-1', 'v-1'), status: 'done' as const }, card('v-1')];
	assert.deepEqual(verifyFailures({ tasks: done }), []);
});

test('a card waiting on the user is a waiting entry, not a failure to rerun', () => {
	const tasks = [sentBack('1-1', 'v-1', 3), card('v-1', { state: 'waiting-user', question: 'q-1' })];
	assert.deepEqual(verifyFailures({ tasks }), []);
	assert.deepEqual(verifyWaiting({ tasks }), [{ card: 'v-1', question: 'q-1' }]);
	assert.deepEqual(verifyWaiting({ tasks: [card('v-1')] }), []);
});

test('openCards drops passed, accepted and stopped cards', () => {
	const states = ['open', 'running', 'waiting-user', 'passed', 'accepted', 'stopped'] as const;
	const tasks = states.map((state) => card(`v-${state}`, { state }));
	assert.deepEqual(openCards({ tasks }).map((entry) => entry.id), ['v-open', 'v-running', 'v-waiting-user']);
});

test('verifyRequested: only the choice add with no card at all', () => {
	assert.equal(verifyRequested({ tasks: [] }, 'add'), true);
	assert.equal(verifyRequested({ tasks: [] }, undefined), false);
	assert.equal(verifyRequested({ tasks: [] }, null), false);
	assert.equal(verifyRequested({ tasks: [card('v-1', { state: 'passed' })] }, 'add'), false, 'a closed card is still a card');
});

test('a task that is not an object never throws', () => {
	const tasks = [null, 'x', 4, card('v-1')] as unknown as ManifestTask[];
	assert.deepEqual(verifyFailures({ tasks }), []);
	assert.equal(openCards({ tasks }).length, 1);
});

const round = (n: number, failing: string[]) => ({ round: n, at: '2026-11-26T00:00:00Z', verdict: failing.length ? ('fail' as const) : ('pass' as const), failing, unsure: [], gates: 'h', code: null });

test('a gate that failed in more than one round is a repeat, worded for the process-problem rule', () => {
	const verify = { rounds: [round(1, ['g2', 'g3']), round(2, ['g2']), round(3, ['g2', 'g1'])] };
	assert.deepEqual(repeatedGates({ verify }), [{ gate: 'g2', rounds: [1, 2, 3] }]);
	assert.equal(repeatedGateLine({ gate: 'g2', rounds: [1, 2] }), 'g2 failed in rounds 1 and 2: the same cause again is a process problem: also add a task for what lets it through (verify-cards skill, "After every verdict")');
	assert.match(repeatedGateLine({ gate: 'g2', rounds: [1, 2, 3] }), /^g2 failed in rounds 1, 2 and 3: /);
	assert.deepEqual(repeatedGates({ verify: { rounds: [round(1, ['g2']), round(2, ['g3'])] } }), []);
});

test('verifyFailures carries the card\'s repeated gates so the board line can name them', () => {
	const tasks = [sentBack('1-1', 'v-1', 2), card('v-1', { round: 2, rounds: [round(1, ['g2']), round(2, ['g2'])] })];
	assert.deepEqual(verifyFailures({ tasks })[0]?.repeated, [{ gate: 'g2', rounds: [1, 2] }]);
});
