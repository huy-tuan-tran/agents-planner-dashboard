// One search end to end in process (packages/core/src/integrations/library-search-run.ts): the hybrid lists over a real index, the
// filters and removed/superseded checks after fusion, keyword-only with its reason, the query cache and its limits, the score floor from
// settings.json, the feedback list and its guards, the searches log and forgetting feedback. The hashed-vector fake stands in for the
// embedder, and a small chunker (a summary chunk, then one chunk per paragraph) for library-chunk.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { normalizeQuery } from '@agent-planner/core/domain/library-search.ts';
import {
	QUERY_CACHE_MAX,
	SEARCHES_KEPT,
	clearItemFeedback,
	findSearch,
	listFeedback,
	queryVectors,
	parseLibrarySettings,
	readLibrarySettings,
	recordSearch,
	searchLibrary,
	semanticOffBySettings,
} from '@agent-planner/core/integrations/library-search-run.ts';
import type { QueryEmbedder, SearchRequest } from '@agent-planner/core/integrations/library-search-run.ts';
import { appendFeedback, archiveLibraryItem, itemVersion, libraryPaths, readFeedback, readLibraryItem, updateLibraryItem, writeNewLibraryItem } from '@agent-planner/core/storage/library.ts';
import type { FeedbackRow, LibraryItem, LibraryItemFields, LibraryPaths } from '@agent-planner/core/storage/library.ts';
import { openLibraryIndex, reconcileLibrary, syncLibrary } from '@agent-planner/core/storage/library-index.ts';
import type { ChunkDraft } from '@agent-planner/core/storage/library-index.ts';
import { SqliteVectorStore } from '@agent-planner/core/storage/library-vectors.ts';
import { FAKE_EMBEDDER_MODEL, fakeEmbedder, fakeVector } from '@agent-planner/test-support/fake-embedder.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-search-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;

function summaryChunker(item: LibraryItem): ChunkDraft[] {
	const summary = `${item.title}\n\n${item.summary || item.body.slice(0, 500)}`;
	const paragraphs = item.body.split(/\n{2,}/).map((block) => block.trim()).filter(Boolean);
	return [summary, ...paragraphs].map((text, ord) => ({ headingPath: ord ? 'Body' : '', text, tokens: Math.ceil(text.length / 3.5) }));
}

/** A query embedder over the fake's hashed vectors that keeps every text it was asked for. */
function queryEmbedder(model = FAKE_EMBEDDER_MODEL): QueryEmbedder & { calls: string[] } {
	const calls: string[] = [];
	return {
		model,
		calls,
		async embedQueries(texts) {
			calls.push(...texts);
			return texts.map((text) => fakeVector(text));
		},
	};
}

/** A fresh library with these items, synced and embedded with the fake. */
async function freshLibrary(items: readonly LibraryItemFields[]) {
	const paths = libraryPaths(path.join(scratch, `data-${(folders += 1)}`));
	for (const item of items) writeNewLibraryItem(paths, { created: '2026-11-01T00:00:00.000Z', ...item });
	const db = openLibraryIndex(paths);
	const reindex = () => reconcileLibrary(db, paths, { chunk: summaryChunker, store: new SqliteVectorStore(db, FAKE_EMBEDDER_MODEL), embedder: fakeEmbedder() });
	await reindex();
	const embedder = queryEmbedder();
	const search = (request: SearchRequest, options: { embedder?: QueryEmbedder | null; write?: boolean } = {}) =>
		searchLibrary({ db, paths, embedder: options.embedder === undefined ? embedder : options.embedder, semanticOff: 'DASHBOARD_EMBEDDER is off', write: options.write ?? true }, request);
	return { paths, db, embedder, search, reindex };
}

const note = (id: string, body: string, extra: Partial<LibraryItemFields> = {}): LibraryItemFields => ({ id, kind: 'note', title: id.replaceAll('-', ' '), body, ...extra });
const itemsOf = (results: readonly { item: string }[]) => [...new Set(results.map((result) => result.item))];
const cacheSize = (db: Database) => db.query<{ n: number }, []>('SELECT count(*) AS n FROM query_cache').get()?.n;

const RETRY = note('retry-policy', 'Retries use exponential backoff with jitter.\n\nAt most five attempts per job.\n\nThe queue drops a job after that.\n\nRetry storms page the on-call.', { summary: 'How jobs retry', tags: ['jobs'], plans: ['alpha'] });
const DEPLOY = note('deploy-day', 'Deploys go out on Tuesdays after the freeze.', { tags: ['release'] });

describe('a hybrid search', () => {
	test('returns chunks with their context and their item, ranked by both lists, at most 3 per item', async () => {
		const { search } = await freshLibrary([RETRY, DEPLOY]);
		const outcome = await search({ query: 'retry backoff jitter' });
		assert.deepEqual(outcome.semantic, { on: true, model: FAKE_EMBEDDER_MODEL });
		const top = defined(outcome.results[0], 'the top result');
		assert.deepEqual([top.item, top.title, top.summary, top.kind, top.tags, top.edited], ['retry-policy', 'retry policy', 'How jobs retry', 'note', ['jobs'], '2026-11-01T00:00:00.000Z']);
		assert.ok(top.keywordRank && top.vectorRank && top.cosine !== undefined);
		assert.match(top.context, /^retry policy/);
		assert.ok(outcome.results.filter((result) => result.item === 'retry-policy').length <= 3);
		assert.deepEqual(outcome.results.map((result) => result.rank), outcome.results.map((_, index) => index + 1));
		assert.equal((await search({ query: 'retry backoff jitter', k: 1 })).results.length, 1);
	});

	test('kind, tag and plan filters apply after fusion', async () => {
		const { search } = await freshLibrary([RETRY, DEPLOY, { id: 'retry-guide', kind: 'link', title: 'Retry guide', body: 'A vendor guide to retry backoff.', url: 'https://example.com/retry' }]);
		assert.deepEqual(itemsOf((await search({ query: 'retry backoff', filters: { kind: 'link' } })).results), ['retry-guide']);
		assert.deepEqual(itemsOf((await search({ query: 'retry backoff', filters: { tag: 'jobs' } })).results), ['retry-policy']);
		assert.deepEqual(itemsOf((await search({ query: 'retry backoff', filters: { plan: 'beta' } })).results), []);
	});

	test('a superseded item is hidden unless asked for, then labelled; a removed item is hidden even before the index catches up', async () => {
		const { paths, search } = await freshLibrary([RETRY, DEPLOY]);
		const old = defined(readLibraryItem(paths, 'retry-policy'), 'the item');
		updateLibraryItem(paths, { ...old, supersededBy: 'deploy-day', supersededAt: '2026-11-18T00:00:00.000Z' });
		assert.deepEqual(itemsOf((await search({ query: 'retry backoff' })).results), []);
		const shown = (await search({ query: 'retry backoff', includeSuperseded: true })).results;
		assert.deepEqual([shown[0]?.item, shown[0]?.supersededBy, shown[0]?.supersededAt], ['retry-policy', 'deploy-day', '2026-11-18T00:00:00.000Z']);

		archiveLibraryItem(paths, 'deploy-day');
		assert.deepEqual(itemsOf((await search({ query: 'deploys tuesdays freeze', includeSuperseded: true })).results), [], 'archived, not synced yet');
	});

	test('the score floor comes from settings.json once the eval wrote one', async () => {
		const { paths, search } = await freshLibrary([RETRY, DEPLOY]);
		assert.ok((await search({ query: 'retry backoff' })).vectorScores.length > 0);
		writeFileSync(paths.settings, JSON.stringify({ semantic: true, thresholds: { floor: 0.99, confident: 0.995, gap: 0.01 } }));
		const outcome = await search({ query: 'retry backoff' });
		assert.deepEqual(outcome.vectorScores, []);
		assert.ok(outcome.results.length > 0, 'the keyword list still answers');
	});
});

describe('keyword only', () => {
	test('without an embedder the search says why, and still finds by keyword', async () => {
		const { search } = await freshLibrary([RETRY, DEPLOY]);
		const outcome = await search({ query: 'tuesdays' }, { embedder: null });
		assert.deepEqual(outcome.semantic, { on: false, reason: 'DASHBOARD_EMBEDDER is off' });
		assert.deepEqual(itemsOf(outcome.results), ['deploy-day']);
		assert.ok(outcome.results.every((result) => result.cosine === undefined && result.vectorRank === undefined));
	});

	test('an index embedded with another model, or a failing embedder, turns the vector list off with the reason', async () => {
		const { search } = await freshLibrary([RETRY, DEPLOY]);
		const other = await search({ query: 'tuesdays' }, { embedder: queryEmbedder('other:model:f32') });
		assert.deepEqual(other.semantic, { on: false, reason: `the index holds vectors of ${FAKE_EMBEDDER_MODEL}, not other:model:f32 (context.ts reindex --embeddings)` });
		const broken: QueryEmbedder = { model: FAKE_EMBEDDER_MODEL, embedQueries: () => Promise.reject(new Error('socket closed')) };
		const failed = await search({ query: 'tuesdays' }, { embedder: broken });
		assert.deepEqual(failed.semantic, { on: false, reason: 'the embedder failed: socket closed' });
		assert.deepEqual(itemsOf(failed.results), ['deploy-day']);
	});

	test('the eval gate: keyword only before any eval and after one that found hybrid no better, hybrid once it found it better', () => {
		const paths = libraryPaths(path.join(scratch, `data-${(folders += 1)}`));
		assert.deepEqual(readLibrarySettings(paths), { semantic: null, thresholds: null, autoVerify: false });
		assert.equal(semanticOffBySettings(readLibrarySettings(paths)), 'no eval yet (run context.ts eval)');
		openLibraryIndex(paths).close();
		writeFileSync(paths.settings, JSON.stringify({ semantic: false, thresholds: { floor: 0.3, confident: 'high' } }));
		const settings = readLibrarySettings(paths);
		assert.deepEqual(settings, { semantic: false, thresholds: null, autoVerify: false });
		assert.match(semanticOffBySettings(settings) ?? '', /keyword search as good/);
		writeFileSync(paths.settings, JSON.stringify({ semantic: true }));
		assert.equal(semanticOffBySettings(readLibrarySettings(paths)), null);
	});

	test('settings parsed from text (what search --all reads from another repo through the capped reader): none, broken or not an object is no settings', () => {
		for (const text of [null, '', '{', '[1]', '"x"']) assert.deepEqual(parseLibrarySettings(text), { semantic: null, thresholds: null, autoVerify: false }, String(text));
		assert.deepEqual(parseLibrarySettings('{"semantic":true,"thresholds":{"floor":0.4,"confident":0.7,"gap":0.1}}'), { semantic: true, thresholds: { floor: 0.4, confident: 0.7, gap: 0.1 }, autoVerify: false });
	});
});

describe('the query cache', () => {
	test('a repeat query skips the embedder, also when only its case and spacing differ; a read-only search writes nothing', async () => {
		const { db, embedder, search } = await freshLibrary([RETRY]);
		await search({ query: 'Retry   Backoff' });
		await search({ query: 'retry backoff' });
		assert.deepEqual(embedder.calls, ['retry backoff']);
		await search({ query: 'jitter' }, { write: false });
		await search({ query: 'jitter' }, { write: false });
		assert.deepEqual(embedder.calls, ['retry backoff', 'jitter', 'jitter']);
		assert.equal(cacheSize(db), 1);
	});

	test('it keeps at most 2,000 entries, dropping the least recently used', async () => {
		const { db, embedder } = await freshLibrary([RETRY]);
		const insert = db.query('INSERT INTO query_cache (model, query, dims, data, used_at) VALUES (?, ?, ?, ?, ?)');
		const blob = new Uint8Array(fakeVector('x').buffer);
		db.transaction(() => {
			for (let n = 0; n < QUERY_CACHE_MAX; n += 1) insert.run(FAKE_EMBEDDER_MODEL, `query ${n}`, 64, blob, new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString());
		})();
		await queryVectors(db, embedder, ['query 0'], { write: true });
		await queryVectors(db, embedder, ['a new query'], { write: true });
		assert.equal(cacheSize(db), QUERY_CACHE_MAX);
		const kept = (query: string) => db.query<{ n: number }, [string]>('SELECT count(*) AS n FROM query_cache WHERE query = ?').get(query)?.n;
		assert.deepEqual([kept('query 0'), kept('query 1'), kept('a new query')], [1, 0, 1], 'query 0 was used again, so query 1 was the oldest');
		assert.deepEqual(embedder.calls, ['a new query']);
	});
});

describe('feedback in ranking', () => {
	const CI = note('ci-notes', 'Pipeline reruns help.');

	function feedbackRow(paths: LibraryPaths, fields: Partial<FeedbackRow> & Pick<FeedbackRow, 'item' | 'query'>): FeedbackRow {
		const item = defined(readLibraryItem(paths, fields.item), 'the item');
		return { at: new Date().toISOString(), search: 'sr_past0001', itemVersion: itemVersion(item), model: FAKE_EMBEDDER_MODEL, verdict: 'useful', by: 'agent', session: 's', ...fields };
	}

	test('a useful mark on a similar past query brings the item in through its first chunk; off means not used, but the row stays', async () => {
		const { paths, search } = await freshLibrary([RETRY, CI]);
		appendFeedback(paths, feedbackRow(paths, { item: 'ci-notes', query: 'Flaky builds' }));
		assert.deepEqual(itemsOf((await search({ query: 'flaky builds' })).results), []);
		const used = await search({ query: 'flaky builds', useFeedback: true });
		assert.equal(used.feedbackUsed, true);
		assert.deepEqual(used.results.map((result) => [result.item, result.ord, result.feedbackRank]), [['ci-notes', 0, 1]]);
		assert.equal(readFeedback(paths).length, 1);
	});

	test('an edit to the item, another model, a superseded item or a row near an eval question drops it', async () => {
		const { paths, db, search } = await freshLibrary([RETRY, CI]);
		appendFeedback(paths, feedbackRow(paths, { item: 'ci-notes', query: 'flaky builds', model: 'other:model:f32' }));
		appendFeedback(paths, feedbackRow(paths, { item: 'ci-notes', query: 'flaky builds' }));
		const found = async (request: Partial<SearchRequest> = {}) => itemsOf((await search({ query: 'flaky builds', useFeedback: true, ...request })).results);
		assert.deepEqual(await found(), ['ci-notes']);
		assert.deepEqual(await found({ ignoreFeedbackNear: [fakeVector('flaky builds')] }), []);

		const item = defined(readLibraryItem(paths, 'ci-notes'), 'the item');
		updateLibraryItem(paths, { ...item, tags: ['ci'] });
		syncLibrary(db, paths, summaryChunker);
		assert.deepEqual(await found(), ['ci-notes'], 'a tag is not the text: the feedback holds');
		updateLibraryItem(paths, { ...item, supersededBy: 'retry-policy', supersededAt: new Date().toISOString() });
		assert.deepEqual(await found(), [], 'superseded: its feedback no longer counts');
		updateLibraryItem(paths, { ...item, body: 'Pipeline reruns help, mostly.' });
		syncLibrary(db, paths, summaryChunker);
		assert.deepEqual(await found(), [], 'the text changed: the feedback is dropped');
	});

	test('not-useful on the same query pushes the item down without removing it', async () => {
		const { paths, search } = await freshLibrary([RETRY, DEPLOY]);
		const before = itemsOf((await search({ query: 'deploys retry' })).results);
		assert.equal(before.length, 2);
		const [first = '', second = ''] = before;
		appendFeedback(paths, feedbackRow(paths, { item: first, query: 'deploys retry', verdict: 'not-useful' }));
		assert.deepEqual(itemsOf((await search({ query: 'deploys retry', useFeedback: true })).results), [second, first]);
	});
});

describe('the searches log and forgetting feedback', () => {
	test('a recorded search is found by its id with its model and results; the log keeps the newest 10,000', async () => {
		const { db, search } = await freshLibrary([RETRY]);
		const outcome = await search({ query: 'retry' });
		const id = recordSearch(db, outcome, { tag: 'jobs' });
		const found = defined(findSearch(db, id), 'the search');
		assert.deepEqual([found.query, found.model, found.filters, found.results.map((hit) => hit.chunk)], ['retry', FAKE_EMBEDDER_MODEL, { tag: 'jobs' }, outcome.results.map((result) => result.chunk)]);
		assert.equal(findSearch(db, 'sr_unknown00'), null);
		assert.equal(findSearch(db, '../etc'), null);

		const insert = db.query('INSERT INTO searches (id, query, filters, results, at) VALUES (?, ?, ?, ?, ?)');
		db.transaction(() => {
			for (let n = 0; n < SEARCHES_KEPT; n += 1) insert.run(`sr_old${n}`, 'q', '{}', '{}', '2026-01-01T00:00:00.000Z');
		})();
		recordSearch(db, outcome, {});
		assert.equal(db.query<{ n: number }, []>('SELECT count(*) AS n FROM searches').get()?.n, SEARCHES_KEPT);
		assert.ok(findSearch(db, id), 'the newer search is kept');
	});

	test('--clear forgets one item and keeps the rest, a torn line included', async () => {
		const { paths } = await freshLibrary([RETRY, DEPLOY]);
		const row = (item: string): FeedbackRow => ({ at: '2026-11-19T00:00:00.000Z', search: 'sr_abcdefgh', query: normalizeQuery('q'), item, itemVersion: 'v', model: 'm', verdict: 'useful', by: 'agent', session: 's' });
		appendFeedback(paths, row('retry-policy'));
		appendFeedback(paths, row('deploy-day'));
		writeFileSync(paths.feedback, `${readFileSync(paths.feedback, 'utf8')}{"torn\n`);
		appendFeedback(paths, row('retry-policy'));
		assert.equal(clearItemFeedback(paths, 'retry-policy'), 2);
		assert.deepEqual(listFeedback(paths).map((kept) => kept.item), ['deploy-day']);
		assert.match(readFileSync(paths.feedback, 'utf8'), /\{"torn/);
		assert.equal(clearItemFeedback(paths, 'retry-policy'), 0);
	});
});
