// The chat engine's rows (apps/server/src/addons/chat-engine/chat-host/rows.ts): stream deltas make coalesced draft rows, the transcript's final rows replace
// them (whichever source comes first), a draft the turn ended without closes as an "interrupted" status row, and a blank draft is never
// shown and closes as nothing.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { TEXT_CAP } from '../../src/chat-rows.ts';
import { ChatEngineRows, draftId } from '../../src/addons/chat-engine/chat-host/rows.ts';
import type { ChatRow } from '../../src/types.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const AT = '2026-11-19T10:00:00.000Z';
const start = (id: string) => ({ type: 'message_start', message: { id } });
const block = (index: number, type: 'text' | 'thinking' | 'tool_use') => ({ type: 'content_block_start', index, content_block: { type } });
const textDelta = (index: number, text: string) => ({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
const thinkingDelta = (index: number, thinking: string) => ({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking } });
const assistantLine = (uuid: string, messageId: string, content: unknown[]) => JSON.stringify({ type: 'assistant', uuid, timestamp: AT, message: { id: messageId, role: 'assistant', content } });
const textOf = (row: ChatRow | undefined) => (row && 'text' in row ? row.text : undefined);

function streamed(rows: ChatEngineRows, events: unknown[]): ChatRow[] {
	return events.flatMap((event) => rows.streamEvent(event, AT));
}

describe('drafts', () => {
	test('a draft is stamped once it grew by 32 characters and by an eighth, not on every delta', () => {
		const rows = new ChatEngineRows();
		streamed(rows, [start('m1'), block(0, 'text')]);
		assert.deepEqual(streamed(rows, [textDelta(0, 'a'.repeat(31))]), [], 'below 32 characters nothing is stamped');
		const first = streamed(rows, [textDelta(0, 'a')]);
		assert.equal(first.length, 1);
		assert.equal(first[0]?.id, draftId('m1', 0));
		assert.equal(first[0]?.kind, 'text');
		assert.equal(textOf(first[0])?.length, 32);
		let stamps = 1;
		for (let at = 0; at < 2000; at += 1) stamps += streamed(rows, [textDelta(0, 'b')]).length;
		assert.ok(stamps < 40, `2000 one-character deltas stamped ${stamps} times`);
		assert.ok(stamps > 10);
	});

	test('thinking makes a thinking draft; tool_use blocks and unknown deltas make none', () => {
		const rows = new ChatEngineRows();
		const changed = streamed(rows, [start('m2'), block(0, 'thinking'), thinkingDelta(0, 'x'.repeat(40)), block(1, 'tool_use'), { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"c'.repeat(20) } }]);
		assert.deepEqual(changed.map((row) => [row.kind, row.id]), [['thinking', draftId('m2', 0)]]);
	});

	test('a draft longer than the text cap is clipped and marked', () => {
		const rows = new ChatEngineRows();
		const changed = streamed(rows, [start('m3'), block(0, 'text'), textDelta(0, 'z'.repeat(TEXT_CAP + 50))]);
		const draft = defined(changed[0], 'the draft');
		assert.equal(textOf(draft)?.length, TEXT_CAP);
		assert.equal('clipped' in draft && draft.clipped, true);
	});
});

describe('finals replace drafts', () => {
	test('the transcript record replaces its draft: the final row carries `replaces` and the draft leaves the log', () => {
		const rows = new ChatEngineRows();
		streamed(rows, [start('m4'), block(0, 'text'), textDelta(0, 'hello world, this reply is long enough to show')]);
		const changed = rows.transcriptLine(assistantLine('u-final', 'm4', [{ type: 'text', text: 'hello world, this reply is long enough to show' }]));
		const final = defined(changed.find((row) => row.id === 'u-final'), 'the final row');
		assert.equal(final.replaces, draftId('m4', 0));
		assert.deepEqual(rows.log.rows().map((row) => row.id), ['u-final']);
		assert.deepEqual(streamed(rows, [textDelta(0, ' and a late delta that must not bring the draft back')]), []);
	});

	test('a final read before its stream settles the draft first: it never shows', () => {
		const rows = new ChatEngineRows();
		rows.transcriptLine(assistantLine('u-early', 'm5', [{ type: 'text', text: 'early' }]));
		const changed = streamed(rows, [start('m5'), block(0, 'text'), textDelta(0, 'e'.repeat(64))]);
		assert.ok(changed.every((row) => !row.id.startsWith('draft:')), 'no draft row is stamped');
		assert.deepEqual(rows.log.rows().map((row) => row.id), ['u-early']);
	});

	test('drafts pair with finals by kind and in order within one message', () => {
		const rows = new ChatEngineRows();
		streamed(rows, [start('m6'), block(0, 'thinking'), thinkingDelta(0, 't'.repeat(40)), block(1, 'text'), textDelta(1, 'a'.repeat(40)), block(2, 'text'), textDelta(2, 'b'.repeat(40))]);
		rows.transcriptLine(assistantLine('u-think', 'm6', [{ type: 'thinking', thinking: 'thought' }]));
		rows.transcriptLine(assistantLine('u-a', 'm6', [{ type: 'text', text: 'first' }]));
		rows.transcriptLine(assistantLine('u-b', 'm6', [{ type: 'text', text: 'second' }]));
		const byId = new Map(rows.log.rows().map((row) => [row.id, row]));
		assert.equal(byId.get('u-think')?.replaces, draftId('m6', 0));
		assert.equal(byId.get('u-a')?.replaces, draftId('m6', 1));
		assert.equal(byId.get('u-b')?.replaces, draftId('m6', 2));
		assert.deepEqual([...byId.keys()], ['u-think', 'u-a', 'u-b']);
	});

	test('a tool call and its result come from the transcript as usual', () => {
		const rows = new ChatEngineRows();
		rows.transcriptLine(assistantLine('u-tool', 'm7', [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls' } }]));
		rows.transcriptLine(JSON.stringify({ type: 'user', uuid: 'u-result', timestamp: AT, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'a\nb' }] } }));
		const tool = defined(rows.log.rows().find((row) => row.id === 'toolu_1'), 'the tool row');
		assert.equal(tool.kind === 'tool' && tool.done && tool.output, 'a\nb');
	});
});

describe('closing drafts', () => {
	test('a draft the turn ended without becomes an interrupted status row with the text that streamed; a final arriving later still replaces it', () => {
		const rows = new ChatEngineRows();
		streamed(rows, [start('m8'), block(0, 'text'), textDelta(0, 'cut short in the middle of a sentence because')]);
		const closed = rows.closeDrafts();
		assert.deepEqual(closed.map((row) => [row.id, row.kind, row.kind === 'status' ? row.status : null, textOf(row)]), [[draftId('m8', 0), 'status', 'interrupted', 'cut short in the middle of a sentence because']]);
		assert.deepEqual(rows.closeDrafts(), [], 'closing twice changes nothing');
		assert.deepEqual(streamed(rows, [textDelta(0, 'more text that arrives after the close')]), []);
		rows.transcriptLine(assistantLine('u-aborted', 'm8', [{ type: 'text', text: 'cut short in the middle' }]));
		assert.deepEqual(rows.log.rows().map((row) => row.id), ['u-aborted']);
	});

	test('a short draft that was never stamped still closes with its text', () => {
		const rows = new ChatEngineRows();
		streamed(rows, [start('m9'), block(0, 'text'), textDelta(0, 'tiny')]);
		assert.deepEqual(rows.closeDrafts().map((row) => textOf(row)), ['tiny']);
	});

	test('a blank draft (an empty thinking block, whitespace-only text) is never shown and closes as nothing', () => {
		const rows = new ChatEngineRows();
		const changed = streamed(rows, [start('m10'), block(0, 'thinking'), block(1, 'text'), textDelta(1, ' \n'.repeat(40))]);
		assert.deepEqual(changed, [], 'not even past the stamping step');
		assert.deepEqual(rows.closeDrafts(), []);
		assert.deepEqual(rows.log.rows(), []);
	});

	test('a blank block that stopped leaves the pairing in order: the next final replaces the next real draft', () => {
		const rows = new ChatEngineRows();
		const stop = (index: number) => ({ type: 'content_block_stop', index });
		streamed(rows, [start('m11'), block(0, 'thinking'), stop(0), block(1, 'thinking'), thinkingDelta(1, 'the real thinking, long enough to be stamped'), stop(1), block(2, 'text'), textDelta(2, '  '), stop(2), block(3, 'text'), textDelta(3, 'the answer')]);
		const thinking = rows.transcriptLine(assistantLine('u-think', 'm11', [{ type: 'thinking', thinking: 'the real thinking, long enough to be stamped' }]));
		assert.equal(defined(thinking.find((row) => row.id === 'u-think'), 'the thinking final').replaces, draftId('m11', 1));
		const answer = rows.transcriptLine(assistantLine('u-answer', 'm11', [{ type: 'text', text: 'the answer' }]));
		assert.equal(defined(answer.find((row) => row.id === 'u-answer'), 'the text final').replaces, draftId('m11', 3));
		assert.deepEqual(rows.closeDrafts(), [], 'no draft is left to close');
		assert.deepEqual(rows.log.rows().map((row) => row.id), ['u-think', 'u-answer']);
	});
});

describe('subagents', () => {
	test('an Agent result keeps its subagent id on the row through the chat engine path', () => {
		const rows = new ChatEngineRows();
		rows.transcriptLine(assistantLine('u-call', 'm12', [{ type: 'tool_use', id: 'toolu-agent', name: 'Agent', input: { description: 'look around' } }]));
		const changed = rows.transcriptLine(JSON.stringify({ type: 'user', uuid: 'u-result', timestamp: AT, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu-agent', content: 'done' }] }, toolUseResult: { agentId: 'a0123456789abcdef' } }));
		const row = defined(changed.find((changedRow) => changedRow.id === 'toolu-agent'), 'the Agent row');
		assert.equal(row.kind === 'tool' && row.agentId, 'a0123456789abcdef');
	});
});
