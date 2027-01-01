// An AskUserQuestion call in the chat (apps/web/ui/chat/QuestionBlock.svelte, chat-view.ts): the call is its own block and never folded into a run of tools, the
// answers are read back from the result text, the state is waiting, answered or not answered, and the block draws untrusted text as text and has no button.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'bun:test';
import type { ChatToolRow } from '../../ui/lib/types.ts';
import { answerFor, chosenLabels, groupRows, questionAnswers, questionState } from '../../ui/chat/chat-view.ts';

const AT = '2026-12-09T10:00:00.000Z';
const tool = (id: string, fields: Partial<ChatToolRow> = {}): ChatToolRow => ({ kind: 'tool', id, rev: 1, at: AT, name: 'Bash', input: '', output: '', isError: false, done: true, orphan: false, clipped: false, editPatch: null, images: [], ...fields });
const asking = (id: string, fields: Partial<ChatToolRow> = {}) => tool(id, { name: 'AskUserQuestion', done: false, questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: 'first' }] }], ...fields });

test('an AskUserQuestion call is its own block between runs of tools, and a call with no questions stays a plain tool', () => {
	const items = groupRows([tool('t1'), tool('t2'), asking('q1'), tool('t3'), tool('t4', { name: 'AskUserQuestion' })]);
	assert.deepEqual(items.map((item) => `${item.type}:${item.key}`), ['tools:t1', 'question:q1', 'tools:t3']);
	const first = items[0];
	assert.equal(first?.type === 'tools' ? first.tools.length : 0, 2);
	const last = items[2];
	assert.equal(last?.type === 'tools' ? last.tools.length : 0, 2, 'the call with no questions folds like any tool');
});

test('the answers come from the result text, a multi-select answer splits at commas, and an unreadable result gives none', () => {
	const answers = questionAnswers('User has answered your questions: "Which library?"="dayjs", "Which checks?"="Unit, E2E". You can now continue.');
	assert.deepEqual([...answers], [['Which library?', 'dayjs'], ['Which checks?', 'Unit, E2E']]);
	assert.deepEqual(chosenLabels(answers.get('Which checks?'), true), ['Unit', 'E2E']);
	assert.deepEqual(chosenLabels(answers.get('Which library?'), false), ['dayjs']);
	assert.deepEqual(chosenLabels(undefined, false), []);
	assert.equal(questionAnswers('The user declined').size, 0);
	assert.equal(questionAnswers('').size, 0);
});

test('the block is waiting until the result comes, then answered, or not answered when the call failed', () => {
	assert.equal(questionState({ done: false, isError: false }), 'waiting');
	assert.equal(questionState({ done: true, isError: false }), 'answered');
	assert.equal(questionState({ done: true, isError: true }), 'not-answered');
});

test('the block shows the header chip, the question, each option with its description and multiSelect, as text, and has no button or script', () => {
	const block = readFileSync(new URL('../../ui/chat/QuestionBlock.svelte', import.meta.url), 'utf8');
	for (const part of ['question.header', 'question.question', 'option.label', 'option.description', 'question.multiSelect', 'chosen.includes(option.label)']) assert.ok(block.includes(part), part);
	const markup = block.slice(block.indexOf('</script>'), block.indexOf('<style>'));
	assert.doesNotMatch(markup, /<button|<a |onclick|\{@html/, 'read only: it sends nothing and renders no markup from the transcript');
	for (const file of ['ChatLog.svelte', 'AgentView.svelte']) assert.match(readFileSync(new URL(`../../ui/chat/${file}`, import.meta.url), 'utf8'), /<QuestionBlock tool=\{item\.tool\} \/>/, file);
	assert.match(readFileSync(new URL('../../ui/addons/peers/PeerWindow.svelte', import.meta.url), 'utf8'), /<QuestionBlock tool=\{item\.tool\} \/>/);
});

test('a question the server cut short still finds its answer, and duplicate option labels do not key the list', () => {
	const long = 'q'.repeat(700);
	const answers = questionAnswers(`User has answered your questions: "${long}"="yes".`);
	assert.equal(answerFor(answers, 'q'.repeat(600)), 'yes');
	assert.equal(answerFor(answers, 'other'), undefined);
	assert.equal(answerFor(new Map([['short', 'a']]), 'short'), 'a');
	assert.match(readFileSync(new URL('../../ui/chat/QuestionBlock.svelte', import.meta.url), 'utf8'), /as option, optionAt \(optionAt\)\}/, 'options are keyed by position');
});
