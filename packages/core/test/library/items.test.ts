// The library's files (packages/core/src/storage/library.ts): item front matter, history, archive, the contexts file and feedback.jsonl.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import {
	appendFeedback,
	archiveLibraryItem,
	buildLibraryItem,
	contextKey,
	defaultContext,
	itemVersion,
	itemVersionsOf,
	libraryPaths,
	listItemFiles,
	makeLibraryItemId,
	parseLibraryItem,
	readContexts,
	readFeedback,
	readLibraryItem,
	restoreLibraryItem,
	updateLibraryItem,
	writeContexts,
	writeNewLibraryItem,
} from '@agent-planner/core/storage/library.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-items-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
const freshPaths = () => libraryPaths(path.join(scratch, `data-${(folders += 1)}`));

describe('item files', () => {
	test('every front matter field round trips, lists are cleaned, and a missing summary still has its line', () => {
		const text = buildLibraryItem({
			id: '20261119-retry-policy',
			kind: 'link',
			title: '  Retry\npolicy: why ',
			summary: 'Why we retry: twice.',
			tags: ['infra', 'infra', ' net ', 'bad,tag'],
			url: 'https://example.com/a',
			plans: ['c-library'],
			source: 'doc:c-library:notes',
			sourceHash: 'abc',
			related: ['20261118-other'],
			supersededBy: '20261120-new',
			supersededAt: '2026-11-20T00:00:00Z',
			created: '2026-11-19T00:00:00Z',
			edited: '2026-11-19T01:00:00Z',
			session: 's-1',
			trace: 'tr_abcdefgh12',
			body: '\n# Body\n\ntext\n',
		});
		const item = defined(parseLibraryItem('20261119-retry-policy', text), 'the parsed item');
		assert.deepEqual(item, {
			id: '20261119-retry-policy',
			kind: 'link',
			title: 'Retry policy: why',
			summary: 'Why we retry: twice.',
			tags: ['infra', 'net'],
			url: 'https://example.com/a',
			plans: ['c-library'],
			source: 'doc:c-library:notes',
			sourceHash: 'abc',
			related: ['20261118-other'],
			supersededBy: '20261120-new',
			supersededAt: '2026-11-20T00:00:00Z',
			created: '2026-11-19T00:00:00Z',
			edited: '2026-11-19T01:00:00Z',
			session: 's-1',
			trace: 'tr_abcdefgh12',
			body: '# Body\n\ntext',
		});
		assert.match(buildLibraryItem({ id: 'abc', kind: 'note', title: 't', body: 'b' }), /\nsummary: \n/);
	});

	test('bad ids, kinds, titles and bodies are refused, and a file that is not an item parses to null', () => {
		assert.throws(() => buildLibraryItem({ id: '../x', kind: 'note', title: 't', body: 'b' }), /bad item id/);
		assert.throws(() => buildLibraryItem({ id: 'abc', kind: 'note', title: 'x'.repeat(201), body: 'b' }), /200 characters/);
		assert.throws(() => buildLibraryItem({ id: 'abc', kind: 'note', title: 't', body: 'x'.repeat(512 * 1024 + 1) }), /512 KB/);
		assert.throws(() => buildLibraryItem({ id: 'abc', kind: 'note', title: ' ', body: 'b' }), /title/);
		assert.throws(() => buildLibraryItem({ id: 'abc', kind: 'note', title: 't', body: ' ' }), /empty/);
		assert.equal(parseLibraryItem('abc', '# no front matter'), null);
		assert.equal(parseLibraryItem('abc', '---\nkind: poem\ntitle: t\n---\nb'), null);
		assert.equal(parseLibraryItem('abc', '---\nid: other\nkind: note\ntitle: t\n---\nb'), null, 'a copied file keeps its old id');
	});

	test('ids are dated slugs that skip ones taken in items/ or archive/', () => {
		const paths = freshPaths();
		const now = new Date('2026-11-19T10:00:00Z');
		const id = makeLibraryItemId(paths, 'Retry policy!', now);
		assert.equal(id, '20261119-retry-policy');
		writeNewLibraryItem(paths, { id, kind: 'note', title: 'Retry policy', body: 'b' });
		assert.equal(makeLibraryItemId(paths, 'Retry policy', now), '20261119-retry-policy-2');
		archiveLibraryItem(paths, id);
		assert.equal(makeLibraryItemId(paths, 'Retry policy', now), '20261119-retry-policy-2');
	});

	test('a new item never replaces one, an edit keeps the old version, archive and restore move contexts and history along', () => {
		const paths = freshPaths();
		const id = 'item-one';
		writeNewLibraryItem(paths, { id, kind: 'note', title: 'One', body: 'first' });
		assert.throws(() => writeNewLibraryItem(paths, { id, kind: 'note', title: 'One', body: 'again' }));
		updateLibraryItem(paths, { id, kind: 'note', title: 'One', body: 'second' });
		assert.equal(readLibraryItem(paths, id)?.body, 'second');
		const versions = itemVersionsOf(paths, id);
		assert.equal(versions.length, 1);
		assert.match(readFileSync(path.join(paths.items, `${id}.history`, defined(versions[0], 'the version')), 'utf8'), /first/);
		writeContexts(paths, id, { [contextKey({ title: 'One', summary: '', headingPath: '', text: 'second' })]: 'ctx' });

		archiveLibraryItem(paths, id);
		assert.equal(readLibraryItem(paths, id), null);
		assert.equal(readLibraryItem(paths, id, { archived: true })?.body, 'second');
		assert.ok(existsSync(path.join(paths.archive, `${id}.contexts.json`)) && existsSync(path.join(paths.archive, `${id}.history`)));
		assert.throws(() => writeNewLibraryItem(paths, { id, kind: 'note', title: 'One', body: 'x' }), /archived/);
		assert.deepEqual(listItemFiles(paths), []);

		restoreLibraryItem(paths, id);
		assert.equal(Object.keys(readContexts(paths, id)).length, 1);
		assert.equal(itemVersionsOf(paths, id).length, 1);
		assert.deepEqual(listItemFiles(paths).map((entry) => entry.id), [id]);
	});

	test('a file signature changes with the item and with its contexts file', () => {
		const paths = freshPaths();
		writeNewLibraryItem(paths, { id: 'sig-item', kind: 'note', title: 'S', body: 'b' });
		writeFileSync(path.join(paths.items, 'stray.txt'), 'x');
		const first = defined(listItemFiles(paths)[0], 'the entry').signature;
		writeContexts(paths, 'sig-item', { [contextKey({ title: 'S', summary: '', headingPath: '', text: 'b' })]: 'ctx' });
		const second = defined(listItemFiles(paths)[0], 'the entry').signature;
		assert.notEqual(first, second);
		writeFileSync(path.join(paths.items, 'sig-item.md'), buildLibraryItem({ id: 'sig-item', kind: 'note', title: 'S', body: 'b, edited by hand' }));
		assert.notEqual(defined(listItemFiles(paths)[0], 'the entry').signature, second);
	});

	test('item version follows the title and body only', () => {
		const base = { title: 'T', body: 'B' };
		assert.equal(itemVersion(base), itemVersion({ ...base }));
		assert.notEqual(itemVersion(base), itemVersion({ ...base, body: 'C' }));
		assert.notEqual(itemVersion(base), itemVersion({ ...base, title: 'U' }));
	});
});

describe('the contexts file', () => {
	test('the key covers title, summary, heading path and text', () => {
		const parts = { title: 'T', summary: 'S', headingPath: 'A › B', text: 'x' };
		const key = contextKey(parts);
		for (const change of [{ title: 'T2' }, { summary: 'S2' }, { headingPath: 'A' }, { text: 'y' }]) assert.notEqual(contextKey({ ...parts, ...change }), key);
	});

	test('contexts merge, are capped at 600 characters, and keys no longer live are dropped', () => {
		const paths = freshPaths();
		writeNewLibraryItem(paths, { id: 'ctx-item', kind: 'doc', title: 'C', body: 'b' });
		const [a, b] = ['a', 'b'].map((text) => contextKey({ title: 'C', summary: '', headingPath: '', text }));
		const [keyA, keyB] = [defined(a, 'key a'), defined(b, 'key b')];
		writeContexts(paths, 'ctx-item', { [keyA]: 'x'.repeat(700) });
		writeContexts(paths, 'ctx-item', { [keyB]: 'second\nline' });
		const both = readContexts(paths, 'ctx-item');
		assert.equal(both[keyA]?.context.length, 600);
		assert.equal(both[keyB]?.context, 'second line');
		writeContexts(paths, 'ctx-item', {}, { liveKeys: new Set([keyB]) });
		assert.deepEqual(Object.keys(readContexts(paths, 'ctx-item')), [keyB]);
		writeFileSync(path.join(paths.items, 'ctx-item.contexts.json'), 'not json');
		assert.deepEqual(readContexts(paths, 'ctx-item'), {});
		assert.throws(() => writeContexts(paths, 'no-such-item', { [keyA]: 'x' }), /no item/);
	});

	test('the default context is the title, the heading path and the summary', () => {
		assert.equal(defaultContext({ title: 'Guide', summary: 'How to x.' }, 'Setup › Mac'), 'Guide › Setup › Mac. How to x.');
		assert.equal(defaultContext({ title: 'Guide', summary: '' }, ''), 'Guide');
	});
});

describe('feedback.jsonl', () => {
	test('rows append and read back, torn or foreign lines are skipped', () => {
		const paths = freshPaths();
		const row = { at: '2026-11-19T00:00:00Z', search: 's1', query: 'q', item: 'i1', itemVersion: 'v', model: 'fake:m:q4', verdict: 'relevant', by: 'verifier', session: 's' } as const;
		appendFeedback(paths, row);
		appendFeedback(paths, { ...row, verdict: 'not-useful', by: 'agent', trace: 'tr_abcdefgh12' });
		writeFileSync(paths.feedback, `${readFileSync(paths.feedback, 'utf8')}{"torn": \n{"verdict":"maybe","item":"i","search":"s","by":"agent"}\n`);
		assert.deepEqual(readFeedback(paths), [row, { ...row, verdict: 'not-useful', by: 'agent', trace: 'tr_abcdefgh12' }]);
		assert.deepEqual(readFeedback(freshPaths()), []);
	});
});
