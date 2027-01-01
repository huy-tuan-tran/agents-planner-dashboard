// A prompt typed while the session is busy: Claude Code writes a queue-operation enqueue at once and later a queued_command attachment.
// The chat shows the first as a queued row and replaces it with the real row when the second comes (apps/server/src/chat-rows.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { ChatRowLog } from '../../src/chat-rows.ts';
import type { ChatTextRow } from '../../src/types.ts';

const enqueue = (content: string, timestamp = '2026-12-01T04:28:22.000Z') => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp, sessionId: 's', content });
const taken = (prompt: string, uuid = 'att-1') => JSON.stringify({ type: 'attachment', uuid, timestamp: '2026-12-01T04:28:27.000Z', attachment: { type: 'queued_command', prompt } });
const userRows = (log: ChatRowLog) => log.rows().filter((row): row is ChatTextRow => row.kind === 'text' && row.role === 'user');

test('a prompt queued while the session is busy shows as a queued user row', () => {
	const log = new ChatRowLog();
	log.ingestLine(enqueue('check the build'));
	const rows = userRows(log);
	assert.equal(rows.length, 1);
	assert.equal(rows[0]?.text, 'check the build');
	assert.equal(rows[0]?.queued, true);
});

test('the queued row becomes the real row when the session takes the prompt: one row, the draft marked replaced', () => {
	const log = new ChatRowLog();
	log.ingestLine(enqueue('check the build'));
	const queuedId = userRows(log)[0]?.id;
	const seen = log.rev;
	log.ingestLine(taken('check the build'));
	const rows = userRows(log);
	assert.equal(rows.length, 1, 'no duplicate');
	assert.equal(rows[0]?.queued, undefined);
	assert.equal(rows[0]?.id, 'att-1');
	assert.equal(rows[0]?.replaces, queuedId, 'a page that saw the queued row drops it');
	assert.ok(log.since(seen).some((row) => row.id === 'att-1'));
});

test('a prompt taken that was never seen queued still shows', () => {
	const log = new ChatRowLog();
	log.ingestLine(taken('only taken'));
	assert.equal(userRows(log)[0]?.text, 'only taken');
});

test('queued machine notices (a task notification) are not the user\'s message and stay out of the chat', () => {
	const log = new ChatRowLog();
	log.ingestLine(enqueue('<task-notification><task-id>b1</task-id></task-notification>'));
	log.ingestLine(taken('<task-notification><task-id>b1</task-id></task-notification>', 'att-2'));
	log.ingestLine(enqueue('Another Claude session sent a message:\n<agent-message from="p">hi</agent-message>'));
	assert.deepEqual(userRows(log), []);
});

test('two queued prompts with the same text are taken one by one', () => {
	const log = new ChatRowLog();
	log.ingestLine(enqueue('again', '2026-12-01T04:28:22.000Z'));
	log.ingestLine(enqueue('again', '2026-12-01T04:28:23.000Z'));
	log.ingestLine(taken('again', 'att-a'));
	assert.deepEqual(userRows(log).map((row) => [row.id, row.queued === true]).sort(), [['att-a', false], ['queued:2026-12-01T04:28:23.000Z', true]].sort());
});
