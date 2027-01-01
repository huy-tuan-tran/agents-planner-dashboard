// What the page says about verify tasks (apps/web/ui/task-board/verify-view.ts): the chip, the bar's three looks, and the question
// "Mark plan done" asks while a card is open.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { VerifyCardState } from '@agent-planner/core/types/plans.ts';
import type { StatePayload, Task, VerifySummary } from '../../ui/lib/types.ts';
import { gatePills, isOpenVerifyCard, markDoneQuestion, verifyChip, verifyRequestView, verifyStateWords } from '../../ui/task-board/verify-view.ts';

const verify = (state: VerifyCardState, round = 1, maxRounds = 3, ready = false): VerifySummary => ({ state, round, max_rounds: maxRounds, question: '', ready, lastResults: [] });
const card = (state: VerifyCardState, round = 1): Pick<Task, 'id' | 'title' | 'kind' | 'verify'> => ({ id: 'v1', title: 'Verify it', kind: 'verify', verify: verify(state, round) });
const button = (fields: Partial<Pick<StatePayload, 'isRootPlan' | 'hasVerifyCard' | 'verifyChoice'>> & { status?: 'active' | 'draft' | 'done' } = {}) =>
	verifyRequestView({ plan: { id: 'p', title: 'P', status: fields.status ?? 'active' }, isRootPlan: fields.isRootPlan ?? true, hasVerifyCard: fields.hasVerifyCard ?? false, verifyChoice: fields.verifyChoice ?? null });

describe('the chip', () => {
	test('names the round and each state in words', () => {
		const words = (state: VerifyCardState, ready = false) => verifyStateWords(verify(state, 1, 3, ready));
		assert.equal(words('open'), 'waiting for its tasks', 'a task it checks is not done');
		assert.equal(words('open', true), 'ready', 'every task it checks is done');
		assert.equal(words('running'), 'checking');
		assert.equal(words('waiting-user'), 'waiting on you');
		assert.deepEqual([words('passed'), words('accepted'), words('stopped')], ['passed', 'accepted', 'stopped']);
	});

	test('a card gets "verify · round r of max · words"; any other task gets none', () => {
		assert.equal(verifyChip(card('running')), 'verify · round 1 of 3 · checking');
		assert.equal(verifyChip({ kind: 'verify', verify: verify('open', 0, 5) }), 'verify · round 0 of 5 · waiting for its tasks');
		assert.equal(verifyChip({}), null);
		assert.equal(verifyChip({ kind: 'verify' }), null);
	});
});

describe('the Verify the result button', () => {
	test('shows on an active root plan with no verify task and no request', () => {
		assert.deepEqual(button(), { kind: 'ask', text: '' });
	});

	test('after a click it says what was requested (the page adds Undo)', () => {
		assert.deepEqual(button({ verifyChoice: { choice: 'add', at: 'x' } }), { kind: 'requested', text: 'Verification requested: the main session adds a verify task on its next turn' });
	});

	test('is gone once a verify task exists, on a sub plan, and on a draft or done plan', () => {
		assert.equal(button({ hasVerifyCard: true }), null);
		assert.equal(button({ hasVerifyCard: true, verifyChoice: { choice: 'add', at: 'x' } }), null);
		assert.equal(button({ isRootPlan: false }), null);
		assert.equal(button({ status: 'draft' }), null);
		assert.equal(button({ status: 'done' }), null);
	});
});

describe('the gate pills', () => {
	const lastResults = [
		{ gate: 'g1', verdict: 'pass' as const, text: '`test -f b.txt`' },
		{ gate: 'g2', verdict: 'fail' as const, text: 'the README says hello' },
		{ gate: 'g3', verdict: 'unsure' as const, text: '' },
	];

	test('a card shows one pill per gate of its last round, titled with the gate text', () => {
		assert.deepEqual(gatePills({ kind: 'verify', verify: { ...verify('open', 1), lastResults } }), [
			{ text: 'g1 pass', title: '`test -f b.txt`', look: 'done' },
			{ text: 'g2 fail', title: 'the README says hello', look: 'needs-rerun' },
			{ text: 'g3 unsure', title: 'g3', look: 'pending' },
		]);
	});

	test('a task that is not a card, or a card with no round, shows none', () => {
		assert.deepEqual(gatePills({ verify: { ...verify('open'), lastResults } }), []);
		assert.deepEqual(gatePills({ kind: 'verify', verify: { ...verify('open', 0), lastResults: [] } }), []);
		assert.deepEqual(gatePills({ kind: 'verify' }), []);
	});
});

describe('Mark plan done', () => {
	test('asks while a card is open, naming it', () => {
		for (const state of ['open', 'running', 'waiting-user'] as const) assert.equal(isOpenVerifyCard(verify(state)), true, state);
		assert.match(markDoneQuestion([{ id: 'a' }, card('waiting-user')]) ?? '', /Verify task "Verify it" is not finished: waiting on you \(round 1 of 3\)/);
	});

	test('does not ask with no card, or a card that passed, was accepted or stopped', () => {
		assert.equal(markDoneQuestion([{ id: 'a' }]), null);
		for (const state of ['passed', 'accepted', 'stopped'] as const) assert.equal(markDoneQuestion([card(state)]), null, state);
	});
});
