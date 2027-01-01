// The plan cap's rules (domain/plan-cap.ts), pure: the default, counting an eval round, refusing at the cap, and raising a reached cap only on the
// user's answer.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { capSummary, changeCap, evalCapReached, evalRoundDecision, verifyRoundsUsed } from '@agent-planner/core/domain/plan-cap.ts';
import { parsePlanMeta } from '@agent-planner/core/storage/plans.ts';
import type { PlanCap } from '@agent-planner/core/types/plans.ts';

const fresh: PlanCap = { evalRounds: 3, verifyRounds: 3, evalRoundsUsed: 0, answeredItems: [] };
const commands = { askUser: 'pending.ts add question ...', raise: 'plans.ts cap ...' };

describe('the stored cap', () => {
	test('an unset, missing or invalid cap reads as 3 eval rounds and 3 verify rounds, none used', () => {
		for (const raw of [{}, { cap: null }, { cap: 'x' }, { cap: 5 }, { cap: { evalRounds: -1, verifyRounds: 0, evalRoundsUsed: 'many' } }]) {
			assert.deepEqual(parsePlanMeta(raw).cap, fresh);
		}
	});

	test('valid numbers are kept', () => {
		const cap = parsePlanMeta({ cap: { evalRounds: 5, verifyRounds: 2, evalRoundsUsed: 4, answeredItems: ['q', 7] } }).cap;
		assert.deepEqual(cap, { evalRounds: 5, verifyRounds: 2, evalRoundsUsed: 4, answeredItems: ['q'] });
	});
});

describe('an eval round', () => {
	test('counts while rounds are left, then refuses with the question item to ask and the raise command', () => {
		let cap = fresh;
		for (const used of [1, 2, 3]) {
			const decision = evalRoundDecision(cap, 'p', commands);
			assert.deepEqual(decision, { ok: true, used, left: 3 - used });
			cap = { ...cap, evalRoundsUsed: used };
		}
		assert.ok(evalCapReached(cap));
		const refused = evalRoundDecision(cap, 'p', commands);
		assert.equal(refused.ok, false);
		if (!refused.ok) assert.match(refused.message, /reached[\s\S]*pending\.ts add question[\s\S]*plans\.ts cap/);
	});
});

describe('changing the cap', () => {
	test('setting a cap that is not reached is free, and lowering is always free', () => {
		const change = changeCap(fresh, 0, { evalRounds: 6, verifyRounds: 2 });
		assert.ok(change.ok);
		if (change.ok) assert.deepEqual([change.cap.evalRounds, change.cap.verifyRounds], [6, 2]);
		const reached = { ...fresh, evalRoundsUsed: 3 };
		assert.ok(changeCap(reached, 0, { evalRounds: 1 }).ok);
	});

	test('raising a reached cap needs an answered item, and the same item raises it once', () => {
		const reached = { ...fresh, evalRoundsUsed: 3 };
		const without = changeCap(reached, 0, { evalRounds: 4 });
		assert.equal(without.ok, false);
		if (!without.ok) assert.match(without.message, /already reached[\s\S]*--item/);
		const answered = changeCap(reached, 0, { evalRounds: 4, answer: { item: 'q1', words: '', task: 'cap:eval', completed: true, recommended: 4 } });
		assert.ok(answered.ok);
		if (!answered.ok) return;
		assert.equal(answered.cap.evalRounds, 4);
		assert.deepEqual(answered.cap.answeredItems, ['q1']);
		const again = changeCap({ ...answered.cap, evalRoundsUsed: 4 }, 0, { evalRounds: 5, answer: { item: 'q1', words: '', task: 'cap:eval', completed: true, recommended: 5 } });
		assert.equal(again.ok, false);
		if (!again.ok) assert.match(again.message, /already raised/);
	});

	test('the user\'s words must name more rounds; no note means the card\'s recommended round count, and only that', () => {
		const reached = { ...fresh, evalRoundsUsed: 3 };
		const raised = changeCap(reached, 0, { evalRounds: 6, answer: { item: 'q', words: '', task: 'cap:eval', completed: true, recommended: 6 } });
		assert.ok(raised.ok, 'a Complete on a card recommending 6 raises the cap to 6');
		if (raised.ok) assert.equal(raised.cap.evalRounds, 6);
		const other = changeCap(reached, 0, { evalRounds: 4, answer: { item: 'q', words: '', task: 'cap:eval', completed: true, recommended: 6 } });
		assert.equal(other.ok, false, 'a Complete gives the recommended count, not another');
		if (!other.ok) assert.match(other.message, /recommended option[\s\S]*--eval-rounds 6/);
		const none = changeCap(reached, 0, { evalRounds: 4, answer: { item: 'q', words: '', task: 'cap:eval', completed: true, recommended: null } });
		assert.equal(none.ok, false, 'a card that names no count gives none: no guessing');
		if (!none.ok) assert.match(none.message, /names no single round count/);
		assert.equal(changeCap(reached, 0, { evalRounds: 4, answer: { item: 'q', words: '', task: 'cap:eval' } }).ok, false);
		const moved = changeCap(reached, 0, { evalRounds: 6, answer: { item: 'q', words: '', task: 'cap:eval', completed: false, recommended: 6 } });
		assert.equal(moved.ok, false, 'a Move to pickup with no comment is no Complete: it picks nothing');
		if (!moved.ok) assert.match(moved.message, /not Complete/);
		assert.ok(changeCap(reached, 0, { evalRounds: 5, answer: { item: 'q', words: 'make it 5, one more round each', task: 'cap:eval', completed: true, recommended: 6 } }).ok, 'a comment naming another count wins over the card');
		assert.equal(changeCap(reached, 0, { evalRounds: 4, answer: { item: 'q', words: 'no, stop', task: 'cap:eval' } }).ok, false);
		assert.ok(changeCap(reached, 0, { evalRounds: 5, answer: { item: 'q', words: 'two more rounds are fine', task: 'cap:eval' } }).ok);
	});

	test('an answer needs the cap marker for the kind it raises, and one item never raises both kinds', () => {
		const reached = { ...fresh, evalRoundsUsed: 3 };
		const wrong = changeCap(reached, 0, { evalRounds: 4, answer: { item: 'q', words: 'yes', task: 'v-1' } });
		assert.equal(wrong.ok, false);
		if (!wrong.ok) assert.match(wrong.message, /not asked for this cap[\s\S]*--task cap:eval/);
		assert.equal(changeCap(reached, 0, { evalRounds: 4, answer: { item: 'q', words: 'yes', task: 'cap:verify' } }).ok, false);
		assert.ok(changeCap({ ...fresh, verifyRounds: 3 }, 3, { verifyRounds: 4, answer: { item: 'q', words: 'one more round', task: 'cap:verify' } }).ok);
		assert.equal(changeCap({ ...reached }, 3, { evalRounds: 4, verifyRounds: 4, answer: { item: 'q', words: 'yes', task: 'cap:eval' } }).ok, false);
	});

	test('the verify cap is reached when a card has run that many rounds', () => {
		assert.equal(verifyRoundsUsed([]), 0);
		assert.equal(verifyRoundsUsed([1, 3, 2]), 3);
		assert.ok(changeCap(fresh, 2, { verifyRounds: 5 }).ok);
		assert.equal(changeCap(fresh, 3, { verifyRounds: 5 }).ok, false);
	});

	test('numbers out of range are refused', () => {
		assert.equal(changeCap(fresh, 0, { evalRounds: 99 }).ok, false);
		assert.equal(changeCap(fresh, 0, { verifyRounds: 0 }).ok, false);
	});

	test('the summary says what is used and when a cap is reached', () => {
		assert.match(capSummary({ ...fresh, evalRoundsUsed: 3 }, 1).join('\n'), /eval rounds: 3 of 3 used \(reached/);
		assert.match(capSummary(fresh, 0).join('\n'), /eval rounds: 0 of 3 used\n/);
	});
});
