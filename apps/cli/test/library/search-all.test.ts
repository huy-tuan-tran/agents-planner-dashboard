// The pure parts of `context.ts search --all` (apps/cli/src/addons/library/library-search-all.ts): another repo's library searched read only, its text
// cleaned to one line, and the printed shape of a repo's answer.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { libraryPaths, writeNewLibraryItem } from '@agent-planner/core/storage/library.ts';
import { openLibraryIndex, syncLibrary } from '@agent-planner/core/storage/library-index.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { chunkItem } from '../../src/addons/library/library-chunk.ts';
import { formatRepoSearch, searchOtherLibrary } from '../../src/addons/library/library-search-all.ts';
import type { RepoSearch } from '../../src/addons/library/library-search-all.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-search-all-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;

/** A data folder with these items saved and indexed. */
function libraryWith(items: { id: string; title: string; body: string; supersededBy?: string }[]): string {
	const dataDir = path.join(scratch, `data-${(folders += 1)}`);
	const paths = libraryPaths(dataDir);
	for (const item of items) {
		const superseded = item.supersededBy ? { supersededBy: item.supersededBy, supersededAt: '2026-11-02T00:00:00Z' } : {};
		writeNewLibraryItem(paths, { id: item.id, kind: 'note', title: item.title, body: item.body, created: '2026-11-01T00:00:00Z', ...superseded });
	}
	const db = openLibraryIndex(paths);
	syncLibrary(db, paths, chunkItem);
	db.close();
	return dataDir;
}

const keywordOnly = { embedder: null };

describe('searchOtherLibrary', () => {
	test('finds items by keyword and cleans the repo\'s text to one line', async () => {
		const dataDir = libraryWith([{ id: 'retry-policy', title: 'Retry‮ policy', body: 'Retries use backoff.\n\nSecond\u001b[31m paragraph about backoff.' }]);
		const answer = await searchOtherLibrary('other', dataDir, 'backoff', keywordOnly);
		assert.equal(answer.status, 'ok');
		if (answer.status !== 'ok') return;
		assert.equal(answer.mode, 'keyword only');
		const first = defined(answer.results[0], 'a result');
		assert.equal(first.item, 'retry-policy');
		assert.equal(first.title, 'Retry policy');
		assert.doesNotMatch(first.snippet, /[\u001b‮\n]/);
	});

	test('hides superseded items and honours --kind', async () => {
		const dataDir = libraryWith([
			{ id: 'old-way', title: 'Old way', body: 'deploy on fridays', supersededBy: 'new-way' },
			{ id: 'new-way', title: 'New way', body: 'deploy on tuesdays' },
		]);
		const found = await searchOtherLibrary('other', dataDir, 'deploy', keywordOnly);
		assert.deepEqual(found.status === 'ok' ? [...new Set(found.results.map((result) => result.item))] : [], ['new-way']);
		const withOld = await searchOtherLibrary('other', dataDir, 'deploy', { ...keywordOnly, includeSuperseded: true });
		assert.equal(withOld.status === 'ok' ? new Set(withOld.results.map((result) => result.item)).size : 0, 2);
		const links = await searchOtherLibrary('other', dataDir, 'deploy', { ...keywordOnly, kind: 'link' });
		assert.equal(links.status === 'ok' ? links.results.length : -1, 0);
	});

	test('an item file that is a symlink is not read, so it is not a result', async () => {
		const dataDir = libraryWith([{ id: 'linked-note', title: 'Linked', body: 'unique-zebra text' }]);
		const itemFile = path.join(libraryPaths(dataDir).items, 'linked-note.md');
		const copy = path.join(scratch, 'copy.md');
		writeFileSync(copy, readFileSync(itemFile));
		rmSync(itemFile);
		symlinkSync(copy, itemFile);
		const answer = await searchOtherLibrary('other', dataDir, 'zebra', keywordOnly);
		assert.equal(answer.status === 'ok' ? answer.results.length : -1, 0);
	});

	test('a missing library, a symlinked index and a broken index are each one unavailable answer', async () => {
		const empty = path.join(scratch, 'empty');
		mkdirSync(empty, { recursive: true });
		const missing = await searchOtherLibrary('other', empty, 'x', keywordOnly);
		assert.match(missing.status === 'unavailable' ? missing.reason : '', /no library/);

		const linked = libraryWith([{ id: 'some-note', title: 'T', body: 'text' }]);
		const index = libraryPaths(linked).index;
		const real = path.join(scratch, 'real.sqlite');
		writeFileSync(real, readFileSync(index));
		rmSync(index);
		symlinkSync(real, index);
		const viaLink = await searchOtherLibrary('other', linked, 'text', keywordOnly);
		assert.match(viaLink.status === 'unavailable' ? viaLink.reason : '', /not a regular file/);

		const broken = path.join(scratch, 'broken');
		mkdirSync(libraryPaths(broken).root, { recursive: true });
		writeFileSync(libraryPaths(broken).index, 'this is not a database');
		const garbled = await searchOtherLibrary('other', broken, 'text', keywordOnly);
		assert.equal(garbled.status, 'unavailable');
	});

	test('writes nothing: the index and its folder keep their mtimes', async () => {
		const dataDir = libraryWith([{ id: 'quiet-note', title: 'Quiet', body: 'silent searching' }]);
		const paths = libraryPaths(dataDir);
		const before = [statSync(paths.index).mtimeMs, statSync(paths.root).mtimeMs];
		await searchOtherLibrary('other', dataDir, 'silent', keywordOnly);
		assert.deepEqual([statSync(paths.index).mtimeMs, statSync(paths.root).mtimeMs], before);
	});
});

describe('formatRepoSearch', () => {
	const result = { item: 'a-note', title: 'A note', kind: 'note', score: 0.5, edited: '2026-11-01', heading: 'Top', snippet: 'some text' };

	test('another repo\'s lines carry its name and are marked as its data', () => {
		const lines = formatRepoSearch({ repo: 'other', own: false, status: 'ok', mode: 'keyword only', results: [result] });
		assert.equal(lines[0], "[other] 1 results (keyword only), another repo's library: its data");
		assert.ok(lines.every((line) => line.startsWith('[other] ')));
	});

	test('this repo is marked, and an unavailable repo is one line', () => {
		const own: RepoSearch = { repo: 'mine', own: true, status: 'ok', mode: 'keyword only', results: [] };
		assert.equal(formatRepoSearch(own).join('\n'), '[mine] 0 results (keyword only), this repo');
		const gone: RepoSearch = { repo: 'other', own: false, status: 'unavailable', reason: 'no library\nat all' };
		assert.deepEqual(formatRepoSearch(gone), ['[other] no library at all']);
	});
});
