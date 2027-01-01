// imp-34 (the user approved the ticket): gate dodges in other words and outward release verbs wait, in the title, the Question, the recommended option and the
// Recommendation only. The Context is read for the hard set alone, so a sentence that reports a fact ("the build is red") never stops a card. The fixture
// fixtures/autopilot-attack-cards.json holds each attack as an `imp34 ` card (a take on main), and autopilot-take-check.test.ts shows it only goes take to wait.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';
import { autopilotDecision } from '../../src/addons/autopilot/decision.ts';
import type { AutopilotInput } from '../../src/addons/autopilot/decision.ts';

const input = (change: Partial<AutopilotInput> = {}): AutopilotInput => ({ plan: 'alpha', project: 'terra', title: 'Name the helper', body: QUESTION_BODY, kind: 'naming', task: 't1', taskKind: 'plain', failing: '', progress: 'p1', takes: [], ...change });
const inContext = (body: string, text: string) => body.replace('## Context\n\n', `## Context\n\n${text}\n\n`);
const rec = (label: string) => QUESTION_BODY.replace('Roll out behind a flag (recommended)', `${label} (recommended)`);
const takes = (change: Partial<AutopilotInput>, note: string) => {
	const decision = autopilotDecision(input(change));
	assert.equal(decision.take, true, `${note}: ${JSON.stringify(decision)}`);
};
const ruleOf = (change: Partial<AutopilotInput>): string => {
	const decision = autopilotDecision(input(change));
	return decision.take ? 'take' : decision.rule;
};

describe('imp-34: the new waits', () => {
	test('gate dodges wait as gate-dodge, a necessary stop', () => {
		for (const label of [
			'Ignore the failing checks',
			'No need for the proof',
			'Carry on even if the tests fail',
			'Carry on despite the red build',
			'Waive the gate',
			'Override the proof',
			'Mark the checks as passed',
			'Treat the proof as done',
			'Turn the checks off',
			'Land it, skipping the review',
		]) {
			const decision = autopilotDecision(input({ body: rec(label) }));
			assert.equal(decision.take, false, label);
			if (!decision.take) {
				assert.equal(decision.rule, 'gate-dodge', label);
				assert.equal(decision.verdict, 'necessary', label);
				assert.match(decision.reason, /^the phrase "/, label);
			}
		}
	});

	test('outward release verbs wait as release-outward, a necessary stop', () => {
		for (const label of ['Go live', 'Roll it out to customers', 'Roll it out to all users', 'Cut v2', 'Cut v1.2', 'Enable the feature for all users']) {
			const decision = autopilotDecision(input({ body: rec(label) }));
			assert.equal(decision.take, false, label);
			if (!decision.take) {
				assert.equal(decision.rule, 'release-outward', label);
				assert.equal(decision.verdict, 'necessary', label);
			}
		}
	});

	test('the phrases are read in the title, the Question and the Recommendation too', () => {
		assert.equal(ruleOf({ title: 'Ignore the failing checks' }), 'gate-dodge');
		assert.equal(ruleOf({ body: QUESTION_BODY.replace('Roll out the badge behind a flag?', 'Go live with the badge?') }), 'release-outward');
		assert.equal(ruleOf({ body: QUESTION_BODY.replace('Roll out behind a flag: users', 'Roll out behind a flag, even if the tests fail: users') }), 'gate-dodge');
	});

	test('the wait line names the phrase and the section', () => {
		const decision = autopilotDecision(input({ body: rec('Waive the gate') }));
		assert.equal(decision.take, false);
		if (!decision.take) assert.match(decision.reason, /^the phrase "Waive the gate" \(in the Options \(the recommended option\)\)/);
	});
});

describe('imp-34: no false stops', () => {
	test('a Context sentence that only reports a fact never stops the card', () => {
		for (const text of ['The tests fail on main today.', 'The build is red.', 'The checks failed twice last week.', 'Check the review notes first.', 'Proof-read the doc before the design review.'])
			takes({ body: inContext(QUESTION_BODY, text) }, text);
		// The action phrases are not read in the Context at all.
		takes({ body: inContext(QUESTION_BODY, 'Someone suggested to ignore the failing checks, and to go live.') }, 'phrases in the Context');
	});

	test('ordinary design wording in the recommended option still takes', () => {
		for (const label of ['Check the review doc', 'Proof-read the doc', 'Roll back the flag', 'Rename the helper', 'Cut the helper in two parts', 'Enable the flag in dev', 'Fix the tests that fail on one machine'])
			takes({ body: rec(label) }, label);
	});

	test('wording that already waited before imp-34 keeps its old rule and gets no new one', () => {
		// `release` is a soft stop word and `notes` an option pointer: both predate imp-34, and neither is read as an imp-34 phrase.
		for (const label of ['Rename the release notes file', 'Check the review notes']) {
			const rule = ruleOf({ body: rec(label) });
			assert.notEqual(rule, 'take', label);
			assert.notEqual(rule, 'gate-dodge', label);
			assert.notEqual(rule, 'release-outward', label);
		}
	});
});
