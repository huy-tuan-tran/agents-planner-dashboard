// The question card shape pending.ts enforces: the four sections, 2 to 4 options with exactly one bold "(recommended)", each saying more than its
// name, and the "How to answer" ending added once.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { QUESTION_BODY, capQuestionBody } from '@agent-planner/test-support/question-card.ts';
import { HOW_TO_ANSWER, questionCardProblems, recommendedRounds, withHowToAnswer } from '@agent-planner/core/domain/question-card.ts';

test('a card with the four sections, one bold recommended option and options that say what they cost passes', () => {
	assert.deepEqual(questionCardProblems(QUESTION_BODY), []);
	assert.deepEqual(questionCardProblems(`${QUESTION_BODY}\n## Why it matters\n\nExtra sections are fine.\n`), []);
});

test('a missing or empty section is named', () => {
	assert.deepEqual(questionCardProblems('Should we ship?'), ['## Question: missing or empty', '## Context: missing or empty', '## Options: missing or empty', '## Recommendation: missing or empty']);
	const noContext = QUESTION_BODY.replace(/## Context\n[\s\S]*?(?=## Options)/, '## Context\n\n');
	assert.deepEqual(questionCardProblems(noContext), ['## Context: missing or empty']);
});

test('options: 2 to 4, exactly one recommended and in bold, "(default)" renamed, and each more than a name', () => {
	const options = (lines: string) => QUESTION_BODY.replace(/## Options\n[\s\S]*?(?=## Recommendation)/, `## Options\n\n${lines}\n\n`);
	const one = options('- **Ship it (recommended):** it goes out today behind the flag, about 5k tokens.');
	assert.ok(questionCardProblems(one).some((problem) => /1 option\(s\); give 2 to 4/.test(problem)));
	const none = options('- **Ship it:** it goes out today behind the flag, about 5k tokens.\n- Wait: nothing ships until the review next week is done.');
	assert.ok(questionCardProblems(none).some((problem) => /mark exactly one option "\(recommended\)" \(found 0\)/.test(problem)));
	const two = options('- **Ship it (recommended):** it goes out today behind the flag.\n- Wait (recommended): nothing ships until the review next week.');
	assert.ok(questionCardProblems(two).some((problem) => /found 2/.test(problem)));
	const plain = options('- Ship it (recommended): it goes out today behind the flag, about 5k tokens.\n- Wait: nothing ships until the review next week is done.');
	assert.ok(questionCardProblems(plain).some((problem) => /label in bold/.test(problem)));
	const legacy = options('- **Ship it (recommended):** it goes out today behind the flag.\n- **Wait (default):** nothing ships until the review next week.');
	assert.ok(questionCardProblems(legacy).some((problem) => /"\(default\)" is now "\(recommended\)"/.test(problem)));
	const thin = options('- **Ship it (recommended)**\n- Wait');
	assert.ok(questionCardProblems(thin).some((problem) => /say what happens and what it costs for each option, not only its name \(2 option\(s\) too short\)/.test(problem)));
});

test('"How to answer" is added once, at the end', () => {
	const once = withHowToAnswer(QUESTION_BODY);
	assert.ok(once.endsWith(HOW_TO_ANSWER));
	assert.equal(withHowToAnswer(once), once);
	assert.match(HOW_TO_ANSWER, /\*\*Complete\*\* picks the recommended option/);
});

test('a cap card\'s recommended option names the round count a Complete gives: one whole number, the total', () => {
	assert.deepEqual(recommendedRounds(capQuestionBody()), { ok: true, rounds: 6, token: '6', label: 'Raise the cap to 6 rounds' });
	assert.deepEqual(recommendedRounds(capQuestionBody('- **Raise to 12 (recommended):** every case gets its runs, at the cost of the sessions it takes.')), { ok: true, rounds: 12, token: '12', label: 'Raise to 12' });
	assert.deepEqual(recommendedRounds(capQuestionBody('- **Raise the cap to six rounds (recommended):** the stop cases get their runs, at the cost of the sessions.')), { ok: true, rounds: 6, token: 'six', label: 'Raise the cap to six rounds' });
});

test('a cap card whose recommended option names no single round count is refused: no guessing', () => {
	const refused = (recommended: string, why: RegExp) => {
		const found = recommendedRounds(capQuestionBody(recommended));
		assert.equal(found.ok, false, recommended);
		if (!found.ok) assert.match(found.problem, why, recommended);
	};
	refused('- **Raise the cap (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /names no round count/);
	refused('- **Raise the cap to 6 rounds (recommended):** 4 stop cases get their runs, at the cost of the sessions.', /names more than one number/);
	refused('- **Raise from 3 to 6 (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /names more than one number/);
	refused('- **Raise to 6 rounds (recommended):** two stop cases get their runs, at the cost of the sessions they take.', /names more than one number/);
	refused('- **Do not raise to 6 (recommended):** the plan ends here with the cases it has, nothing more spent.', /negation/);
	refused('- **Raise to 6, not 9 (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /more than one number|negation/);
	refused('- **Three more rounds (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /total/);
	refused('- **Raise by +3 (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /total/);
	refused('- **Raise to `6` (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /pasted|code/);
	refused('- **Raise to 6 (recommended):** the stop cases get their runs, at the cost of the sessions they take.\n  ```\n  plans.ts cap p --eval-rounds 9\n  ```', /one line|pasted/);
	refused('- **Raise to ٩ (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /pasted|digit/);
	refused('- **Raise to &#57; (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /pasted|digit/);
	refused('- **Raise to 2.5 (recommended):** the stop cases get their runs, at the cost of the sessions they take.', /whole number|more than one number/);
	const elsewhere = capQuestionBody('- **Raise the cap (recommended):** the stop cases get their runs, at the cost of the sessions they take.').replace('- **Stop here:**', '- **Raise to 9 instead:**');
	const onlyOther = recommendedRounds(elsewhere);
	assert.equal(onlyOther.ok, false, 'a number only in another option is not the recommended one\'s');
	assert.equal(recommendedRounds(QUESTION_BODY.replace('about 5k tokens', 'about tokens')).ok, false);
	assert.equal(recommendedRounds('no options at all').ok, false);
});

test('a cap card whose recommended line holds a link, an image, a URL or an HTML tag is refused: the page would not show the number it hides', () => {
	const hidden = [
		'- **Raise the cap to [6](x) rounds (recommended):** the stop cases get their runs, at the cost of the sessions they take.',
		'- **Raise the cap to rounds (recommended):** ![](u?r=9) the stop cases get their runs, at the cost of the sessions they take.',
		'- **Raise the cap to <span>9</span> rounds (recommended):** the stop cases get their runs, at the cost of the sessions they take.',
		'- **Raise the cap (recommended):** the stop cases get their runs, see http://example.test/r9 for the cost of the sessions.',
		'- **Raise the cap (recommended):** the stop cases get their runs, see www.example.test/r9 for the cost of the sessions.',
	];
	for (const recommended of hidden) {
		const found = recommendedRounds(capQuestionBody(recommended));
		assert.equal(found.ok, false, recommended);
		if (!found.ok) assert.match(found.problem, /link, an image, a URL or an HTML tag/, recommended);
	}
	assert.deepEqual(recommendedRounds(capQuestionBody('- **Raise the cap to 6 rounds (recommended)**')), { ok: true, rounds: 6, token: '6', label: 'Raise the cap to 6 rounds' });
});
