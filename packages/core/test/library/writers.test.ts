// Two processes writing index.sqlite at once (packages/core/src/storage/library-index.ts): WAL, the busy timeout and BEGIN IMMEDIATE mean
// neither fails on a lock and no write is lost. The writers are small inline scripts, not the product's CLIs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import { libraryPaths } from '@agent-planner/core/storage/library.ts';
import { libraryVersion, openLibraryIndex } from '@agent-planner/core/storage/library-index.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-writers-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const indexModule = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/storage/library-index.ts');
const libraryModule = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/storage/library.ts');
const WRITES = 150;

const writerScript = (writer: string) => `
	const { openLibraryIndex, writeLibrary } = await import(${JSON.stringify(indexModule)});
	const { libraryPaths } = await import(${JSON.stringify(libraryModule)});
	const db = openLibraryIndex(libraryPaths(process.argv[1]));
	for (let n = 0; n < ${WRITES}; n += 1) {
		writeLibrary(db, () => {
			db.run('INSERT INTO costs (day, usd) VALUES (?, 1)', ['${writer}-' + n]);
			const until = Date.now() + 1;
			while (Date.now() < until) {} // hold the write lock a moment, so the two writers collide
		});
	}
	db.close();
`;

test('two writers with BEGIN IMMEDIATE never fail, and every write and version bump lands', async () => {
	const dataFolder = path.join(scratch, 'data');
	openLibraryIndex(libraryPaths(dataFolder)).close();
	const bun = Bun.which('bun') ?? 'bun';
	const writers = ['one', 'two'].map((writer) => Bun.spawn([bun, '-e', writerScript(writer), dataFolder], { stdout: 'pipe', stderr: 'pipe' }));
	const results = await Promise.all(writers.map(async (child) => ({ code: await child.exited, stderr: await new Response(child.stderr).text() })));
	for (const result of results) assert.equal(result.code, 0, result.stderr);
	const db = openLibraryIndex(libraryPaths(dataFolder));
	assert.equal(db.query<{ n: number }, []>('SELECT count(*) AS n FROM costs').get()?.n, 2 * WRITES);
	assert.equal(libraryVersion(db), 2 * WRITES);
	db.close();
});
