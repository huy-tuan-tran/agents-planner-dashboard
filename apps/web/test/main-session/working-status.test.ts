// The temporary status row (apps/web/ui/chat/working-status.ts): what it says in each state, when there is no row, and how the time reads.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { ChatRow, ChatStatusRow, ChatTextRow, ChatToolRow } from '../../ui/lib/types.ts';
import { elapsedText, shortText, workingStatus, STALE_AFTER_MS } from '../../ui/chat/working-status.ts';

const START = Date.parse('2026-01-01T10:00:00.000Z');
const at = (offset: number): string => new Date(START + offset).toISOString();
const text = (id: string, role: ChatTextRow['role'], offset: number): ChatTextRow => ({ kind: 'text', id, rev: 1, at: at(offset), role, text: 'x', clipped: false, images: [] });
const tool = (id: string, name: string, input: string, done: boolean, offset = 1000): ChatToolRow => ({ kind: 'tool', id, rev: 1, at: at(offset), name, input, output: '', isError: false, done, orphan: false, clipped: false, editPatch: null, images: [] });
const status = (kind: ChatStatusRow['status']): ChatStatusRow => ({ kind: 'status', id: kind, rev: 1, at: at(2000), status: kind, text: '', clipped: false });
const now = START + 12_000;
const terminal = (rows: ChatRow[], extra: { waiting?: boolean; now?: number } = {}) => workingStatus({ rows, hostWorking: null, waiting: extra.waiting ?? false, now: extra.now ?? now });

test('a user message with no reply yet is Thinking, timed from that message', () => {
	assert.deepEqual(terminal([text('a', 'assistant', -5000), text('u', 'user', 0)]), { text: 'Thinking…', since: START });
});

test('an assistant mid-turn with no open tool is Thinking (thinking row, or a finished tool)', () => {
	assert.equal(terminal([text('u', 'user', 0), { kind: 'thinking', id: 't', rev: 1, at: at(500), text: '', clipped: false }])?.text, 'Thinking…');
	assert.equal(terminal([text('u', 'user', 0), tool('t', 'Read', 'a.ts', true)])?.text, 'Thinking…');
});

test('an open tool names the tool and its short input, cut to 60 characters on one line', () => {
	assert.equal(terminal([text('u', 'user', 0), tool('t', 'Bash', 'bun run test', false)])?.text, 'Running Bash: bun run test');
	const long = terminal([text('u', 'user', 0), tool('t', 'Bash', `echo ${'a'.repeat(100)}\nsecond line`, false)]);
	assert.equal(long?.text, `Running Bash: echo ${'a'.repeat(54)}…`);
	assert.equal(terminal([text('u', 'user', 0), tool('t', 'Bash', '', false)])?.text, 'Running Bash');
});

test('an open Agent or Task tool reads as a running agent with its description', () => {
	assert.equal(terminal([text('u', 'user', 0), tool('t', 'Agent', 'Review the diff', false)])?.text, 'Running agent: Review the diff');
	assert.equal(terminal([text('u', 'user', 0), tool('t', 'Task', 'Find callers', false)])?.text, 'Running agent: Find callers');
});

test('a permission prompt wins over everything, even for a host that is idle', () => {
	assert.equal(workingStatus({ rows: [text('u', 'user', 0), tool('t', 'Bash', 'ls', false)], hostWorking: true, waiting: true, now })?.text, 'Waiting for your permission');
	assert.equal(workingStatus({ rows: [text('u', 'user', 0)], hostWorking: false, waiting: true, now })?.text, 'Waiting for your permission');
});

test('idle shows no row: an assistant reply last, an interrupt, a stale tail, a host that is not working, nothing yet', () => {
	assert.equal(terminal([text('u', 'user', 0), text('a', 'assistant', 1000)]), null);
	assert.equal(terminal([text('u', 'user', 0), tool('t', 'Bash', 'ls', false), status('interrupted')]), null);
	assert.equal(terminal([text('u', 'user', 0)], { now: START + STALE_AFTER_MS + 1 }), null);
	assert.equal(terminal([]), null);
	assert.equal(workingStatus({ rows: [text('u', 'user', 0)], hostWorking: false, waiting: false, now }), null);
});

test('trailing notices that are not replies do not end the turn', () => {
	assert.equal(terminal([text('u', 'user', 0), status('dashboard-check')])?.text, 'Thinking…');
});

test('a chat session the host says works shows a row even while an assistant text streams, and uses its open tool', () => {
	assert.equal(workingStatus({ rows: [text('u', 'user', 0), text('a', 'assistant', 500)], hostWorking: true, waiting: false, now })?.text, 'Thinking…');
	assert.equal(workingStatus({ rows: [text('u', 'user', 0), tool('t', 'Grep', 'foo', false)], hostWorking: true, waiting: false, now })?.text, 'Running Grep: foo');
});

test("a tool left open by an earlier turn is not this turn's tool", () => {
	assert.equal(workingStatus({ rows: [tool('old', 'Bash', 'sleep 9', false, -9000), text('u', 'user', 0)], hostWorking: true, waiting: false, now })?.text, 'Thinking…');
});

test('elapsed time reads as seconds, minutes and seconds, hours and minutes', () => {
	assert.deepEqual([0, 12_400, 65_000, 600_000, 3_720_000, -5].map(elapsedText), ['0s', '12s', '1m 05s', '10m 00s', '1h 02m', '0s']);
	assert.equal(shortText('  a \n b  '), 'a b');
});
