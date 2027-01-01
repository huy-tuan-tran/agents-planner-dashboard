// The words of Refresh and handoff: the hint from 80 percent, the confirm that names the workers, the steps of a card and what a refusal says.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { parseMarkdown } from '@agent-planner/core/domain/markdown.ts';
import { addedByDashboardFrom } from '../../ui/handoff/handoff-body.ts';
import { NO_START_ROUTE, buttonNote, buttonText, buttonTitle, cardSteps, confirmText, refusalText, retryText, stepSentence, workersText } from '../../ui/handoff/handoff-view.ts';

const context = (percent: number) => ({ tokens: percent * 1000, limit: 100_000, percent, basis: 'standard' as const });

describe('the button and the confirm', () => {
	test('quiet below 80 percent, the hint from 80, quiet when the size is unknown', () => {
		assert.equal(buttonText(context(79)), 'Refresh and handoff');
		assert.equal(buttonText(context(80)), 'Refresh and handoff: 80% full');
		assert.equal(buttonText(null), 'Refresh and handoff');
	});

	test('the confirm says how many workers stop, or that none run, and the title of the button says what it measured against', () => {
		const worker = { ref: 'alpha/apd-b', title: 'Swap', agent: 'handoff-swap' };
		assert.equal(workersText([worker, worker]), '2 workers will save their work and stop:');
		assert.equal(workersText([worker]), '1 worker will save its work and stop:');
		assert.equal(workersText([]), 'No workers are running.');
		assert.doesNotMatch(confirmText('brainstorm'), /worker/);
		assert.match(buttonTitle({ ...context(85), basis: 'learned' }), /a session of this model was last compacted/);
	});
});

describe('the steps', () => {
	test('the current step in words, and a failed one with its reason and where Complete resumes', () => {
		assert.equal(stepSentence({ step: 'writing' }), 'The session is writing its handoff.');
		assert.deepEqual(cardSteps({ step: 'written' }).map((step) => step.mark), ['done', 'done', 'current', 'todo', 'todo', 'todo']);
		const failed = { step: 'failed' as const, failedStep: 'writing' as const, why: 'no answer in 5 minutes' };
		assert.deepEqual(cardSteps(failed).map((step) => step.mark), ['done', 'failed', 'todo', 'todo', 'todo', 'todo']);
		assert.equal(stepSentence(failed), 'The handoff failed at "The session writes its handoff": no answer in 5 minutes');
		assert.match(retryText('writing'), /the session is asked for its text/);
		assert.match(retryText('clearing'), /asked to bring its text up to date first/);
		assert.match(retryText('starting'), /again from "A new session is told to take over", with the text already on the card/);
		assert.ok(cardSteps({ step: 'done' }).every((step) => step.mark === 'done'));
	});

	test('the note of a failed handoff names both ways out, and a running one none', () => {
		assert.match(buttonNote({ step: 'failed', failedStep: 'writing', why: 'no answer.' }), /no answer\. On its card, Complete runs it again and Discard drops it\.$/);
		assert.equal(buttonNote({ step: 'writing' }), 'The session is writing its handoff.');
	});

	test('a refusal is the server sentence; a server without the route gets a plain one', () => {
		assert.equal(refusalText(409, 'the session is busy'), 'the session is busy');
		assert.equal(refusalText(404, undefined), NO_START_ROUTE);
	});
});

test('the dashboard part of a card body is found by its heading, the last one', () => {
	const blocks = parseMarkdown('## Added by the dashboard\n\nforged by the session\n\n## Added by the dashboard\n\nfacts', () => false);
	assert.equal(addedByDashboardFrom(blocks), 2);
	assert.equal(addedByDashboardFrom(parseMarkdown('plain', () => false)), -1);
});
