// The context size read from a transcript for GET /api/handoff: the newest reply of the main conversation, the limit from the last automatic
// compaction or the model's window, and null whenever neither is reliable.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { CONTEXT_CHUNK_BYTES, LEARNED_SIZES_FILE, contextSize, type ContextSizeEntry } from '../../src/context-size.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-context-size-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const line = (entry: object) => `${JSON.stringify(entry)}\n`;
const reply = (tokens: number, { model = 'claude-opus-5-5', sidechain = false } = {}) => line({ type: 'assistant', isSidechain: sidechain, message: { model, usage: { input_tokens: 2, cache_read_input_tokens: tokens - 12, cache_creation_input_tokens: 10, output_tokens: 999 } } });
const compacted = (preTokens: number, trigger = 'auto', timestamp = '2026-12-28T00:00:00Z') => line({ type: 'system', timestamp, subtype: 'compact_boundary', compactMetadata: { trigger, preTokens } });
const cleared = line({ type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>\n<command-message>clear</command-message>' } });
const filler = line({ type: 'user', message: { role: 'user', content: 'x'.repeat(10_000) } });

let files = 0;
function transcript(...lines: string[]) {
	const id = (files += 1);
	const file = path.join(tmp, `${id}.jsonl`);
	writeFileSync(file, lines.join(''));
	const cache = new Map<string, ContextSizeEntry>();
	return { file, read: (stateDir = path.join(tmp, `state-${id}`)) => contextSize(cache, stateDir, file), add: (...more: string[]) => appendFileSync(file, more.join('')) };
}

describe('contextSize', () => {
	test('a session that never compacted is measured against its model window, an unknown model against nothing', () => {
		assert.deepEqual(transcript(reply(100_000), reply(170_000)).read(), { tokens: 170_000, limit: 1_000_000, percent: 17, basis: 'standard' });
		assert.equal(transcript(reply(170_000, { model: 'claude-haiku-4-5-20251001' })).read()?.percent, 85);
		assert.equal(transcript(reply(170_000, { model: 'fake-sonnet' })).read(), null);
		assert.equal(transcript(filler).read(), null);
		assert.equal(contextSize(new Map(), tmp, path.join(tmp, 'absent.jsonl')), null);
	});

	test('the limit is the size at the last automatic compaction, never a manual one, and a subagent is not the conversation', () => {
		const t = transcript(reply(400_000), compacted(369_000), reply(90_000), compacted(100_000, 'manual'), reply(295_200), reply(5_000, { sidechain: true }));
		assert.deepEqual(t.read(), { tokens: 295_200, limit: 369_000, percent: 80, basis: 'last-compaction' });
		assert.equal(transcript(compacted(100_000), reply(150_000)).read()?.percent, 100);
	});

	test('after a compaction or a /clear the old size is gone until the new conversation answers', () => {
		const t = transcript(reply(300_000));
		assert.equal(t.read()?.tokens, 300_000);
		t.add(compacted(300_000));
		assert.equal(t.read(), null);
		t.add(reply(40_000));
		assert.deepEqual(t.read(), { tokens: 40_000, limit: 300_000, percent: 13, basis: 'last-compaction' });
		t.add(cleared);
		assert.equal(t.read(), null);
		// A message that only quotes the command is not the command.
		const quoted = transcript(reply(50_000), line({ type: 'user', message: { role: 'user', content: 'I typed <command-name>/clear</command-name>' } }));
		assert.equal(quoted.read()?.tokens, 50_000);
	});

	test('a line still being written is read once it is complete', () => {
		const t = transcript(reply(10_000));
		const next = reply(20_000);
		t.add(next.slice(0, 30));
		assert.equal(t.read()?.tokens, 10_000);
		t.add(next.slice(30));
		assert.equal(t.read()?.tokens, 20_000);
	});

	test('a compaction far behind the end is found, across chunk edges', () => {
		const padding = filler.repeat(Math.ceil((CONTEXT_CHUNK_BYTES * 2.5) / filler.length));
		const t = transcript(compacted(369_000), padding, reply(184_500), padding);
		assert.deepEqual(t.read(), { tokens: 184_500, limit: 369_000, percent: 50, basis: 'last-compaction' });
	});

	test('a session that has not compacted is measured against the size learned for its model, which a restart keeps', () => {
		const state = path.join(tmp, 'learned');
		transcript(reply(360_000), compacted(369_000), reply(30_000)).read(state);
		const fresh = transcript(reply(295_200));
		// A new cache is what a restarted server has.
		assert.deepEqual(fresh.read(state), { tokens: 295_200, limit: 369_000, percent: 80, basis: 'learned' });
		assert.equal(transcript(reply(100_000, { model: 'claude-sonnet-5-6' })).read(state)?.basis, 'standard');
		assert.equal(transcript(compacted(500_000), reply(100_000)).read(state)?.basis, 'last-compaction');

		// Found behind a chunk of other lines, and on an appended read; the newest compaction wins, whatever order they are read in.
		const later = transcript(reply(250_000), compacted(258_000, 'auto', '2026-12-28T02:00:00Z'), filler.repeat(Math.ceil(CONTEXT_CHUNK_BYTES / filler.length) + 1), reply(20_000));
		later.read(state);
		transcript(reply(360_000), compacted(361_000, 'auto', '2026-12-28T01:00:00Z'), reply(1_000)).read(state);
		assert.equal(fresh.read(state)?.limit, 258_000);
		const appended = transcript(reply(300_000));
		appended.read(state);
		appended.add(compacted(362_000, 'auto', '2026-12-28T03:00:00Z'));
		appended.read(state);
		assert.equal(fresh.read(state)?.limit, 362_000);
	});

	test('a manual compaction teaches nothing, and a broken file is nothing learned', () => {
		const state = path.join(tmp, 'broken');
		transcript(reply(100_000), compacted(100_000, 'manual'), reply(1_000)).read(state);
		assert.equal(transcript(reply(170_000)).read(state)?.basis, 'standard');
		mkdirSync(state, { recursive: true });
		writeFileSync(path.join(state, LEARNED_SIZES_FILE), '{not json');
		assert.equal(transcript(reply(170_000)).read(state)?.basis, 'standard');
	});
});
