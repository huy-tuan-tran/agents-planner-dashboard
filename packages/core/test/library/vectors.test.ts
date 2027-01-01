// The VectorStore contract (packages/core/src/storage/library-vectors.ts), run against every implementation: today only SqliteVectorStore.
// A Qdrant backend added later gets the same cases by adding its factory to STORES.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { libraryPaths } from '@agent-planner/core/storage/library.ts';
import { openLibraryIndex } from '@agent-planner/core/storage/library-index.ts';
import { SqliteVectorStore, cosine } from '@agent-planner/core/storage/library-vectors.ts';
import type { VectorStore } from '@agent-planner/core/storage/library-vectors.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-vectors-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;

const STORES: Record<string, (model: string) => VectorStore> = {
	sqlite: (model) => new SqliteVectorStore(openLibraryIndex(libraryPaths(path.join(scratch, `data-${(folders += 1)}`))), model),
};

const vec = (...values: number[]) => new Float32Array(values);

test('cosine', () => {
	assert.equal(cosine(vec(1, 0), vec(1, 0)), 1);
	assert.equal(cosine(vec(1, 0), vec(0, 1)), 0);
	assert.ok(Math.abs(cosine(vec(1, 1), vec(-1, -1)) + 1) < 1e-9);
	assert.equal(cosine(vec(0, 0), vec(1, 0)), 0);
});

for (const [name, makeStore] of Object.entries(STORES)) {
	describe(`the VectorStore contract: ${name}`, () => {
		test('upsert then nearest gives the closest chunks first, limited to k and to the filter', async () => {
			const store = makeStore('fake:m:q4');
			await store.upsert([
				{ chunk: 'a:1', item: 'a', inputHash: 'h1', vector: vec(1, 0, 0) },
				{ chunk: 'a:2', item: 'a', inputHash: 'h2', vector: vec(0.9, 0.1, 0) },
				{ chunk: 'b:1', item: 'b', inputHash: 'h3', vector: vec(0, 1, 0) },
			]);
			const hits = await store.nearest(vec(1, 0, 0), 2);
			assert.deepEqual(hits.map((hit) => [hit.chunk, hit.item]), [['a:1', 'a'], ['a:2', 'a']]);
			assert.ok(Math.abs((hits[0]?.score ?? 0) - 1) < 1e-6);
			assert.deepEqual((await store.nearest(vec(1, 0, 0), 5, { items: new Set(['b']) })).map((hit) => hit.chunk), ['b:1']);
			assert.deepEqual(await store.nearest(vec(1, 0), 5), [], 'another dimension never matches');
		});

		test('upsert replaces a chunk, stored() reports input hashes, remove keeps the chunks asked for', async () => {
			const store = makeStore('fake:m:q4');
			await store.upsert([
				{ chunk: 'a:1', item: 'a', inputHash: 'old', vector: vec(1, 0) },
				{ chunk: 'a:2', item: 'a', inputHash: 'h2', vector: vec(0, 1) },
				{ chunk: 'b:1', item: 'b', inputHash: 'h3', vector: vec(1, 1) },
			]);
			await store.upsert([{ chunk: 'a:1', item: 'a', inputHash: 'new', vector: vec(0, 1) }]);
			assert.deepEqual([...(await store.stored('a'))].sort(), [['a:1', 'new'], ['a:2', 'h2']]);
			assert.deepEqual([...(await store.items())].sort(), ['a', 'b']);
			await store.remove('a', new Set(['a:2']));
			assert.deepEqual([...(await store.stored('a')).keys()], ['a:2']);
			await store.remove('a');
			assert.deepEqual([...(await store.items())], ['b']);
			await store.clear();
			assert.deepEqual([...(await store.items())], []);
			assert.deepEqual(await store.nearest(vec(1, 1), 5), []);
		});
	});
}
