// What a transcript says about a session that looks idle but has not finished (specs/core/terminal-and-chat.md, "Handoff").
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { unfinished } from '../../src/handoff/unfinished.ts';

const NEEDLE = 'Hand this session over';
const asked = { type: 'user', message: { role: 'user', content: NEEDLE } };
const says = (text: string) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const look = (...records: object[]) => unfinished(records.map((record) => JSON.stringify(record)), NEEDLE)?.doubt ?? null;

test('a question is seen with a full-width mark, above its options, and without a mark when it asks to be told which', () => {
	for (const reply of [
		'ブランチは残しますか？次に進みます',
		'Which one should stay?\n\nA. the old table\n\nB. the new one\n\nC. both\n\nI recommend B.',
		'Which one should stay?\n\n- the old table\n\n- the new one\n\n- both',
		'**Which one?**\n\n1) keep\n\n2) drop\n\n**3.** wait\n\nSay the number.',
		'The handoff is filed. Tell me which of A or B you want.',
		'Both work.\n\nPlease let me know whether to merge.',
	]) assert.match(look(asked, says(reply)) ?? '', /asks you something/, reply);
});

test('the closing lines of a handoff are not questions', () => {
	for (const reply of [
		'The handoff is filed on card 20261229-handoff. I am done; the swap happens once this session is idle.',
		'A handoff is under way.',
		'Filed. Let me know if you need anything else.',
		'Filed. I will let you know when the workers report, and tell me anything you want added.',
		'Filed the handoff: the open question about the table is on it.\n\n- branch `a`\n- branch `b`',
		'Why was it slow? A missing index.\n\nAdded it.\n\nTests pass.\n\nDone.',
	]) assert.equal(look(asked, says(reply)), null, reply);
});

test('a question stays when a later turn answered a Stop hook or a report, and a new ask puts it behind', () => {
	const question = says('Should I push?');
	const hook = { type: 'user', isMeta: true, message: { role: 'user', content: 'Stop hook feedback:\n[dashboard] leftovers' } };
	const report = { type: 'attachment', attachment: { type: 'queued_command', prompt: '<task-notification><task-id>a1</task-id></task-notification>' } };
	for (const boundary of [hook, report]) assert.match(look(asked, question, boundary, says('A handoff is under way.')) ?? '', /asks you something/);
	const skill = { type: 'user', isMeta: true, message: { role: 'user', content: 'Base directory for this skill' } };
	assert.equal(look(asked, says('Why this order? The text first.'), skill, says('Filed.')), null, 'a skill loaded mid-turn ends no turn');
	assert.equal(look(asked, question, { type: 'user', message: { role: 'user', content: 'no' } }, asked, says('Filed.')), null);
});

test('an agent stopped with TaskStop is not waited for', () => {
	const launched = { type: 'user', toolUseResult: { status: 'async_launched', agentId: 'a1' }, message: { role: 'user', content: [] } };
	const stopped = { type: 'user', toolUseResult: { task_id: 'a1', message: 'Successfully stopped task: a1 (worker)' }, message: { role: 'user', content: [] } };
	assert.match(look(asked, launched, says('Filed.')) ?? '', /background agent/);
	assert.equal(look(asked, launched, stopped, says('Filed.')), null);
});

test('a question mark in a code block or inline code asks nothing, and a fence left open hides no question', () => {
	for (const reply of [
		'The fix:\n\n```ts\nconst a = b ? c : d;\n```\n\nFiled.',
		'~~~\nwhy ?\n~~~',
		'It now uses `a ?? b` and `x ? y : z` there. Filed.',
		'The URL is ``/api?x=1 `` now.',
	]) assert.equal(look(asked, says(reply)), null, reply);
	for (const reply of ['```ts\nconst a = 1;\n\nShould I push?', 'Set `a`.\n\n```\ncode\n```\n\nShould I push `main`?', 'A stray ``` here.\n\nShould I push?']) {
		assert.match(look(asked, says(reply)) ?? '', /asks you something/, reply);
	}
});

test('an agent report that reaches the session after its text was filed is newer than the text, also one queued before', () => {
	const at = (second: number) => `2026-12-29T10:00:${String(second).padStart(2, '0')}.000Z`;
	const launch = { type: 'user', toolUseResult: { status: 'async_launched', agentId: 'a1' }, message: { role: 'user', content: [] } };
	const report = (id: string, second: number) => ({ type: 'attachment', timestamp: at(second), attachment: { type: 'queued_command', prompt: `<task-notification><task-id>${id}</task-id></task-notification>` } });
	const written = { type: 'user', timestamp: at(30), message: { role: 'user', content: [{ type: 'tool_result', content: 'filed' }] } };
	const filedLook = (...records: object[]) => unfinished(records.map((record) => JSON.stringify(record)), NEEDLE, at(20))?.doubt ?? null;
	assert.match(filedLook(asked, launch, report('a1', 25)) ?? '', /reported after it filed/);
	assert.match(filedLook(asked, launch, written, report('a1', 10)) ?? '', /reported after it filed/, 'queued early, delivered after the write');
	assert.equal(filedLook(asked, launch, report('a1', 10), written), null, 'delivered before the write');
	assert.equal(filedLook(asked, launch, report('a1', 10), written, report('b7', 40)), null, 'a background command is no agent');
});

test('a transcript with nothing to read is a doubt', () => {
	assert.match(look() ?? '', /cannot be read/);
});
