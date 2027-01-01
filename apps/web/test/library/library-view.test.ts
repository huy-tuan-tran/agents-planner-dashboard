// The library page's decisions (apps/web/ui/addons/library/library-view.ts): the one link an item may have (http(s) only, checked when drawn),
// the list's filters and tags, the newest items for the plans page, what the address asks for, the search request, and the lines that
// say how a search ran, an item's status and whether its text came from the web. The routes behind them are covered in e2e/library/server.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { LibraryListEntry } from '../../ui/addons/library/library-types.ts';
import { allTags, dayOf, filterEntries, itemHref, latestEntries, linkHref, pageRequest, searchPath, semanticLine, sourceLabel, statusLabel } from '../../ui/addons/library/library-view.ts';

const entry = (id: string, fields: Partial<LibraryListEntry> = {}): LibraryListEntry => ({ id, kind: 'note', fromWeb: false, title: id, summary: '', tags: [], url: '', created: '2026-11-19T00:00:00.000Z', edited: '2026-11-19T00:00:00.000Z', status: 'ready', supersededBy: '', related: [], ...fields });

test('only an http(s) URL becomes a link; anything else stays text', () => {
	assert.equal(linkHref('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
	assert.equal(linkHref('http://example.com'), 'http://example.com/');
	for (const url of ['', 'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://example.com', '//example.com', 'not a url', 'mailto:a@example.com']) assert.equal(linkHref(url), null, url);
});

test('the list filters by kind and tag, lists every tag once, and the plans page shows the newest that are not superseded', () => {
	const items = [entry('a', { kind: 'link', tags: ['ops', 'queue'] }), entry('b', { tags: ['ops'] }), entry('c', { kind: 'doc', supersededBy: 'b' }), entry('d'), entry('e'), entry('f'), entry('g')];
	assert.deepEqual(filterEntries(items, { kind: 'link', tag: '' }).map((item) => item.id), ['a']);
	assert.deepEqual(filterEntries(items, { kind: '', tag: 'ops' }).map((item) => item.id), ['a', 'b']);
	assert.deepEqual(filterEntries(items, { kind: 'note', tag: 'ops' }).map((item) => item.id), ['b']);
	assert.equal(filterEntries(items, { kind: '', tag: '' }).length, items.length);
	assert.deepEqual(allTags(items), ['ops', 'queue']);
	assert.deepEqual(latestEntries(items).map((item) => item.id), ['a', 'b', 'd', 'e', 'f']);
	assert.deepEqual(latestEntries(items, 2).map((item) => item.id), ['a', 'b']);
});

test('the address names an item by a valid id, or a search with its filters; unknown kinds and bad ids are dropped', () => {
	assert.deepEqual(pageRequest('?item=20261119-retry-policy'), { item: '20261119-retry-policy', query: '', filter: { kind: '', tag: '' } });
	assert.deepEqual(pageRequest('?item=../etc&q=%20retry%20jobs%20&kind=doc&tag=ops'), { item: null, query: 'retry jobs', filter: { kind: 'doc', tag: 'ops' } });
	assert.deepEqual(pageRequest('?kind=script'), { item: null, query: '', filter: { kind: '', tag: '' } });
	assert.deepEqual(pageRequest(''), { item: null, query: '', filter: { kind: '', tag: '' } });
	assert.equal(itemHref('20261119-retry-policy'), '/library?item=20261119-retry-policy');
});

test('the search request carries the trimmed query and only the filters set', () => {
	assert.equal(searchPath(' retry & jobs ', { kind: '', tag: '' }), '/api/library/search?q=retry+%26+jobs');
	assert.equal(searchPath('retry', { kind: 'link', tag: 'a b' }), '/api/library/search?q=retry&kind=link&tag=a+b');
});

test('the lines that say how a search ran, an item status and a date', () => {
	assert.equal(semanticLine({ on: true, model: 'fake:hashed-words:f32' }), 'Hybrid search (keywords and meaning, fake:hashed-words:f32)');
	assert.equal(semanticLine({ on: false, reason: 'no embedder is running (an agent search starts one)' }), 'Keyword search only: no embedder is running (an agent search starts one)');
	assert.deepEqual([statusLabel('ready'), statusLabel('pending'), statusLabel('failed')], ['', 'Pending', 'Failed']);
	assert.deepEqual([sourceLabel(true), sourceLabel(false)], ['From the web', ''], 'text read from a web page is marked as such');
	assert.equal(dayOf('2026-11-19T08:00:00.000Z'), '2026-11-19');
	assert.equal(dayOf(''), '');
});
