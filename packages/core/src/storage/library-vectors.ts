// Where the library's chunk vectors live, behind one interface so a Qdrant backend can be added later (in integrations/) without
// changing the CLI or the fusion code. Every method returns a promise for that reason, though the SQLite store answers at once.
//
// A store holds the vectors of one embedding model, named `<backend>:<model>:<dtype>` (the model guard in library-index.ts drops every
// vector when it changes). Each vector keeps the hash of exactly what was embedded, so a changed context re-embeds an unchanged chunk.

import type { Database } from 'bun:sqlite';

/** One chunk's vector, as the embedding pass hands it over. */
export interface ChunkVector {
	chunk: string;
	item: string;
	inputHash: string;
	vector: Float32Array;
}

/** One nearest-neighbour hit: cosine similarity, higher is closer. */
export interface VectorHit {
	chunk: string;
	item: string;
	score: number;
}

/** Limits a nearest-neighbour search to some items (applied before the top k is taken). */
export interface VectorFilter {
	items?: ReadonlySet<string>;
}

export interface VectorStore {
	readonly model: string;
	/** Adds or replaces these chunks' vectors. */
	upsert(chunks: readonly ChunkVector[]): Promise<void>;
	/** Removes an item's vectors, except those of the chunks in `keep` (an item whose chunks changed keeps the ones that did not). */
	remove(itemId: string, keep?: ReadonlySet<string>): Promise<void>;
	/** The k chunks closest to `vector` by cosine, best first. */
	nearest(vector: Float32Array, k: number, filter?: VectorFilter): Promise<VectorHit[]>;
	/** The input hash each of the item's chunks was embedded from, so the embedding pass skips what is already current. */
	stored(itemId: string): Promise<Map<string, string>>;
	/** The ids of every item that has a vector. */
	items(): Promise<Set<string>>;
	/** Drops every vector (the model guard). */
	clear(): Promise<void>;
}

export const VECTOR_SCHEMA = `
	CREATE TABLE IF NOT EXISTS vectors (
		chunk TEXT PRIMARY KEY, item TEXT NOT NULL, input_hash TEXT NOT NULL, model TEXT NOT NULL, dims INTEGER NOT NULL, data BLOB NOT NULL
	);
	CREATE INDEX IF NOT EXISTS vectors_item ON vectors(item);
`;

/** A vector as the bytes a row holds, and back (each a copy). */
export const toBlob = (vector: Float32Array): Uint8Array => new Uint8Array(vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength));
export const fromBlob = (blob: Uint8Array): Float32Array => new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength));

export function cosine(a: Float32Array, b: Float32Array): number {
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let i = 0; i < a.length; i += 1) {
		const x = a[i] ?? 0;
		const y = b[i] ?? 0;
		dot += x * y;
		normA += x * x;
		normB += y * y;
	}
	return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}

type VectorRow = { chunk: string; item: string; dims: number; data: Uint8Array };

/** The vectors table of index.sqlite. Exact search over every vector: the library is personal and small, so no ANN index is needed. */
export class SqliteVectorStore implements VectorStore {
	private readonly db: Database;
	readonly model: string;

	constructor(db: Database, model: string) {
		this.db = db;
		this.model = model;
	}

	async upsert(chunks: readonly ChunkVector[]): Promise<void> {
		const insert = this.db.query('INSERT OR REPLACE INTO vectors (chunk, item, input_hash, model, dims, data) VALUES (?, ?, ?, ?, ?, ?)');
		this.inTransaction(() => {
			for (const { chunk, item, inputHash, vector } of chunks) insert.run(chunk, item, inputHash, this.model, vector.length, toBlob(vector));
		});
	}

	async remove(itemId: string, keep: ReadonlySet<string> = new Set()): Promise<void> {
		const rows = this.db.query<{ chunk: string }, [string]>('SELECT chunk FROM vectors WHERE item = ?').all(itemId);
		const doomed = this.db.query('DELETE FROM vectors WHERE chunk = ?');
		this.inTransaction(() => {
			for (const { chunk } of rows) if (!keep.has(chunk)) doomed.run(chunk);
		});
	}

	async nearest(vector: Float32Array, k: number, filter: VectorFilter = {}): Promise<VectorHit[]> {
		const hits: VectorHit[] = [];
		for (const row of this.db.query<VectorRow, [string, number]>('SELECT chunk, item, dims, data FROM vectors WHERE model = ? AND dims = ?').iterate(this.model, vector.length)) {
			if (filter.items && !filter.items.has(row.item)) continue;
			hits.push({ chunk: row.chunk, item: row.item, score: cosine(vector, fromBlob(row.data)) });
		}
		return hits.sort((a, b) => b.score - a.score || a.chunk.localeCompare(b.chunk)).slice(0, Math.max(0, k));
	}

	async stored(itemId: string): Promise<Map<string, string>> {
		const rows = this.db.query<{ chunk: string; input_hash: string }, [string, string]>('SELECT chunk, input_hash FROM vectors WHERE item = ? AND model = ?').all(itemId, this.model);
		return new Map(rows.map((row) => [row.chunk, row.input_hash]));
	}

	async items(): Promise<Set<string>> {
		return new Set(this.db.query<{ item: string }, []>('SELECT DISTINCT item FROM vectors').all().map((row) => row.item));
	}

	async clear(): Promise<void> {
		this.inTransaction(() => this.db.run('DELETE FROM vectors'));
	}

	// Its own BEGIN IMMEDIATE when called alone; inside the caller's transaction when there is one.
	private inTransaction(work: () => void): void {
		if (this.db.inTransaction) return work();
		this.db.run('BEGIN IMMEDIATE');
		try {
			work();
			this.db.run('COMMIT');
		} catch (err) {
			this.db.run('ROLLBACK');
			throw err;
		}
	}
}
