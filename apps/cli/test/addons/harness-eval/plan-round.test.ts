// reserveEvalRound: the round is counted under the cap lock before any session starts, so two runs at the last round cannot both win.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { createPlan, extraPlanDir, readPlanMeta, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { claimAnswer, reserveEvalRound } from '../../../src/plan-cap-io.ts';

const base = mkdtempSync(path.join(tmpdir(), 'plan-round-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const ids = { session: '00000000-0000-4000-8000-0000000000d1', trace: 'tr_round' };
const commands = { askUser: 'pending.ts add question ...', raise: 'plans.ts cap ...' };

test('two reservations against a cap with one round left: exactly one wins and the count is exact', () => {
	createPlan(base, { id: 'rounds', title: 'Rounds' });
	const dir = extraPlanDir(base, 'rounds');
	updatePlanMeta(dir, { cap: { ...readPlanMeta(dir).cap, evalRounds: 2, evalRoundsUsed: 1 } });
	const results = [reserveEvalRound(base, 'rounds', ids, commands), reserveEvalRound(base, 'rounds', ids, commands)];
	assert.deepEqual(results.map((result) => result.ok), [true, false]);
	assert.equal(readPlanMeta(dir).cap.evalRoundsUsed, 2);
});

test('an answered question is claimed once: the first use wins, a second (a cap raise or another card answer) is refused', () => {
	createPlan(base, { id: 'answers', title: 'Answers' });
	const dir = extraPlanDir(base, 'answers');
	assert.deepEqual([claimAnswer(dir, '20261126-question-q1'), claimAnswer(dir, '20261126-question-q1')], [true, false]);
	assert.deepEqual(readPlanMeta(dir).cap.answeredItems, ['20261126-question-q1']);
});
