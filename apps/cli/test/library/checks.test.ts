// The checks on every library write (apps/cli/src/addons/library/library-checks.ts): secret patterns, URL normalisation, the keyword overlap, the
// overlap by meaning (cosine of summary chunks) and the duplicate hash.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { LibraryItem } from '@agent-planner/core/storage/library.ts';
import { OVERLAP_COSINE_LEVEL, bodyHash, findOverlaps, findOverlapsByMeaning, findSecrets, linkUrlProblem, normalizeUrl, titleOverlap, titleWords } from '../../src/addons/library/library-checks.ts';

describe('secrets', () => {
	test('each pattern is found and named with its line', () => {
		const samples: [string, RegExp][] = [
			['-----BEGIN OPENSSH PRIVATE KEY-----', /private key/],
			['id AKIAABCDEFGHIJKLMNOP here', /AWS/],
			['sk-ant-api03-abcdefghijklmnopqrstuv', /API key/],
			['token ghp_abcdefghijklmnopqrstuvwxyz0123456789', /GitHub/],
			['github_pat_11ABCDEFG0123456789abcdef', /GitHub/],
			['xoxb-1234567890-abcdef', /Slack/],
			['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', /JWT/],
			['export OPENAI_API_KEY="abcdef0123456789abcd"', /KEY=value/],
			['db_password: hunter2hunter2hunter2', /KEY=value/],
			['{"apiKey": "abcdef0123456789abcd"}', /quoted key/],
			["config = { 'client_secret': 'abcdef0123456789abcd' }", /quoted key/],
			['curl -H "Authorization: Bearer abcdef0123456789"', /Authorization/],
			['sk_live_abcdefghijklmnop1234', /Stripe/],
			['sk_test_abcdefghijklmnop1234', /Stripe/],
			['gho_abcdefghijklmnopqrstuvwxyz0123456789', /GitHub/],
			['ghs_abcdefghijklmnopqrstuvwxyz0123456789', /GitHub/],
			['ghu_abcdefghijklmnopqrstuvwxyz0123456789', /GitHub/],
			['glpat-abcdefghij0123456789', /GitLab/],
			['key AIzaSyA-abcdefghijklmnopqrstuvwxyz01234', /Google/],
			['npm_abcdefghijklmnopqrstuvwxyz0123456789', /npm/],
			['clone https://deploy:hunter2@git.example.com/repo.git', /password in a URL/],
			['https://api.example.com/v1?token=abcdef0123456789', /URL parameter/],
			['https://maps.example.com/js?v=3&key=abcdef0123456789', /URL parameter/],
			['https://example.com/hook?secret=abcdef0123456789', /URL parameter/],
		];
		for (const [text, what] of samples) {
			const [hit] = findSecrets({ body: `fine line\n${text}` });
			assert.equal(hit?.line, 2, text);
			assert.match(hit?.what ?? '', what, text);
		}
	});

	test('ordinary settings, short values and prose pass', () => {
		assert.deepEqual(findSecrets({ body: 'PATH=/usr/local/bin:/usr/bin:/bin:/sbin\nAPI_KEY=short\nThe key point is speed.\nsk-short\nAUTH_MODE=oauth' }), []);
		const fine = ['{"keyboard": "us"}', '"apiKey": "short"', 'Authorization: Bearer', 'postgres://localhost:5432/app', 'https://example.com/search?q=retry&key=1', 'git@github.com:org/repo.git', 'npm_config_cache is a setting'];
		assert.deepEqual(findSecrets({ body: fine.join('\n') }), []);
	});
});

describe('links', () => {
	test('URLs normalise by host case, fragment, trailing slash and tracking parameters', () => {
		assert.equal(normalizeUrl('https://Example.COM/a/b/?utm_source=x&ref=y&q=1#top'), 'https://example.com/a/b?q=1');
		assert.equal(normalizeUrl('https://example.com/a/b'), 'https://example.com/a/b');
		assert.equal(normalizeUrl('http://example.com/'), 'http://example.com');
		assert.equal(normalizeUrl('ftp://example.com'), null);
		assert.equal(normalizeUrl('not a url'), null);
	});

	test('a link must be http(s) and at most 2048 characters', () => {
		assert.equal(linkUrlProblem('https://example.com'), null);
		assert.match(linkUrlProblem('javascript:alert(1)') ?? '', /http/);
		assert.match(linkUrlProblem(`https://example.com/${'a'.repeat(2048)}`) ?? '', /2048/);
	});
});

const item = (id: string, extra: Partial<LibraryItem>): LibraryItem => ({ id, kind: 'note', title: id, summary: '', tags: [], url: '', plans: [], source: '', sourceHash: '', related: [], supersededBy: '', supersededAt: '', created: '2026-11-01T00:00:00Z', edited: '', session: '', trace: '', body: 'b', ...extra });

describe('overlap', () => {
	test('title words are compared without case or diacritics, over the larger title', () => {
		assert.deepEqual([...titleWords('Người Việt: Đà Nẵng!')], ['nguoi', 'viet', 'da', 'nang']);
		assert.equal(titleOverlap('Retry policy', 'retry POLICY'), 1);
		assert.equal(titleOverlap('Retry policy for jobs', 'Retry policy'), 0.5);
		assert.equal(titleOverlap('Notes', 'Meeting notes from Monday'), 0.25);
		assert.equal(titleOverlap('Retry policy for jobs', 'Retry policy for queues'), 0.75);
	});

	test('notes and docs match by title, links by URL; superseded items and skipped ids never match', () => {
		const items = [
			item('same-title', { title: 'Retry policy' }),
			item('old-one', { title: 'Retry policy', supersededBy: 'same-title' }),
			item('a-link', { kind: 'link', title: 'Retry policy', url: 'https://example.com/retry/' }),
			item('related-one', { title: 'Retry policy', edited: '2026-11-18T00:00:00Z' }),
		];
		assert.deepEqual(findOverlaps({ kind: 'note', title: 'retry policy' }, items, new Set(['related-one'])).map((hit) => hit.id), ['same-title']);
		assert.deepEqual(findOverlaps({ kind: 'note', title: 'retry policy' }, items).map((hit) => hit.id), ['related-one', 'same-title'], 'most recently edited first on a tie');
		assert.deepEqual(findOverlaps({ kind: 'link', title: 'Other', url: 'https://EXAMPLE.com/retry#x' }, items).map((hit) => hit.id), ['a-link']);
		assert.deepEqual(findOverlaps({ kind: 'note', title: 'Something else' }, items), []);
	});

	test('the duplicate hash ignores line ends and outer whitespace only', () => {
		assert.equal(bodyHash('a\r\nb\n'), bodyHash('  a\nb'));
		assert.notEqual(bodyHash('a b'), bodyHash('a  b'));
	});
});

describe('overlap by meaning', () => {
	test('a note or doc whose summary chunk has cosine >= 0.85 counts, at most 3, the closest first', () => {
		const items = ['a', 'b', 'c', 'd', 'e'].map((id) => item(id, { kind: id === 'e' ? 'doc' : 'note', edited: `2026-11-1${id.charCodeAt(0) - 96}T00:00:00Z` }));
		const matches = [
			{ item: 'a', score: 0.84 },
			{ item: 'b', score: OVERLAP_COSINE_LEVEL },
			{ item: 'c', score: 0.97 },
			{ item: 'd', score: 0.9 },
			{ item: 'e', score: 0.9 },
		];
		const similar = findOverlapsByMeaning(matches, items);
		assert.deepEqual(similar.map((found) => [found.id, found.score]), [['c', 0.97], ['e', 0.9], ['d', 0.9]], 'a tie goes to the more recently edited');
		assert.equal(similar[1]?.edited, '2026-11-15T00:00:00Z');
	});

	test('links, superseded items, skipped ids and unknown ids are never candidates', () => {
		const items = [item('link', { kind: 'link' }), item('old', { supersededBy: 'new' }), item('mine', {}), item('kept', {})];
		const matches = ['link', 'old', 'mine', 'gone', 'kept'].map((id) => ({ item: id, score: 0.99 }));
		assert.deepEqual(findOverlapsByMeaning(matches, items, new Set(['mine'])).map((found) => found.id), ['kept']);
	});
});
