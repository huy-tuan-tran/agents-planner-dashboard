// What the chat box may type into a terminal: a trailing backslash is dropped, because Claude Code reads "\" + Enter as a new line in the
// input box, so "update status\" would never be submitted and the next message would join it.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { cleanChatMessage, messageNeedle } from '../../src/main-session-io.ts';

test('a trailing backslash (typo next to Enter) is not typed', () => {
	assert.equal(cleanChatMessage('update status\\'), 'update status');
});

test('backslashes and the spaces around them at the end are all dropped', () => {
	assert.equal(cleanChatMessage('update status \\ \\\\  '), 'update status');
});

test('a backslash inside the text stays', () => {
	assert.equal(cleanChatMessage('open C:\\temp\\x now'), 'open C:\\temp\\x now');
});

test('lines are kept: CRLF becomes LF, control characters and tabs go, trailing spaces per line go, blank lines are at most one', () => {
	assert.equal(cleanChatMessage('one  \r\ntwo\u0007\tx\n\n\n\nthree'), 'one\ntwo x\n\nthree');
	assert.equal(cleanChatMessage('  indented\n    code'), 'indented\n    code');
});

test('only the end of the whole message loses its backslash, not the end of an inner line', () => {
	assert.equal(cleanChatMessage('one\\\ntwo\\'), 'one\\\ntwo');
});

test('the length cap and the line cap hold', () => {
	assert.equal(cleanChatMessage('x'.repeat(5000)).length, 4000);
	assert.equal(cleanChatMessage(Array.from({ length: 500 }, (_, i) => `l${i}`).join('\n')).split('\n').length, 200);
});

test('the transcript needle of a multi-line message is its first line (a transcript line holds the newlines escaped)', () => {
	assert.equal(messageNeedle('update status'), 'update status');
	assert.equal(messageNeedle('first line\nsecond'), 'first line');
	assert.equal(messageNeedle('\nsecond'), 'second');
	assert.equal(messageNeedle('x'.repeat(300)).length, 200);
});

test('a message of only backslashes is empty', () => {
	assert.equal(cleanChatMessage(' \\\\ '), '');
});
