// apps/server/src/transcript.ts: turning a Claude session transcript into chat messages, reading only what was
// appended, and proving a prompt was submitted. Unknown shapes are skipped, never thrown.
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { MAX_READ_BYTES, readTranscriptAppended, readTranscriptFrom, readTranscriptRecordsTail, promptArrival, toChatMessage, transcriptSize } from '../../src/transcript.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'dashboard-transcript-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const user = (text: string, uuid = 'u1') => JSON.stringify({ type: 'user', uuid, timestamp: '2026-10-13T01:00:00Z', message: { role: 'user', content: text } });
const assistant = (blocks: unknown[], uuid = 'a1') => JSON.stringify({ type: 'assistant', uuid, timestamp: '2026-10-13T01:00:05Z', message: { role: 'assistant', content: blocks } });

test('toChatMessage keeps typed prompts and assistant text, shrinks tool calls, drops everything else', () => {
	assert.deepEqual(toChatMessage(user('hello')), { uuid: 'u1', role: 'user', at: '2026-10-13T01:00:00Z', text: 'hello' });
	const reply = defined(toChatMessage(assistant([{ type: 'thinking', thinking: 'secret' }, { type: 'text', text: 'Done.' }, { type: 'tool_use', name: 'Bash', input: { command: 'rm -rf x' } }])), 'the assistant message');
	assert.equal(reply.text, 'Done.\n[used Bash]', 'thinking and tool input are never shown');
	assert.equal(toChatMessage(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'big output' }] } })), null, 'tool results are not chat');
	assert.equal(toChatMessage(JSON.stringify({ type: 'system', message: { content: 'x' } })), null);
	assert.equal(toChatMessage(user('   ')), null, 'empty text');
	for (const junk of ['', '{', 'null', '[]', '{"type":"user"}', '{"type":"assistant","message":{"content":"str"}}']) assert.equal(toChatMessage(junk), null, `skipped: ${junk}`);
	assert.ok(defined(toChatMessage(user('x'.repeat(10000))), 'the long message').text.length < 6100, 'long text is clipped');
});

test('toChatMessage reads a user message with array content (a prompt with a pasted image) and skips the interrupt marker', () => {
	const withImage = JSON.stringify({ type: 'user', uuid: 'u5', timestamp: '2026-10-13T01:00:00Z', message: { role: 'user', content: [{ type: 'text', text: 'look at this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }] } });
	assert.deepEqual(toChatMessage(withImage), { uuid: 'u5', role: 'user', at: '2026-10-13T01:00:00Z', text: 'look at this' });
	const interrupt = JSON.stringify({ type: 'user', uuid: 'u6', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
	assert.equal(toChatMessage(interrupt), null, 'nobody typed the interrupt marker');
});

test('readTranscriptFrom reads only new complete lines and holds a partial last line back', () => {
	const file = path.join(dir, 'a.jsonl');
	const third = user('three', 'u3');
	writeFileSync(file, `${user('one', 'u1')}\n${assistant([{ type: 'text', text: 'two' }], 'a1')}\n${third.slice(0, 25)}`);
	const first = readTranscriptFrom(file, 0);
	assert.deepEqual(first.messages.map((m) => m.text), ['one', 'two']);
	assert.equal(readTranscriptFrom(file, first.nextOffset).messages.length, 0, 'the half-written line waits');
	appendFileSync(file, `${third.slice(25)}\n`);
	const second = readTranscriptFrom(file, first.nextOffset);
	assert.deepEqual(second.messages.map((m) => m.text), ['three']);
	writeFileSync(file, `${user('fresh', 'u9')}\n`);
	assert.deepEqual(readTranscriptFrom(file, second.nextOffset).messages.map((m) => m.text), ['fresh'], 'a file that shrank is read from the start');
	assert.deepEqual(readTranscriptFrom(path.join(dir, 'missing.jsonl'), 0), { messages: [], nextOffset: 0 });
});

test('promptArrival: text typed but not submitted never reaches the transcript, so only a user line after the offset counts', () => {
	const file = path.join(dir, 'c.jsonl');
	writeFileSync(file, `${user('Dashboard: pick up [nudge:aaaaaa]')}\n`);
	const offset = transcriptSize(file);
	assert.equal(promptArrival(file, '[nudge:aaaaaa]', offset) === 'submitted', false, 'an older prompt with the same text does not count');
	appendFileSync(file, `${assistant([{ type: 'text', text: 'I will look at [nudge:bbbbbb]' }])}\n`);
	assert.equal(promptArrival(file, '[nudge:bbbbbb]', offset) === 'submitted', false, 'an assistant line is not a submitted prompt');
	appendFileSync(file, `${JSON.stringify({ type: 'user', uuid: 'u-sum', isCompactSummary: true, message: { role: 'user', content: 'Summary: the user sent [nudge:bbbbbb]' } })}\n`);
	assert.equal(promptArrival(file, '[nudge:bbbbbb]', offset), null, 'nor is the summary of a compaction that quotes one');
	appendFileSync(file, `${user('Dashboard: pick up [nudge:bbbbbb]', 'u2')}\n`);
	assert.equal(promptArrival(file, '[nudge:bbbbbb]', offset) === 'submitted', true);
});

test('readTranscriptRecordsTail refuses a symlinked transcript and reads a large one from its tail without the cut first line', () => {
	const real = path.join(dir, 'records-real.jsonl');
	writeFileSync(real, `${user('hello')}\n`);
	const link = path.join(dir, 'records-link.jsonl');
	symlinkSync(real, link);
	const refused = readTranscriptRecordsTail(link);
	assert.deepEqual([refused.lines, refused.cut, refused.refused], [[], false, 'a symlink']);

	const big = path.join(dir, 'records-big.jsonl');
	const filler = `${user('x'.repeat(5000))}\n`;
	writeFileSync(big, `FIRST-LINE\n${filler.repeat(Math.ceil((MAX_READ_BYTES + 100) / filler.length))}${user('last', 'u-last')}\n`);
	const tail = readTranscriptRecordsTail(big);
	assert.equal(tail.cut, true);
	assert.ok(tail.lines.every((line) => line.startsWith('{')), 'the partial first line of the tail is dropped');
	assert.equal(JSON.parse(tail.lines.at(-1) ?? '').uuid, 'u-last');
	assert.deepEqual(readTranscriptRecordsTail(real).lines, [user('hello')]);
	assert.deepEqual(readTranscriptRecordsTail(path.join(dir, 'nope.jsonl')), { lines: [], cut: false, refused: '' });
});

test('readTranscriptAppended reads only what was appended, leaves a partial line for the next read, and refuses a symlink or a folder', () => {
	const file = path.join(dir, 'appended.jsonl');
	writeFileSync(file, 'one\ntwo\npart');
	const first = readTranscriptAppended(file, 0);
	assert.deepEqual([first.lines, first.nextOffset, first.cut], [['one', 'two'], 8, false]);
	appendFileSync(file, 'ial\nthree\n');
	const second = readTranscriptAppended(file, first.nextOffset);
	assert.deepEqual([second.lines, second.nextOffset], [['partial', 'three'], 8 + 'partial\nthree\n'.length]);
	assert.deepEqual(readTranscriptAppended(file, second.nextOffset).lines, [], 'nothing new');
	assert.equal(readTranscriptAppended(file, 0).ino, second.ino, 'the inode is reported');
	assert.equal(readTranscriptAppended(file, 10_000).lines.length, 4, 'an offset past the end restarts from 0');

	const link = path.join(dir, 'appended-link.jsonl');
	symlinkSync(file, link);
	assert.notEqual(readTranscriptAppended(link, 0).refused, '');
	assert.equal(readTranscriptAppended(dir, 0).refused, 'not a regular file');
	assert.equal(readTranscriptAppended(path.join(dir, 'nope.jsonl'), 0).missing, true);

	const big = path.join(dir, 'appended-big.jsonl');
	const filler = `${user('x'.repeat(5000))}\n`;
	writeFileSync(big, `FIRST-LINE\n${filler.repeat(Math.ceil((MAX_READ_BYTES + 100) / filler.length))}${user('last', 'u-last')}\n`);
	const tail = readTranscriptAppended(big, 0);
	assert.equal(tail.cut, true);
	assert.ok(tail.lines.every((line) => line.startsWith('{')), 'the partial first line is dropped');
	appendFileSync(big, `${user('newer', 'u-newer')}\n`);
	const more = readTranscriptAppended(big, tail.nextOffset);
	assert.deepEqual([more.lines.length, more.cut], [1, false]);
});

// A prompt typed while the session is busy: Claude Code writes it at once as a queue entry, and later, when it reaches the turn, as a
// queued_command attachment; neither is a user line, so a check that only reads user lines never sees it (Send to agent now waited 12 s).
const enqueue = (content: string) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-01T04:28:22Z', sessionId: 's', content });
const queuedCommand = (prompt: string) => JSON.stringify({ type: 'attachment', uuid: 'q1', timestamp: '2026-12-01T04:28:27Z', attachment: { type: 'queued_command', prompt } });

test('promptArrival: a local command is submitted by its system command record, with no user line', () => {
	const file = path.join(dir, 'local-command.jsonl');
	writeFileSync(file, '');
	const offset = transcriptSize(file);
	assert.equal(promptArrival(file, '/context', offset), null);
	const content = '<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>';
	appendFileSync(file, `${JSON.stringify({ type: 'system', subtype: 'local_command', content, uuid: 'c1', timestamp: '2026-12-01T08:02:30Z' })}\n`);
	assert.equal(promptArrival(file, '/context', offset), 'submitted');
	assert.equal(promptArrival(file, '/compact', offset), null);
});

test('promptArrival: a busy session\'s queue entry is queued, its queued_command or a user line is submitted, older lines and other text are not', () => {
	const file = path.join(dir, 'busy.jsonl');
	writeFileSync(file, `${enqueue('Direct note [direct:aaaaaa]')}\n`);
	const offset = transcriptSize(file);
	assert.equal(promptArrival(file, '[direct:aaaaaa]', offset), null, 'an older queue entry with the same text does not count');
	appendFileSync(file, `${enqueue('Direct note from the user ... [direct:bbbbbb]')}\n`);
	assert.equal(promptArrival(file, '[direct:bbbbbb]', offset), 'queued');
	assert.equal(promptArrival(file, '[direct:bbbbbb]', offset) === 'submitted', false, 'queued is not yet submitted');
	appendFileSync(file, `${queuedCommand('Direct note from the user ... [direct:bbbbbb]')}\n`);
	assert.equal(promptArrival(file, '[direct:bbbbbb]', offset), 'submitted');
	assert.equal(promptArrival(file, '[direct:bbbbbb]', offset) === 'submitted', true);
	appendFileSync(file, `${user('Dashboard: pick up [nudge:cccccc]', 'u3')}\n`);
	assert.equal(promptArrival(file, '[nudge:cccccc]', offset), 'submitted');
	appendFileSync(file, `${JSON.stringify({ type: 'queue-operation', operation: 'remove', content: 'x [direct:dddddd]' })}\n`);
	assert.equal(promptArrival(file, '[direct:dddddd]', offset), null, 'only an enqueue says the session took it');
});
