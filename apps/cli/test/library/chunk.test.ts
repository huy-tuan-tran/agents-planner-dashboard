// Chunking a library item (apps/cli/src/addons/library/library-chunk.ts): sizes, headings, code fences, tables, notes with no headings, the overlap
// between paragraphs, the summary chunk, and links as one chunk.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { LibraryItem } from '@agent-planner/core/storage/library.ts';
import { CHUNK_MAX_TOKENS, chunkItem, estimateTokens, summaryChunkText } from '../../src/addons/library/library-chunk.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const item = (body: string, extra: Partial<LibraryItem> = {}): LibraryItem => ({
	id: 'test-item',
	kind: 'doc',
	title: 'Guide',
	summary: 'A guide.',
	tags: [],
	url: '',
	plans: [],
	source: '',
	sourceHash: '',
	related: [],
	supersededBy: '',
	supersededAt: '',
	created: '',
	edited: '',
	session: '',
	trace: '',
	body,
	...extra,
});

// A paragraph of about `tokens` tokens, made of numbered sentences so pieces can be told apart.
function paragraph(label: string, tokens: number): string {
	const sentences: string[] = [];
	while (estimateTokens(sentences.join(' ')) < tokens) sentences.push(`${label} sentence ${String(sentences.length).padStart(3, '0')}.`);
	return sentences.join(' ');
}
const bodyChunks = (body: string, extra: Partial<LibraryItem> = {}) => chunkItem(item(body, extra)).slice(1);

describe('chunking', () => {
	test('chunk 0 is the summary chunk: title and summary, or the start of the body', () => {
		const [first] = chunkItem(item('Body text.'));
		assert.deepEqual(first, { headingPath: '', text: 'Guide\n\nA guide.', tokens: estimateTokens('Guide\n\nA guide.') });
		assert.equal(summaryChunkText(item(`${'x'.repeat(600)}`, { summary: '' })), `Guide\n\n${'x'.repeat(500)}`);
	});

	test('a short note with no headings is one body chunk; a long one splits by paragraph, every chunk within 500 tokens', () => {
		assert.equal(bodyChunks('One short note.', { kind: 'note' }).length, 1);
		const long = [paragraph('a', 300), paragraph('b', 300), paragraph('c', 300)].join('\n\n');
		const chunks = bodyChunks(long, { kind: 'note' });
		assert.equal(chunks.length, 3);
		for (const chunk of chunks) assert.ok(chunk.tokens <= CHUNK_MAX_TOKENS, `${chunk.tokens} tokens`);
		assert.ok(chunks.every((chunk) => chunk.headingPath === ''));
	});

	test('a split between paragraphs carries the end of the previous one into the next chunk', () => {
		const chunks = bodyChunks([paragraph('a', 300), paragraph('b', 300)].join('\n\n'));
		const second = defined(chunks[1], 'the second chunk').text;
		assert.match(second, /^a sentence .*\n\nb sentence 000\./s, 'the overlap comes first');
		assert.ok(second.indexOf('\n\nb sentence') < 0.15 * CHUNK_MAX_TOKENS * 3.5 + 10);
	});

	test('sections split on headings carry their heading path; small sections merge into the next', () => {
		const body = ['# Setup', paragraph('s', 250), '## Mac', paragraph('m', 250), '## Linux', 'tiny', '# Use', paragraph('u', 250)].join('\n\n');
		const chunks = bodyChunks(body);
		assert.deepEqual(chunks.map((chunk) => chunk.headingPath), ['Setup', 'Setup › Mac', 'Setup › Linux'], 'the tiny Linux section merged into Use, keeping its own path');
		assert.match(defined(chunks[2], 'the merged chunk').text, /^## Linux\n\ntiny\n\n# Use\n\nu sentence/);
		const merged = bodyChunks(['# A', 'small a', '## B', 'small b', '# C', paragraph('c', 300)].join('\n\n'));
		assert.deepEqual(merged.map((chunk) => chunk.headingPath), ['A']);
		assert.match(defined(merged[0], 'the chunk').text, /^# A\n\nsmall a\n\n## B\n\nsmall b\n\n# C/);
	});

	test('a code block is never split inside, and a code block too big is split by lines, each part fenced', () => {
		const code = ['```ts', ...Array.from({ length: 30 }, (_, n) => `const value${n} = ${n};`), '```'].join('\n');
		const body = [paragraph('p', 400), code].join('\n\n');
		const chunks = bodyChunks(body);
		assert.ok(chunks.some((chunk) => chunk.text === code), 'the fence stays whole in its own chunk');
		const huge = ['```ts', ...Array.from({ length: 400 }, (_, n) => `const value${n} = ${n};`), '```'].join('\n');
		const parts = bodyChunks(huge);
		assert.ok(parts.length > 1);
		for (const part of parts) {
			assert.match(part.text, /^```ts\n[\s\S]*\n```$/);
			assert.ok(part.tokens <= CHUNK_MAX_TOKENS);
		}
		assert.equal(parts.map((part) => part.text.split('\n').slice(1, -1).join('\n')).join('\n'), huge.split('\n').slice(1, -1).join('\n'), 'no line lost or repeated');
	});

	test('a table is kept whole, or split by rows with its header repeated', () => {
		const table = (rows: number) => ['| key | value |', '| --- | --- |', ...Array.from({ length: rows }, (_, n) => `| row${n} | ${'v'.repeat(30)} |`)].join('\n');
		assert.ok(bodyChunks(table(10)).some((chunk) => chunk.text === table(10)));
		const parts = bodyChunks(table(200));
		assert.ok(parts.length > 1);
		for (const part of parts) {
			assert.match(part.text, /^\| key \| value \|\n\| --- \| --- \|\n\| row/);
			assert.ok(part.tokens <= CHUNK_MAX_TOKENS);
		}
	});

	test('a link is exactly one chunk: title, URL and description', () => {
		assert.deepEqual(chunkItem(item('What it is.', { kind: 'link', title: 'Docs', url: 'https://x.dev' })).map((chunk) => chunk.text), ['Docs\nhttps://x.dev\n\nWhat it is.']);
	});
});
