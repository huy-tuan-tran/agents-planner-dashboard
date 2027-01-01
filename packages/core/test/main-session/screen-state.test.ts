// What a terminal screen says before anything is typed into it (domain/screen-state.ts): the input box, its unsent text and a turn shown above it.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { inputText, screenState, turnAboveInput, withDraft } from '@agent-planner/core/domain/screen-state.ts';

const RULE = '─'.repeat(40);
const box = (input: string, ...footer: string[]) => ['⏺ Done.', RULE, input, RULE, ...footer];

test('an empty box, its hint and the older boxed form hold nothing; typed and wrapped text is read whole', () => {
	assert.equal(inputText(box('❯ ')), '');
	assert.equal(inputText(box('❯ Try "fix the failing test"')), '');
	assert.equal(inputText(box('❯ Press up to edit queued messages', '  esc to interrupt')), '', 'the hint of a queued message');
	assert.equal(inputText(['╭───╮', '│ >        │', '╰───╯']), '');
	assert.equal(inputText(box('❯ half a line')), 'half a line');
	assert.equal(inputText(['⏺ Done.', RULE, '❯ first line', '  second line', RULE]), 'first line second line');
	assert.equal(inputText(['Do you want to proceed?', '❯ 1. Yes', '  2. No']), null, 'a dialog has no input box');
});

test('unsent text a terminal reports beside its screen is put back on the prompt line, so every reader sees it', () => {
	assert.equal(inputText(withDraft(box('❯'), 'half a line')), 'half a line');
	assert.equal(inputText(withDraft(box('❯', '  auto mode on'), 'first line\nsecond line')), 'first line second line');
	assert.equal(screenState(withDraft(box('❯', '  auto mode on'), 'half a line')), 'idle');
	assert.equal(inputText(withDraft(['╭───╮', '│ >        │', '╰───╯'], 'half a line')), 'half a line');
	assert.equal(inputText(withDraft(box('❯ Try "fix the failing test"'), 'half a line')), 'half a line', 'the hint gives way to the text');
	assert.deepEqual(withDraft(box('❯ half a line'), 'half a line'), box('❯ half a line'), 'a screen that shows it already is left alone');
	assert.deepEqual(withDraft(box('❯'), ' \n '), box('❯'));
	const dialog = ['Do you want to proceed?', '❯ 1. Yes', '  2. No'];
	assert.deepEqual(withDraft(dialog, 'half a line'), dialog, 'no input box: nothing to put it on');
});

test('a named session, whose name Claude Code draws in the rule above the input line, reads like any other', () => {
	const named = (input: string) => [`${'─'.repeat(60)} Fix the login ──`, input, '─'.repeat(77), '  ⏵⏵ auto mode on (shift+tab to cycle)'];
	assert.equal(screenState(named('❯ ')), 'idle');
	assert.equal(inputText(named('❯ ')), '');
	assert.equal(inputText(named('❯ my own words')), 'my own words');
	assert.equal(inputText(withDraft(named('❯'), 'my own words')), 'my own words');
	assert.equal(screenState([`${'─'.repeat(60)} not a rule`, '❯ ', '─'.repeat(77)]), 'unreadable');
});

test('a spinner just above the box is a running turn; a bullet far up the conversation is not', () => {
	assert.equal(turnAboveInput(['✻ Cooking… (esc to interrupt)', ...box('❯ ').slice(1)]), true);
	assert.equal(turnAboveInput(['* a list item…', 'one', 'two', 'three', 'four', ...box('❯ ')]), false);
});

test('a longer footer is read only when the caller allows it', () => {
	const screen = box('❯ ', 'status', 'mode', 'agent 1', 'agent 2', 'agent 3', 'agent 4');
	assert.equal(screenState(screen), 'unreadable');
	assert.equal(screenState(screen, { maxFooterLines: 12 }), 'idle');
});
