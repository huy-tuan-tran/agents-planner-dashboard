// What a Complete on a cap question gives, shown next to its recommended option (apps/web/ui/review/review-view.ts, capCompleteGives).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { QUESTION_BODY, capQuestionBody } from '@agent-planner/test-support/question-card.ts';
import { capCompleteGives, isRecommendedOption } from '../../ui/review/review-view.ts';

test('a cap question shows the round count its recommended option gives', () => {
	assert.equal(capCompleteGives({ kind: 'question', task: 'cap:eval', body: capQuestionBody() }), 'Complete gives 6 rounds');
	assert.equal(capCompleteGives({ kind: 'question', task: 'cap:verify', body: capQuestionBody('- **Raise to one round (recommended):** the stop case gets its run, at the cost of the sessions it takes.') }), 'Complete gives 1 round');
});

test('a cap question whose recommended option names no visible count says Complete gives none', () => {
	const hidden = capQuestionBody('- **Raise the cap to [6](x) rounds (recommended):** the stop cases get their runs, at the cost of the sessions they take.');
	assert.match(capCompleteGives({ kind: 'question', task: 'cap:eval', body: hidden }) ?? '', /^Complete gives no round count/);
});

test('any other card shows nothing', () => {
	assert.equal(capCompleteGives({ kind: 'question', task: '1-1', body: capQuestionBody() }), null);
	assert.equal(capCompleteGives({ kind: 'question', task: '', body: QUESTION_BODY }), null);
	assert.equal(capCompleteGives({ kind: 'review', task: 'cap:eval', body: capQuestionBody() }), null);
});

test('the count shows on the list item that carries the "(recommended)" mark', () => {
	assert.equal(isRecommendedOption([{ value: 'Raise the cap to 6 rounds (recommended):' }, { value: ' the stop cases get their runs.' }]), true);
	assert.equal(isRecommendedOption([{ value: 'Stop here:' }, { value: ' nothing more is spent.' }]), false);
});
