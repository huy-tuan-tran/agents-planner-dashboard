// The library routes' checks (apps/server/src/addons/library/routes.ts): the URL the page may link (http(s) only), the query and filters a
// search request may carry, and the mark on text read from a web page. The routes themselves, read-only against a real index and
// embedder, are in e2e/library/server.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { LibrarySearchResult } from '@agent-planner/core/integrations/library-search-run.ts';
import type { LibraryItem } from '@agent-planner/core/storage/library.ts';
import { QUERY_MAX_CHARS, TAG_MAX_CHARS, entryOf, linkableUrl, searchHitOf, searchRequestOf } from '../../src/addons/library/routes.ts';

const request = (query: string) => searchRequestOf(new URL(`http://127.0.0.1/api/library/search${query}`));

test('an item URL is sent only when it is http(s)', () => {
	assert.equal(linkableUrl('https://example.com/a'), 'https://example.com/a');
	assert.equal(linkableUrl('http://example.com'), 'http://example.com/');
	for (const url of ['', 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://example.com', 'example.com']) assert.equal(linkableUrl(url), '', url);
});

test('a search needs a query and takes a known kind and a short tag', () => {
	assert.deepEqual(request('?q=%20retry%20jobs%20'), { query: 'retry jobs' });
	assert.deepEqual(request('?q=retry&kind=link&tag=ops'), { query: 'retry', kind: 'link', tag: 'ops' });
	assert.deepEqual(request('?q=retry&kind=&tag='), { query: 'retry' });
	assert.equal(request(''), 'q is required');
	assert.equal(request('?q=%20%20'), 'q is required');
	assert.equal(request(`?q=${'a'.repeat(QUERY_MAX_CHARS + 1)}`), `q is longer than ${QUERY_MAX_CHARS} characters`);
	assert.equal(request('?q=retry&kind=script'), 'kind is one of note, link, doc');
	assert.equal(request(`?q=retry&tag=${'t'.repeat(TAG_MAX_CHARS + 1)}`), `tag is longer than ${TAG_MAX_CHARS} characters`);
});

test('an item or a search hit whose text was read from a web page says so; any other source does not', () => {
	const item = (source: string): LibraryItem => ({ id: '20261119-queue-guide', kind: 'link', title: 'Queue guide', summary: 'S', tags: [], url: 'javascript:alert(1)', plans: [], source, sourceHash: '', related: [], supersededBy: '', supersededAt: '', created: '2026-11-19T00:00:00.000Z', edited: '', session: '', trace: '', body: 'B' });
	assert.deepEqual([entryOf(item('web'), 'ready').fromWeb, entryOf(item('fetch'), 'pending').fromWeb, entryOf(item('doc:alpha:design'), 'ready').fromWeb, entryOf(item(''), 'ready').fromWeb], [true, false, false, false]);
	const result = (source: string): LibrarySearchResult => ({ rank: 1, item: '20261119-queue-guide', chunk: '20261119-queue-guide:00000000', ord: 0, score: 0.03, kind: 'link', source, title: 'Queue guide', summary: 'S', tags: [], url: 'javascript:alert(1)', plans: [], related: [], edited: '2026-11-19T00:00:00.000Z', supersededBy: '', supersededAt: '', headingPath: '', context: 'C', text: 'T' });
	const hit = searchHitOf(result('web'));
	assert.deepEqual([hit.fromWeb, hit.url], [true, '']);
	assert.equal(searchHitOf(result('')).fromWeb, false);
});
