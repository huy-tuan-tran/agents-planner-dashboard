// apps/server/src/chat-rows.ts: transcript records -> chat rows (text, thinking, tool, status), with the per-source `rev` counter, the caps,
// tool call/result pairing and the status rows Step 0a recorded. The fixture is real records with every text, path and id replaced.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { ChatRowLog, IMAGE_DATA_CHARS_PER_REPLY, IMAGE_DATA_MAX_BYTES, IMAGE_DATA_PER_REPLY, TEXT_CAP, TOOL_INPUT_CAP, TOOL_OUTPUT_CAP, TOOL_OUTPUT_LINES, questionsOfInput, recordChanges, summarizeToolInput, withImageDataCap } from '../../src/chat-rows.ts';
import type { ChatRow, ChatStatusRow, ChatToolRow } from '../../src/types.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

type RecordFields = Record<string, unknown> & { fixture: string };
const fixtureFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'transcript-records.jsonl');
const FIXTURE = readFileSync(fixtureFile, 'utf8')
	.split('\n')
	.filter(Boolean)
	.map((line) => parseJson<RecordFields>(line));
const record = (label: string): RecordFields => structuredClone(defined(FIXTURE.find((entry) => entry.fixture === label), `fixture ${label}`));
const uuidOf = (label: string) => String(record(label).uuid);

function messageBlocks(entry: RecordFields): Record<string, unknown>[] {
	const content = (entry.message as { content: unknown }).content;
	assert.ok(Array.isArray(content), `${entry.fixture} has block content`);
	return content as Record<string, unknown>[];
}
const firstBlock = (entry: RecordFields) => defined(messageBlocks(entry)[0], `${entry.fixture} first block`);
const toolUseId = (label: string) => String(firstBlock(record(label)).id);

function rowOf(log: ChatRowLog, id: string): ChatRow {
	return defined(log.rows().find((row) => row.id === id), `row ${id}`);
}
function toolRow(log: ChatRowLog, id: string): ChatToolRow {
	const row = rowOf(log, id);
	assert.equal(row.kind, 'tool');
	return row as ChatToolRow;
}
function statusRow(log: ChatRowLog, id: string): ChatStatusRow {
	const row = rowOf(log, id);
	assert.equal(row.kind, 'status');
	return row as ChatStatusRow;
}
function logOf(...entries: RecordFields[]): ChatRowLog {
	const log = new ChatRowLog();
	for (const entry of entries) log.ingestLine(JSON.stringify(entry));
	return log;
}

test('a real transcript decodes into text, thinking, tool and status rows, skipping what the chat does not show', () => {
	const log = logOf(...FIXTURE);
	const shape = log.rows().map((row) => (row.kind === 'text' ? `text:${row.role}` : row.kind === 'status' ? `status:${row.status}` : row.kind === 'tool' ? `tool:${row.name || 'orphan'}` : row.kind));
	assert.deepEqual(shape, [
		'text:user',
		'text:user',
		'thinking',
		'text:assistant',
		'tool:Bash',
		'tool:Edit',
		'tool:Agent',
		'tool:orphan',
		'tool:orphan',
		'status:interrupted',
		'status:interrupted',
		'status:compacted',
		'status:usage-limit',
		'status:api-error',
		'status:api-error',
		'status:dashboard-check',
		'status:dashboard-check',
		'status:peer-message',
		'status:command',
		'status:command',
	]);
	const ids = log.rows().map((row) => row.id);
	for (const skipped of ['redacted-thinking', 'compact-summary', 'turn-duration', 'meta-message', 'sidechain']) {
		const uuid = record(skipped).uuid;
		if (typeof uuid === 'string') assert.ok(!ids.includes(uuid), `${skipped} adds no row`);
	}
	assert.equal(new Set(ids).size, ids.length, 'every row id is unique');
});

test('text and thinking rows use the record uuid; tool rows use tool_use_id', () => {
	const log = logOf(record('prompt'), record('thinking'), record('text'), record('bash-call'));
	assert.deepEqual(
		log.rows().map((row) => row.id),
		[uuidOf('prompt'), uuidOf('thinking'), uuidOf('text'), toolUseId('bash-call')],
	);
	const reply = rowOf(log, uuidOf('text'));
	assert.equal(reply.kind === 'text' && reply.role, 'assistant');
	// A record with more than one text block: the first keeps the uuid, the next get uuid:<n>.
	const twoBlocks = record('text');
	messageBlocks(twoBlocks).push({ type: 'text', text: 'second block' });
	assert.deepEqual(
		logOf(twoBlocks)
			.rows()
			.map((row) => row.id),
		[uuidOf('text'), `${uuidOf('text')}:1`],
	);
});

test('a tool result updates its call row in place; a result with no call stays visible as an orphan', () => {
	const log = logOf(record('prompt'), record('bash-call'));
	const callId = toolUseId('bash-call');
	const call = toolRow(log, callId);
	assert.deepEqual([call.name, call.done, call.output, call.orphan], ['Bash', false, '', false]);
	assert.equal(call.input, 'bash-call text', 'the input summary is the command');
	const callRev = call.rev;
	log.ingestLine(JSON.stringify(record('bash-result')));
	const done = toolRow(log, callId);
	assert.equal(done.done, true);
	assert.ok(done.output.startsWith('bash-result line 1'));
	assert.ok(done.rev > callRev, 'the update takes the next rev');
	assert.deepEqual(
		log.since(callRev).map((row) => row.id),
		[callId],
		'only the updated row is new since the call',
	);
	assert.equal(log.rows().at(-1)?.id, callId, 'the row keeps its place');

	const orphanLog = logOf(record('error-result'));
	const orphanId = String(firstBlock(record('error-result')).tool_use_id);
	const orphan = toolRow(orphanLog, orphanId);
	assert.deepEqual([orphan.orphan, orphan.done, orphan.isError, orphan.name], [true, true, true, '']);

	// The call arriving after its result fills the name and input and keeps the result.
	const late = record('bash-call');
	firstBlock(late).id = orphanId;
	orphanLog.ingestLine(JSON.stringify(late));
	const joined = toolRow(orphanLog, orphanId);
	assert.deepEqual([joined.orphan, joined.done, joined.isError, joined.name], [false, true, true, 'Bash']);
});

test('tool results: array content, image blocks with their bytes, and an Agent call shown only as its call and result', () => {
	const agent = toolRow(logOf(record('agent-call'), record('agent-result')), toolUseId('agent-call'));
	assert.equal(agent.name, 'Agent');
	assert.equal(agent.input, 'agent-call text', 'an Agent call shows its description, not its prompt');
	assert.ok(agent.output.startsWith('agent-result line 1'), 'text blocks of an array result are the output');
	const imageResult = record('image-result');
	const imageRow = toolRow(logOf(imageResult), String(firstBlock(imageResult).tool_use_id));
	assert.deepEqual(imageRow.images, [{ mediaType: 'image/png', bytes: 9, data: 'iVBORw0KGgo=' }]);
});

test('an image keeps its bytes only as base64 of a png, jpeg, webp or gif of at most 5 MB; any other keeps only its type and size', () => {
	const imagesOf = (source: Record<string, unknown>) => {
		const change = recordChanges({ type: 'user', uuid: 'u-img', timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', source }] } })[0];
		assert.equal(change?.type, 'row');
		const row = change?.type === 'row' ? change.row : null;
		return row?.kind === 'text' ? row.images : [];
	};
	assert.deepEqual(imagesOf({ type: 'base64', media_type: 'image/gif', data: 'R0lGODlh' }), [{ mediaType: 'image/gif', bytes: 6, data: 'R0lGODlh' }]);
	assert.deepEqual(imagesOf({ type: 'base64', media_type: 'image/svg+xml', data: 'PHN2Zz4=' }), [{ mediaType: 'image/svg+xml', bytes: 6 }], 'an SVG is markup: never a data: URL');
	assert.deepEqual(imagesOf({ type: 'base64', media_type: 'image/png', data: 'not base64!' }), [{ mediaType: 'image/png', bytes: 8 }]);
	assert.deepEqual(imagesOf({ type: 'url', media_type: 'image/png', data: 'iVBORw0KGgo=' }), [{ mediaType: 'image/png', bytes: 9 }]);
	const tooBig = 'A'.repeat(Math.ceil((IMAGE_DATA_MAX_BYTES * 4) / 3) + 4);
	assert.equal(imagesOf({ type: 'base64', media_type: 'image/jpeg', data: tooBig })[0]?.data, undefined, 'over 5 MB: no bytes');
});

test('one reply or push carries the bytes of only the newest images; older ones keep their type and size, and the log keeps every byte', () => {
	const log = new ChatRowLog();
	const image = (n: number) => ({ mediaType: 'image/png', bytes: 3, data: `QUJD${'A'.repeat(n)}` });
	for (let n = 0; n < IMAGE_DATA_PER_REPLY; n += 1) log.put({ kind: 'text', id: `u${n}`, at: '', role: 'user', text: `shot ${n}`, clipped: false, images: [image(n)] });
	log.put({ kind: 'tool', id: 'tool-1', at: '', name: 'Read', input: 'two.png', output: '', isError: false, done: true, orphan: false, clipped: false, editPatch: null, images: [image(90), image(91)] });
	log.put({ kind: 'thinking', id: 'think', at: '', text: 'no images here', clipped: false });
	const sent = withImageDataCap(log.rows());
	const withBytes = sent.flatMap((row) => (row.kind === 'text' || row.kind === 'tool' ? row.images.filter((one) => one.data !== undefined) : []));
	assert.equal(withBytes.length, IMAGE_DATA_PER_REPLY);
	assert.deepEqual(sent.map((row) => row.id), log.rows().map((row) => row.id), 'the order stays');
	const oldest = defined(sent.find((row) => row.id === 'u0'), 'the oldest row');
	const second = defined(sent.find((row) => row.id === 'u1'), 'the second row');
	assert.deepEqual(oldest.kind === 'text' ? oldest.images : null, [{ mediaType: 'image/png', bytes: 3 }], 'the oldest image is only named');
	assert.deepEqual(second.kind === 'text' ? second.images : null, [{ mediaType: 'image/png', bytes: 3 }]);
	assert.equal(sent.find((row) => row.id === 'think'), log.rows().find((row) => row.id === 'think'), 'a row without images is passed as it is');
	assert.equal(sent.find((row) => row.id === 'u5'), log.rows().find((row) => row.id === 'u5'), 'a row that keeps its bytes is not copied');
	const kept = defined(log.rows().find((row) => row.id === 'u0'), 'the logged oldest row');
	assert.ok(kept.kind === 'text' && kept.images[0]?.data !== undefined, 'the log itself keeps the bytes');
	assert.equal(withImageDataCap(log.rows(), 0).flatMap((row) => (row.kind === 'text' || row.kind === 'tool' ? row.images : [])).filter((one) => one.data).length, 0);
});

test('the bytes of one reply stay within a total, far under the host socket\'s line cap, however large its newest images are', () => {
	assert.ok(IMAGE_DATA_CHARS_PER_REPLY < 64 * 1024 * 1024 / 2, 'well under MAX_EVENT_LINE');
	const big = { mediaType: 'image/png', bytes: IMAGE_DATA_MAX_BYTES, data: 'A'.repeat(Math.floor((IMAGE_DATA_MAX_BYTES * 4) / 3)) };
	const small = { mediaType: 'image/png', bytes: 3, data: 'QUJD' };
	const rows: ChatRow[] = [{ kind: 'text', id: 'old-small', rev: 1, at: '', role: 'user', text: '', clipped: false, images: [small] }, ...Array.from({ length: 6 }, (_, n): ChatRow => ({ kind: 'text', id: `big${n}`, rev: n + 2, at: '', role: 'user', text: '', clipped: false, images: [big] }))];
	const sent = withImageDataCap(rows).flatMap((row) => (row.kind === 'text' ? row.images.filter((one) => one.data !== undefined).map(() => row.id) : []));
	assert.deepEqual(sent, ['old-small', 'big4', 'big5'], 'two 5 MB images fill the budget; an older small one still fits');
});

test('an Edit result carries its structuredPatch as editPatch', () => {
	const edit = toolRow(logOf(record('edit-call'), record('edit-result')), toolUseId('edit-call'));
	assert.equal(edit.input, '/work/project/file.txt');
	const hunk = defined(edit.editPatch?.[0], 'the first hunk');
	assert.deepEqual([hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines], [8, 7, 8, 8]);
	assert.deepEqual(
		hunk.lines.map((line) => line.charAt(0)),
		[' ', ' ', ' ', '-', '+', '+', ' ', ' ', ' '],
	);
	assert.equal(toolRow(logOf(record('bash-call'), record('bash-result')), toolUseId('bash-call')).editPatch, null, 'no patch, no editPatch');
});

test('a user message with array content is a text row of its text blocks, with its images listed', () => {
	const prompt = rowOf(logOf(record('prompt-with-image')), uuidOf('prompt-with-image'));
	assert.equal(prompt.kind, 'text');
	if (prompt.kind !== 'text') return;
	assert.equal(prompt.role, 'user');
	assert.ok(prompt.text.startsWith('prompt-with-image line 1'));
	assert.deepEqual(
		prompt.images.map((image) => image.mediaType),
		['image/png'],
	);
});

test('a local command and its output are one folded row, ANSI codes stripped, in both record shapes', () => {
	const log = logOf(record('command-line'), record('command-output'));
	assert.equal(log.rows().length, 1);
	const row = statusRow(log, uuidOf('command-line'));
	assert.equal(row.status, 'command');
	assert.equal(row.command, '/context');
	assert.equal(row.text, 'Context usage\n⛀ ⛁   Model 1\nCategories\nSystem prompt: 4.1k tokens <b>(2%)</b>');
	assert.ok(!row.text.includes('\u001b'));
	assert.equal(log.since(0).length, 1);

	const older = logOf(record('command-line-old'), record('command-output-old'));
	assert.equal(older.rows().length, 1, 'the user-type records are not raw tags');
	const oldRow = statusRow(older, uuidOf('command-line-old'));
	assert.equal(oldRow.command, '/model sonnet');
	assert.equal(oldRow.text, 'Set model to sonnet');

	const alone = logOf(record('command-output-old'));
	assert.equal(statusRow(alone, uuidOf('command-output-old')).command, '', 'output with no command line seen stands alone');
	const noOutput = logOf(record('command-line'));
	assert.equal(statusRow(noOutput, uuidOf('command-line')).text, '');
});

test('status rows: interrupted, compacted and the dashboard hooks', () => {
	const log = logOf(record('interrupted'), record('interrupted-tool'), record('compact-boundary'), record('stop-hook-feedback'), record('hook-context'));
	assert.equal(statusRow(log, uuidOf('interrupted')).text, 'Request interrupted by user');
	assert.equal(statusRow(log, uuidOf('interrupted-tool')).text, 'Request interrupted by user for tool use');
	assert.equal(statusRow(log, uuidOf('compact-boundary')).text, 'Conversation compacted');
	const stop = statusRow(log, uuidOf('stop-hook-feedback'));
	assert.equal(stop.status, 'dashboard-check');
	assert.ok(stop.text.startsWith('[dashboard cleanup: plan "demo"]'), 'the Stop hook prefix is dropped');
	assert.equal(statusRow(log, uuidOf('hook-context')).status, 'dashboard-check');

	const otherHook = record('hook-context');
	(otherHook.attachment as Record<string, unknown>).content = ['some other plugin context'];
	assert.equal(logOf(otherHook).rows().length, 0, 'another hook injection is not a dashboard check');
	const otherStop = record('stop-hook-feedback');
	(otherStop.message as Record<string, unknown>).content = 'Stop hook feedback:\nsomething else';
	assert.equal(logOf(otherStop).rows().length, 0);
});

test('a message from another session is a peer-message status row of its own; every other meta record stays skipped', () => {
	const peer = statusRow(logOf(record('peer-message')), uuidOf('peer-message'));
	assert.equal(peer.status, 'peer-message');
	assert.ok(peer.text.startsWith('<agent-message from="peer-0001">'), 'the prefix line is dropped, the message is kept as text');
	assert.ok(peer.text.includes('peer-message line 2'));

	const long = record('peer-message');
	(long.message as Record<string, unknown>).content = `Another Claude session sent a message:\n${'p'.repeat(TEXT_CAP + 100)}`;
	const clipped = statusRow(logOf(long), uuidOf('peer-message'));
	assert.deepEqual([clipped.text.length, clipped.clipped], [TEXT_CAP, true], 'the text cap applies');

	assert.equal(logOf(record('meta-message')).rows().length, 0, 'another meta record (a skill body, a command caveat) adds no row');
	const notMeta = record('peer-message');
	delete notMeta.isMeta;
	assert.equal(rowOf(logOf(notMeta), uuidOf('peer-message')).kind, 'text', 'only a meta record is read as a peer message');
});

test('usage limit and API error rows are told by structure, the SDK prefixes only a fallback', () => {
	const limit = statusRow(logOf(record('usage-limit')), uuidOf('usage-limit'));
	assert.equal(limit.status, 'usage-limit');
	assert.equal(limit.limitType, 'five_hour');
	assert.equal(typeof limit.resetsAt, 'number');
	assert.ok(limit.text.startsWith("You've hit your"));

	const rateLimited = statusRow(logOf(record('api-error-429')), uuidOf('api-error-429'));
	assert.deepEqual([rateLimited.status, rateLimited.error, rateLimited.apiErrorStatus], ['api-error', 'rate_limit', 429]);
	const server = statusRow(logOf(record('api-error-server')), uuidOf('api-error-server'));
	assert.deepEqual([server.status, server.error], ['api-error', 'server_error']);
	assert.equal(server.resetsAt, undefined);

	const accepted = record('usage-limit');
	(accepted.quotaLimits as Record<string, unknown>).status = 'allowed';
	assert.equal(statusRow(logOf(accepted), uuidOf('usage-limit')).status, 'api-error', 'quotaLimits not rejected: an API error, whatever the text says');

	const noQuota = record('usage-limit');
	delete noQuota.quotaLimits;
	const byPrefix = statusRow(logOf(noQuota), uuidOf('usage-limit'));
	assert.equal(byPrefix.status, 'usage-limit', 'no quotaLimits: the text prefix decides');
	assert.equal(byPrefix.resetsAt, undefined);
});

test('caps: text and thinking 6000 characters, tool output 4000 characters and 200 lines, each with a clipped mark', () => {
	const longPrompt = record('prompt');
	(longPrompt.message as Record<string, unknown>).content = 'x'.repeat(TEXT_CAP + 50);
	const prompt = rowOf(logOf(longPrompt), uuidOf('prompt'));
	assert.ok(prompt.kind === 'text' && prompt.text.length === TEXT_CAP && prompt.clipped);

	const longThinking = record('thinking');
	firstBlock(longThinking).thinking = 'y'.repeat(TEXT_CAP + 1);
	const thinking = rowOf(logOf(longThinking), uuidOf('thinking'));
	assert.ok(thinking.kind === 'thinking' && thinking.text.length === TEXT_CAP && thinking.clipped);

	const callId = toolUseId('bash-call');
	const withOutput = (output: string) => {
		const result = record('bash-result');
		firstBlock(result).content = output;
		return toolRow(logOf(record('bash-call'), result), callId);
	};
	const manyLines = withOutput(Array.from({ length: TOOL_OUTPUT_LINES + 10 }, (_, i) => `l${i}`).join('\n'));
	assert.equal(manyLines.output.split('\n').length, TOOL_OUTPUT_LINES);
	assert.equal(manyLines.clipped, true);
	const manyChars = withOutput('z'.repeat(TOOL_OUTPUT_CAP + 1));
	assert.equal(manyChars.output.length, TOOL_OUTPUT_CAP);
	assert.equal(manyChars.clipped, true);
	assert.equal(withOutput('short').clipped, false);

	const bigEdit = record('edit-result');
	const patch = (bigEdit.toolUseResult as { structuredPatch: { lines: string[] }[] }).structuredPatch;
	defined(patch[0], 'the hunk').lines = Array.from({ length: TOOL_OUTPUT_LINES + 5 }, (_, i) => `+added ${i}`);
	const edit = toolRow(logOf(record('edit-call'), bigEdit), toolUseId('edit-call'));
	assert.equal(edit.editPatch?.[0]?.lines.length, TOOL_OUTPUT_LINES, 'a patch counts against the line cap too');
	assert.equal(edit.clipped, true);

	const minifiedEdit = record('edit-result');
	const minifiedPatch = (minifiedEdit.toolUseResult as { structuredPatch: { lines: string[] }[] }).structuredPatch;
	minifiedPatch.push({ ...defined(minifiedPatch[0], 'the hunk'), lines: [`-${'a'.repeat(TOOL_OUTPUT_CAP)}`, `+${'b'.repeat(TOOL_OUTPUT_CAP)}`] });
	const minified = toolRow(logOf(record('edit-call'), minifiedEdit), toolUseId('edit-call'));
	const shippedChars = (minified.editPatch ?? []).flatMap((hunk) => hunk.lines).reduce((sum, line) => sum + line.length, 0);
	assert.equal(shippedChars, TOOL_OUTPUT_CAP, 'a one-line minified edit is cut at the character cap, counted across hunks');
	assert.equal(minified.editPatch?.length, 2);
	assert.equal(minified.editPatch?.[1]?.lines.length, 1, 'the line past the cap is dropped');
	assert.equal(minified.clipped, true);
	assert.equal(toolRow(logOf(record('edit-call'), record('edit-result')), toolUseId('edit-call')).clipped, false, 'a small patch is not clipped');

	assert.equal(summarizeToolInput({ command: 'c'.repeat(TOOL_INPUT_CAP + 10) }).length, TOOL_INPUT_CAP);
	assert.equal(summarizeToolInput({ pageId: 1 }), '{"pageId":1}', 'no known field: the input as JSON');
});

test('rev: every insert or update takes the next rev, an unchanged record takes none, and since() returns only what is newer', () => {
	const log = new ChatRowLog();
	log.ingestLine(JSON.stringify(record('prompt')));
	log.ingestLine(JSON.stringify(record('text')));
	assert.deepEqual(
		log.rows().map((row) => row.rev),
		[1, 2],
	);
	assert.equal(log.rev, 2);
	log.ingestLine(JSON.stringify(record('prompt')));
	assert.equal(log.rev, 2, 'reading the same record again changes nothing');
	assert.deepEqual(log.since(2), []);
	assert.deepEqual(
		log.since(1).map((row) => row.id),
		[uuidOf('text')],
	);
	assert.equal(log.since(0).length, 2);
});

test('replaces: a final row takes the place of its streaming draft and names it', () => {
	const log = new ChatRowLog();
	log.put({ kind: 'text', id: 'draft-1', at: '', role: 'assistant', text: 'Hel', clipped: false, images: [] });
	const draftRev = log.rev;
	log.put({ kind: 'text', id: 'draft-1', at: '', role: 'assistant', text: 'Hello', clipped: false, images: [] });
	assert.equal(log.rev, draftRev + 1, 'a draft that grows is an update');
	const final = log.put({ kind: 'text', id: 'uuid-final', at: '', role: 'assistant', text: 'Hello there', clipped: false, images: [] }, { replaces: 'draft-1' });
	assert.equal(final.replaces, 'draft-1');
	assert.deepEqual(
		log.rows().map((row) => row.id),
		['uuid-final'],
		'the draft is gone',
	);
	assert.deepEqual(
		log.since(draftRev + 1).map((row) => row.id),
		['uuid-final'],
	);
	// The transcript later carries the same final record: no new rev, and the row still names the draft it replaced.
	log.put({ kind: 'text', id: 'uuid-final', at: '', role: 'assistant', text: 'Hello there', clipped: false, images: [] });
	assert.equal(log.rev, final.rev);
	assert.equal(rowOf(log, 'uuid-final').replaces, 'draft-1');
});

test('replaces: a final row keeps naming its draft when it changes again, so a page catching up still drops the draft', () => {
	const log = new ChatRowLog();
	const callId = toolUseId('bash-call');
	log.put({ kind: 'tool', id: 'draft-tool', at: '', name: 'Bash', input: '', output: '', isError: false, done: false, orphan: false, clipped: false, editPatch: null, images: [] });
	const call = defined(recordChanges(record('bash-call'))[0], 'the call row');
	assert.equal(call.type, 'row');
	if (call.type !== 'row') return;
	const final = log.put(call.row, { replaces: 'draft-tool' });
	log.ingestLine(JSON.stringify(record('bash-result')));
	const answered = toolRow(log, callId);
	assert.equal(answered.rev, final.rev + 1, 'the result is the next change');
	assert.equal(answered.done, true);
	assert.equal(answered.replaces, 'draft-tool');
	assert.equal(defined(log.since(final.rev - 1).find((row) => row.id === callId), 'the caught-up row').replaces, 'draft-tool');
});

test('the log keeps only its newest rows; unknown shapes and junk are skipped, never thrown', () => {
	const log = new ChatRowLog(2);
	for (const label of ['prompt', 'thinking', 'text']) log.ingestLine(JSON.stringify(record(label)));
	assert.deepEqual(
		log.rows().map((row) => row.id),
		[uuidOf('thinking'), uuidOf('text')],
	);
	for (const junk of ['', '{', 'null', '[]', '42', '{"type":"user"}', '{"type":"assistant","uuid":"u","message":{"content":"str"}}', '{"type":"user","uuid":"u","message":{"content":[{"type":"tool_result"}]}}', '{"type":"mystery","uuid":"u"}']) {
		assert.doesNotThrow(() => log.ingestLine(junk));
	}
	assert.deepEqual(recordChanges({ type: 'user', message: { content: 'no uuid' } }), [], 'a record without a uuid has no row id');
	assert.equal(log.rev, 3);
});

// --- subagents: the Agent result's agentId, and a subagent file read as sidechain records -------------------------------------

const AGENT_ID = 'a0123456789abcdef';

test('an Agent result carries the subagent id when it is a valid one; a null result, a malformed id and other tools give none', () => {
	const withId = record('agent-result');
	(withId.toolUseResult as Record<string, unknown>).agentId = AGENT_ID;
	const log = logOf(record('agent-call'), withId);
	assert.equal(toolRow(log, toolUseId('agent-call')).agentId, AGENT_ID);

	assert.equal(toolRow(logOf(record('agent-call'), record('agent-result')), toolUseId('agent-call')).agentId, undefined, 'the fixture id (id-0051) is not an agent id');
	const nullResult = record('agent-result');
	nullResult.toolUseResult = null;
	assert.equal(toolRow(logOf(record('agent-call'), nullResult), toolUseId('agent-call')).agentId, undefined);
	const bash = record('bash-result');
	bash.toolUseResult = { agentId: AGENT_ID };
	assert.equal(toolRow(logOf(record('bash-call'), bash), toolUseId('bash-call')).agentId, AGENT_ID, 'the field is read from the result, whatever the tool');
});

test('a sidechain record adds nothing by default and a row with the sidechain option, which a subagent file is read with', () => {
	const sidechain = record('sidechain');
	assert.deepEqual(recordChanges(sidechain), []);
	assert.equal(logOf(sidechain).rows().length, 0);
	const log = new ChatRowLog(undefined, { sidechain: true });
	log.ingestLine(JSON.stringify(sidechain));
	assert.deepEqual(log.rows().map((row) => row.kind), ['thinking']);
	log.ingestLine(JSON.stringify({ type: 'api-request', requestId: 'r1', body: 'x' }));
	assert.equal(log.rows().length, 1, 'a record that is no message adds nothing');
});

test('an AskUserQuestion call keeps its questions (header, options with descriptions, multiSelect) checked and capped, and its result fills the same row', () => {
	const log = new ChatRowLog();
	const input = { questions: [{ question: 'Which library?', header: 'Library', multiSelect: false, options: [{ label: 'date-fns', description: 'Small and modular' }, { label: 'dayjs', description: 'Tiny' }] }, { question: 'Which checks?', header: 'Checks', multiSelect: true, options: [{ label: 'Unit', description: '' }, { label: 'E2E', description: 'Slow' }] }] };
	log.ingestLine(JSON.stringify({ type: 'assistant', uuid: 'a-q', timestamp: '2026-12-09T10:00:00.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_q1', name: 'AskUserQuestion', input }] } }));
	const waiting = rowOf(log, 'toolu_q1') as ChatToolRow;
	assert.equal(waiting.done, false);
	assert.deepEqual(waiting.questions?.map((question) => [question.header, question.question, question.multiSelect, question.options.map((option) => option.label)]), [['Library', 'Which library?', false, ['date-fns', 'dayjs']], ['Checks', 'Which checks?', true, ['Unit', 'E2E']]]);
	assert.equal(waiting.questions?.[0]?.options[0]?.description, 'Small and modular');
	log.ingestLine(JSON.stringify({ type: 'user', uuid: 'u-q', timestamp: '2026-12-09T10:00:05.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q1', content: 'User has answered your questions: "Which library?"="dayjs", "Which checks?"="Unit, E2E".' }] } }));
	const answered = rowOf(log, 'toolu_q1') as ChatToolRow;
	assert.equal(answered.done, true);
	assert.match(answered.output, /"Which library\?"="dayjs"/);
	assert.equal(answered.questions?.length, 2, 'the result keeps the questions');
});

test('AskUserQuestion input from a transcript is untrusted: wrong types are dropped, sizes capped, and a call with no valid question stays a plain tool row', () => {
	const odd = questionsOfInput({ questions: [{ question: 42 }, { question: '  ', options: [] }, { question: 'Real', header: 7, options: [{ label: 'a', description: 9 }, { label: '' }, 'x', { label: 'b'.repeat(2000), description: 'd'.repeat(2000) }], multiSelect: 'yes' }, ...Array.from({ length: 10 }, (_, n) => ({ question: `Q${n}`, options: Array.from({ length: 20 }, (_, m) => ({ label: `o${m}` })) }))] });
	assert.equal(odd?.length, 2, 'only the first four entries are read, and the two invalid ones among them are dropped');
	assert.equal(odd?.[0]?.question, 'Real');
	assert.deepEqual([odd?.[0]?.header, odd?.[0]?.multiSelect], ['', false], 'a header of the wrong type is empty and multiSelect is true only for true');
	assert.equal(odd?.[0]?.options.length, 2, 'an option with no label or of the wrong type is dropped');
	assert.equal(odd?.[0]?.options[0]?.description, '', 'a description of the wrong type is empty');
	assert.ok((odd?.[0]?.options[1]?.label.length ?? 9999) <= 400 && (odd?.[0]?.options[1]?.description.length ?? 9999) <= 400, 'texts are cut');
	assert.deepEqual([odd?.[1]?.question, odd?.[1]?.options.length], ['Q0', 6], 'at most six options');
	assert.equal(questionsOfInput({ questions: Array.from({ length: 9 }, (_, n) => ({ question: `Q${n}` })) })?.length, 4, 'at most four questions');
	for (const bad of [null, 'text', { questions: 'x' }, { questions: [] }, { questions: [{ question: 1 }] }, {}]) assert.equal(questionsOfInput(bad), undefined, JSON.stringify(bad));
	const log = new ChatRowLog();
	log.ingestLine(JSON.stringify({ type: 'assistant', uuid: 'a-bad', timestamp: '2026-12-09T10:00:00.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bad', name: 'AskUserQuestion', input: { questions: 'nope' } }] } }));
	assert.equal((rowOf(log, 'toolu_bad') as ChatToolRow).questions, undefined);
});
