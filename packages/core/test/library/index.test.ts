// index.sqlite (packages/core/src/storage/library-index.ts): the schema and pragmas, FTS5 matching, reconcile by content hash, the model
// guard and library_version. A small paragraph chunker and the hashed-vector fake embedder stand in for library-chunk.ts and the real one.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { archiveLibraryItem, buildLibraryItem, contextKey, libraryPaths, updateLibraryItem, writeContexts, writeNewLibraryItem } from '@agent-planner/core/storage/library.ts';
import type { LibraryItem, LibraryPaths } from '@agent-planner/core/storage/library.ts';
import {
	ftsQuery,
	keywordSearch,
	libraryVersion,
	openLibraryIndex,
	openLibraryIndexReadonly,
	pendingEmbeddings,
	reconcileLibrary,
	setItemStatus,
	storedModel,
	syncLibrary,
} from '@agent-planner/core/storage/library-index.ts';
import type { ChunkDraft, DocumentEmbedder } from '@agent-planner/core/storage/library-index.ts';
import { SqliteVectorStore } from '@agent-planner/core/storage/library-vectors.ts';
import type { ChunkVector } from '@agent-planner/core/storage/library-vectors.ts';
import { fakeEmbedder } from '@agent-planner/test-support/fake-embedder.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-index-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;

/** A fresh library with an open index. */
function freshLibrary(): { paths: LibraryPaths; db: Database } {
	const paths = libraryPaths(path.join(scratch, `data-${(folders += 1)}`));
	return { paths, db: openLibraryIndex(paths) };
}

// One chunk per paragraph, under the last `## ` heading seen.
function paragraphChunker(item: LibraryItem): ChunkDraft[] {
	const drafts: ChunkDraft[] = [];
	let heading = '';
	for (const block of item.body.split(/\n{2,}/)) {
		if (block.startsWith('## ')) heading = block.slice(3).trim();
		else if (block.trim()) drafts.push({ headingPath: heading, text: block.trim(), tokens: Math.ceil(block.length / 3.5) });
	}
	return drafts;
}

const writeItem = (paths: LibraryPaths, id: string, body: string, extra: Partial<LibraryItem> = {}) => writeNewLibraryItem(paths, { id, kind: 'doc', title: extra.title ?? id, body, ...extra });
const chunkCount = (db: Database, item: string) => db.query<{ n: number }, [string]>('SELECT count(*) AS n FROM chunks WHERE item = ?').get(item)?.n;
const vectorCount = (db: Database) => db.query<{ n: number }, []>('SELECT count(*) AS n FROM vectors').get()?.n;
const statusOf = (db: Database, item: string) => db.query<{ status: string }, [string]>('SELECT status FROM items WHERE id = ?').get(item)?.status;

describe('the schema', () => {
	test('WAL, the busy timeout, the FTS5 tokenizer, and a read-only open for the server', () => {
		const { paths, db } = freshLibrary();
		assert.equal(db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get()?.journal_mode, 'wal');
		assert.equal(db.query<{ timeout: number }, []>('PRAGMA busy_timeout').get()?.timeout, 5000);
		const fts = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'chunks_fts'").get()?.sql ?? '';
		assert.match(fts, /tokenize = 'porter unicode61 remove_diacritics 2'/);
		for (const table of ['items', 'chunks', 'vectors', 'query_cache', 'verify_cache', 'searches', 'costs', 'library_version']) assert.ok(db.query("SELECT 1 FROM sqlite_master WHERE name = ?").get(table), table);
		db.close();
		const readonly = defined(openLibraryIndexReadonly(paths), 'the read-only index');
		assert.throws(() => readonly.run("INSERT INTO meta (key, value) VALUES ('x', 'y')"));
		readonly.close();
		assert.equal(openLibraryIndexReadonly(libraryPaths(path.join(scratch, 'no-library'))), null);
	});

	test('an index from another schema version is rebuilt, a newer one is refused', () => {
		const { paths, db } = freshLibrary();
		db.run("INSERT INTO meta (key, value) VALUES ('model', 'old')");
		db.run('PRAGMA user_version = 0');
		db.close();
		const reopened = openLibraryIndex(paths);
		assert.equal(storedModel(reopened), null);
		reopened.run('PRAGMA user_version = 99');
		reopened.close();
		assert.throws(() => openLibraryIndex(paths), /newer version/);
		assert.equal(openLibraryIndexReadonly(paths), null);
	});
});

describe('keyword search', () => {
	test('Vietnamese without diacritics matches, and `C++ foo-bar` is quoted safely', () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'viet-note', 'Người Việt dùng tiếng Việt.');
		writeItem(paths, 'cpp-note', 'Templates in C++ and the foo-bar flag.');
		syncLibrary(db, paths, paragraphChunker);
		assert.deepEqual(keywordSearch(db, 'nguoi').map((hit) => hit.item), ['viet-note']);
		assert.deepEqual(keywordSearch(db, 'viet').map((hit) => hit.item), ['viet-note']);
		assert.equal(ftsQuery('C++ foo-bar "x'), '"C++" OR "foo-bar" OR """x"');
		assert.deepEqual(keywordSearch(db, 'C++ foo-bar').map((hit) => hit.item), ['cpp-note']);
		assert.equal(ftsQuery(' ++ -- '), null);
		assert.deepEqual(keywordSearch(db, '++'), []);
		assert.ok(defined(keywordSearch(db, 'templates')[0], 'the hit').score > 0);
	});
});

describe('reconcile', () => {
	test('new items are chunked and embedded; a second pass with nothing new embeds nothing and keeps library_version', async () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'alpha', 'one\n\n## Part\n\ntwo');
		const embedder = fakeEmbedder();
		const store = new SqliteVectorStore(db, embedder.model);
		const first = await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder });
		assert.deepEqual([first.added, first.embedded, first.embeddedChunks], [['alpha'], ['alpha'], 2]);
		assert.equal(storedModel(db), embedder.model);
		assert.equal(statusOf(db, 'alpha'), 'pending', 'default contexts only: the worker has work');
		assert.equal(defined(embedder.calls[1], 'the second input').text, 'alpha › Part\n\ntwo', 'the context goes into the vector');
		const version = libraryVersion(db);
		const second = await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder });
		assert.deepEqual([second.added, second.changed, second.embedded, embedder.calls.length], [[], [], [], 2]);
		assert.equal(libraryVersion(db), version);
		assert.deepEqual(pendingEmbeddings(db), []);
	});

	test('a hand edit is detected, only the changed chunk is re-embedded, and a removed item loses its chunks and vectors', async () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'beta', 'keep me\n\nchange me');
		writeItem(paths, 'gamma', 'gone soon');
		const embedder = fakeEmbedder();
		const store = new SqliteVectorStore(db, embedder.model);
		await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder });
		const version = libraryVersion(db);
		writeFileSync(path.join(paths.items, 'beta.md'), buildLibraryItem({ id: 'beta', kind: 'doc', title: 'beta', body: 'keep me\n\nchanged by hand' }));
		archiveLibraryItem(paths, 'gamma');
		embedder.calls.length = 0;
		const pass = await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder });
		assert.deepEqual([pass.changed, pass.removed, pass.embedded], [['beta'], ['gamma'], ['beta']]);
		assert.deepEqual(embedder.calls.map((input) => input.text), ['beta\n\nchanged by hand']);
		assert.equal(chunkCount(db, 'gamma'), 0);
		assert.equal(vectorCount(db), 2);
		assert.ok(libraryVersion(db) > version);
		assert.deepEqual(keywordSearch(db, 'gone'), []);
	});

	test('an item edited during the pass stays pending, and the next pass catches up', async () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'delta', 'first text');
		const embedder = fakeEmbedder();
		const editing: DocumentEmbedder = {
			model: embedder.model,
			async embedDocuments(inputs) {
				// Another writer edits the item and syncs while this pass is embedding.
				updateLibraryItem(paths, { id: 'delta', kind: 'doc', title: 'delta', body: 'second text' });
				syncLibrary(db, paths, paragraphChunker);
				return embedder.embedDocuments(inputs);
			},
		};
		const store = new SqliteVectorStore(db, embedder.model);
		const pass = await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder: editing });
		assert.deepEqual([pass.embedded, pass.stale, pendingEmbeddings(db)], [[], ['delta'], ['delta']]);
		const next = await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder });
		assert.deepEqual([next.embedded, pendingEmbeddings(db)], [['delta'], []]);
		assert.equal(vectorCount(db), 1, 'the vector of the replaced chunk is gone');
	});

	test('a pass overlapped by another that embedded a newer edit writes no vector: the item keeps only the newer pass\'s vectors', async () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'kappa', 'first text');
		const embedder = fakeEmbedder();
		const store = new SqliteVectorStore(db, embedder.model);
		let overlapped = false;
		const overlapping: DocumentEmbedder = {
			model: embedder.model,
			async embedDocuments(inputs) {
				if (!overlapped) {
					overlapped = true;
					// Another command's whole pass runs while this one embeds: the item is edited, re-chunked, embedded and stamped.
					updateLibraryItem(paths, { id: 'kappa', kind: 'doc', title: 'kappa', body: 'second text' });
					assert.deepEqual((await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder })).embedded, ['kappa']);
				}
				return embedder.embedDocuments(inputs);
			},
		};
		const pass = await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder: overlapping });
		assert.deepEqual([pass.embedded, pass.stale, pass.embeddedChunks, pendingEmbeddings(db)], [[], ['kappa'], 0, []]);
		const chunks = db.query<{ id: string; text: string }, [string]>('SELECT id, text FROM chunks WHERE item = ?').all('kappa');
		assert.deepEqual(chunks.map((chunk) => chunk.text), ['second text']);
		assert.deepEqual([...(await store.stored('kappa')).keys()], chunks.map((chunk) => chunk.id), 'no vector of the old chunk');
	});

	test('a crash after writing vectors but before stamping leaves the item pending, and the next pass finishes it', async () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'epsilon', 'text');
		const embedder = fakeEmbedder();
		const store = new SqliteVectorStore(db, embedder.model);
		const crashing = Object.assign(Object.create(store), {
			async upsert(chunks: readonly ChunkVector[]) {
				await store.upsert(chunks);
				throw new Error('crash');
			},
		});
		await assert.rejects(reconcileLibrary(db, paths, { chunk: paragraphChunker, store: crashing, embedder }), /crash/);
		assert.deepEqual(pendingEmbeddings(db), ['epsilon']);
		const next = await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder });
		assert.deepEqual([next.embedded, pendingEmbeddings(db)], [['epsilon'], []]);
	});

	test('vectors left behind for an item the index no longer has are removed', async () => {
		const { paths, db } = freshLibrary();
		const embedder = fakeEmbedder();
		const store = new SqliteVectorStore(db, embedder.model);
		await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder });
		await store.upsert([{ chunk: 'orphan:00000000', item: 'orphan', inputHash: 'h', vector: new Float32Array(32) }]);
		await reconcileLibrary(db, paths, { chunk: paragraphChunker, store, embedder });
		assert.equal(vectorCount(db), 0);
	});

	test('stored contexts survive a reindex: they are used, the item is ready, and an edit to one chunk keeps the others', async () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'zeta', 'part one\n\npart two', { summary: 'S' });
		const key = (text: string) => contextKey({ title: 'zeta', summary: 'S', headingPath: '', text });
		writeContexts(paths, 'zeta', { [key('part one')]: 'Claude context one', [key('part two')]: 'Claude context two' });
		syncLibrary(db, paths, paragraphChunker);
		assert.equal(statusOf(db, 'zeta'), 'ready');
		db.close();
		unlinkSync(paths.index);

		const rebuilt = openLibraryIndex(paths);
		syncLibrary(rebuilt, paths, paragraphChunker);
		assert.equal(statusOf(rebuilt, 'zeta'), 'ready');
		const contexts = () => rebuilt.query<{ context: string }, []>('SELECT context FROM chunks ORDER BY ord').all().map((row) => row.context);
		assert.deepEqual(contexts(), ['Claude context one', 'Claude context two']);
		assert.deepEqual(keywordSearch(rebuilt, 'Claude').length, 2, 'the context is its own FTS column');

		updateLibraryItem(paths, { id: 'zeta', kind: 'doc', title: 'zeta', summary: 'S', body: 'part one\n\npart two, longer' });
		syncLibrary(rebuilt, paths, paragraphChunker);
		assert.deepEqual(contexts(), ['Claude context one', 'zeta. S']);
		assert.equal(statusOf(rebuilt, 'zeta'), 'pending');
		setItemStatus(rebuilt, 'zeta', 'failed', 'bad output');
		assert.equal(statusOf(rebuilt, 'zeta'), 'failed');
	});

	test('a file that is not an item, or has too many chunks, is failed with the reason and needs no embedding', () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'eta', 'x');
		writeFileSync(path.join(paths.items, 'eta.md'), 'no front matter');
		writeItem(paths, 'theta', Array.from({ length: 401 }, (_, n) => `p${n}`).join('\n\n'));
		syncLibrary(db, paths, paragraphChunker);
		const rows = db.query<{ id: string; status: string; reason: string }, []>('SELECT id, status, reason FROM items ORDER BY id').all();
		assert.deepEqual(rows.map((row) => [row.id, row.status]), [['eta', 'failed'], ['theta', 'failed']]);
		assert.match(defined(rows[1], 'theta').reason, /401 chunks/);
		assert.deepEqual(pendingEmbeddings(db), []);
	});
});

describe('the model guard', () => {
	test('a model change (a backend switch included) drops every vector and re-embeds everything', async () => {
		const { paths, db } = freshLibrary();
		writeItem(paths, 'iota', 'a\n\nb');
		const transformers = fakeEmbedder('transformers:embeddinggemma-300m:q4');
		await reconcileLibrary(db, paths, { chunk: paragraphChunker, store: new SqliteVectorStore(db, transformers.model), embedder: transformers });
		db.run("INSERT INTO query_cache (model, query, dims, data, used_at) VALUES ('transformers:embeddinggemma-300m:q4', 'q', 1, x'00000000', 'now')");
		const ollama = fakeEmbedder('ollama:embeddinggemma');
		const pass = await reconcileLibrary(db, paths, { chunk: paragraphChunker, store: new SqliteVectorStore(db, ollama.model), embedder: ollama });
		assert.equal(pass.modelChanged, true);
		assert.deepEqual([pass.embedded, pass.embeddedChunks], [['iota'], 2]);
		assert.deepEqual(db.query<{ model: string }, []>('SELECT DISTINCT model FROM vectors').all(), [{ model: 'ollama:embeddinggemma' }]);
		assert.equal(db.query('SELECT 1 FROM query_cache').get(), null);
		assert.equal(storedModel(db), 'ollama:embeddinggemma');
	});

	test('a store and an embedder of different models are refused', async () => {
		const { paths, db } = freshLibrary();
		await assert.rejects(reconcileLibrary(db, paths, { chunk: paragraphChunker, store: new SqliteVectorStore(db, 'a:b:c'), embedder: fakeEmbedder('x:y:z') }), /holds a:b:c/);
	});
});
