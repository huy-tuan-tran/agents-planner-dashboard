// index.sqlite: the library's search index, rebuilt from the item files (library.ts) at any time; deleting it loses only caches.
//
// Writers: every connection runs in WAL mode with a 5 s busy timeout, and every write is one BEGIN IMMEDIATE transaction, so the CLI,
// the worker and a second agent never fail on a lock. A change to what search can find bumps `library_version` in that same transaction
// (cached verdicts are keyed by it). The server opens the file read-only.
//
// Reconcile (borrowed from lanh-ai): the files are scanned by size and mtime, so a hand edit is picked up; a changed item is re-chunked at
// once (with its stored or default contexts) and is pending until its vectors are written. The embedding pass writes the vectors and
// stamps `embedded_hash` with the hash it embedded in one transaction, and only while the item still has that hash, so an item edited
// during the pass keeps no old vectors and stays pending (or keeps the newer pass's vectors), and a crash before stamping leaves it pending.

import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { errorCode } from './fs-safe.ts';
import { LIBRARY_LIMITS, contextKey, contextsFileOf, defaultContext, itemVersion, listItemFiles, parseLibraryItem, readContexts, sha256 } from './library.ts';
import type { LibraryItem, LibraryPaths } from './library.ts';
import { VECTOR_SCHEMA } from './library-vectors.ts';
import type { VectorStore } from './library-vectors.ts';

const SCHEMA_VERSION = 1;
// Porter stems English; remove_diacritics 2 lets `nguoi` find `người` and `viet` find `Việt`.
const FTS_TOKENIZER = 'porter unicode61 remove_diacritics 2';

const SCHEMA = `
	CREATE TABLE IF NOT EXISTS items (
		id TEXT PRIMARY KEY, title TEXT NOT NULL, file_signature TEXT NOT NULL, content_hash TEXT NOT NULL, embedded_hash TEXT,
		item_version TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('ready', 'pending', 'failed')), reason TEXT NOT NULL DEFAULT ''
	);
	CREATE TABLE IF NOT EXISTS chunks (
		n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, item TEXT NOT NULL, ord INTEGER NOT NULL, heading_path TEXT NOT NULL,
		text TEXT NOT NULL, context TEXT NOT NULL, tokens INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS chunks_item ON chunks(item, ord);
	CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(title, heading_path, context, text, tokenize = '${FTS_TOKENIZER}');
	${VECTOR_SCHEMA}
	CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS library_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL);
	INSERT OR IGNORE INTO library_version (id, version) VALUES (1, 0);
	CREATE TABLE IF NOT EXISTS query_cache (model TEXT NOT NULL, query TEXT NOT NULL, dims INTEGER NOT NULL, data BLOB NOT NULL, used_at TEXT NOT NULL, PRIMARY KEY (model, query));
	CREATE TABLE IF NOT EXISTS verify_cache (key TEXT PRIMARY KEY, verdicts TEXT NOT NULL, at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS searches (id TEXT PRIMARY KEY, query TEXT NOT NULL, filters TEXT NOT NULL, results TEXT NOT NULL, at TEXT NOT NULL);
	CREATE TABLE IF NOT EXISTS costs (day TEXT PRIMARY KEY, usd REAL NOT NULL);
`;

const TABLES = ['items', 'chunks', 'chunks_fts', 'vectors', 'meta', 'library_version', 'query_cache', 'verify_cache', 'searches', 'costs'];

export type ItemStatus = 'ready' | 'pending' | 'failed';

/**
 * Opens index.sqlite for writing, creating it (and library/) when missing. An index from an older schema is dropped and recreated:
 * everything in it can be rebuilt from the files, and feedback lives in feedback.jsonl.
 */
export function openLibraryIndex(paths: LibraryPaths): Database {
	mkdirSync(paths.root, { recursive: true });
	const db = new Database(paths.index, { create: true });
	db.run('PRAGMA busy_timeout = 5000');
	db.run('PRAGMA journal_mode = WAL');
	const version = db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version ?? 0;
	if (version > SCHEMA_VERSION) {
		db.close();
		throw new Error(`${paths.index} was written by a newer version of the dashboard (schema ${version}); update this checkout`);
	}
	if (version !== SCHEMA_VERSION) {
		db.run('BEGIN IMMEDIATE');
		for (const table of TABLES) db.run(`DROP TABLE IF EXISTS ${table}`);
		db.exec(SCHEMA);
		db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
		db.run('COMMIT');
	}
	return db;
}

/** Opens index.sqlite read-only (the server), or null when there is no index yet or it is not one this code can read. */
export function openLibraryIndexReadonly(paths: LibraryPaths): Database | null {
	if (!existsSync(paths.index)) return null;
	try {
		const db = new Database(paths.index, { readonly: true });
		db.run('PRAGMA busy_timeout = 5000');
		const version = db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version;
		if (version === SCHEMA_VERSION) return db;
		db.close();
		return null;
	} catch (err) {
		if (errorCode(err) === 'SQLITE_CANTOPEN') return null;
		throw err;
	}
}

function inImmediateTransaction<T>(db: Database, work: () => T): T {
	db.run('BEGIN IMMEDIATE');
	try {
		const result = work();
		db.run('COMMIT');
		return result;
	} catch (err) {
		db.run('ROLLBACK');
		throw err;
	}
}

const bumpLibraryVersion = (db: Database): void => {
	db.run('UPDATE library_version SET version = version + 1 WHERE id = 1');
};

/** A change to what search can find: one BEGIN IMMEDIATE transaction that also bumps `library_version`. */
export function writeLibrary<T>(db: Database, work: () => T): T {
	return inImmediateTransaction(db, () => {
		const result = work();
		bumpLibraryVersion(db);
		return result;
	});
}

/** A write that changes no search result (caches, the searches log, costs, an item's status): BEGIN IMMEDIATE, version untouched. */
export const writeIndex = <T>(db: Database, work: () => T): T => inImmediateTransaction(db, work);

/**
 * writeLibrary for work that awaits a vector store on this same connection (SqliteVectorStore writes inside the open transaction), and
 * that may decide to change nothing: `library_version` goes up only when it returns true. -> what the work returned
 */
async function writeLibraryIf(db: Database, work: () => Promise<boolean>): Promise<boolean> {
	db.run('BEGIN IMMEDIATE');
	try {
		const changed = await work();
		if (changed) bumpLibraryVersion(db);
		db.run('COMMIT');
		return changed;
	} catch (err) {
		db.run('ROLLBACK');
		throw err;
	}
}

export const libraryVersion = (db: Database): number => db.query<{ version: number }, []>('SELECT version FROM library_version WHERE id = 1').get()?.version ?? 0;

export const storedModel = (db: Database): string | null => db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'model'").get()?.value ?? null;

/**
 * The model guard: vectors from another model (`<backend>:<model>:<dtype>`, so a backend switch counts) are useless, so when the store's
 * model differs from the one the index was embedded with, every vector and cached query vector goes and every item is pending again.
 * -> whether it dropped anything
 */
export async function guardModel(db: Database, store: VectorStore): Promise<boolean> {
	const current = storedModel(db);
	if (current === store.model) return false;
	// Cleared before the new model is recorded: a crash in between only clears again on the next pass.
	await store.clear();
	writeLibrary(db, () => {
		db.run('UPDATE items SET embedded_hash = NULL');
		db.run('DELETE FROM query_cache');
		db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('model', ?)", [store.model]);
	});
	return current !== null;
}

/** A chunk as the chunker gives it, before it is stored. */
export interface ChunkDraft {
	headingPath: string;
	text: string;
	tokens: number;
}

/** Splits an item into chunks (apps/cli/src/addons/library/library-chunk.ts, which also adds the summary chunk). */
export type Chunker = (item: LibraryItem) => ChunkDraft[];

/** What the embedding pass hands the embedder for one chunk: the title goes into the document prefix, `text` is context + chunk text. */
export interface EmbedInput {
	title: string;
	text: string;
}

export interface DocumentEmbedder {
	/** `<backend>:<model>:<dtype>`; must equal the store's. */
	readonly model: string;
	embedDocuments(inputs: readonly EmbedInput[]): Promise<Float32Array[]>;
}

export const embedText = (context: string, text: string): string => `${context}\n\n${text}`;
const inputHashOf = (input: EmbedInput): string => sha256(JSON.stringify([input.title, input.text]));

/** `<item>:<8 hex>` from the chunk's heading path and text, so an unchanged chunk keeps its id (and its vector) when others change. */
function chunkIds(itemId: string, drafts: readonly ChunkDraft[]): string[] {
	const used = new Set<string>();
	return drafts.map((draft) => {
		const base = `${itemId}:${sha256(JSON.stringify([draft.headingPath, draft.text])).slice(0, 8)}`;
		let id = base;
		for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
		used.add(id);
		return id;
	});
}

function deleteItemRows(db: Database, itemId: string): void {
	db.run('DELETE FROM chunks_fts WHERE rowid IN (SELECT n FROM chunks WHERE item = ?)', [itemId]);
	db.run('DELETE FROM chunks WHERE item = ?', [itemId]);
	db.run('DELETE FROM items WHERE id = ?', [itemId]);
}

type IndexedItem = { id: string; file_signature: string; content_hash: string; status: ItemStatus };

export interface SyncReport {
	added: string[];
	changed: string[];
	removed: string[];
}

/**
 * Brings the index in line with the item files: new and changed items are re-chunked (each chunk with its stored context, else the
 * default one), removed ones lose their rows. Only files whose size or mtime moved are read. Status: an item whose every chunk has a
 * stored context is `ready`, otherwise `pending` (the worker has contexts to write); a file that is not an item, or has too many chunks,
 * is `failed` with the reason. Vectors are left to `reconcileLibrary`.
 */
export function syncLibrary(db: Database, paths: LibraryPaths, chunk: Chunker): SyncReport {
	const files = listItemFiles(paths);
	// Runs before every search: a pass that finds nothing new must leave the version (and so the cached verdicts) alone.
	return writeIndex(db, () => {
		const known = new Map(db.query<IndexedItem, []>('SELECT id, file_signature, content_hash, status FROM items').all().map((row) => [row.id, row]));
		const report: SyncReport = { added: [], changed: [], removed: [] };
		const insertItem = db.query('INSERT INTO items (id, title, file_signature, content_hash, embedded_hash, item_version, status, reason) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)');
		const insertChunk = db.query('INSERT INTO chunks (id, item, ord, heading_path, text, context, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)');
		const insertFts = db.query('INSERT INTO chunks_fts (rowid, title, heading_path, context, text) VALUES (?, ?, ?, ?, ?)');
		for (const entry of files) {
			const before = known.get(entry.id);
			if (before?.file_signature === entry.signature) {
				known.delete(entry.id);
				continue;
			}
			let raw: string;
			try {
				raw = readFileSync(entry.file, 'utf8');
			} catch (err) {
				if (errorCode(err) === 'ENOENT') continue; // removed since the folder was listed: dropped below
				throw err;
			}
			known.delete(entry.id);
			const contextsRaw = (() => {
				try {
					return readFileSync(contextsFileOf(paths.items, entry.id), 'utf8');
				} catch {
					return '';
				}
			})();
			const contentHash = sha256(`${raw}\0${contextsRaw}`);
			if (before?.content_hash === contentHash) {
				db.run('UPDATE items SET file_signature = ? WHERE id = ?', [entry.signature, entry.id]);
				continue;
			}
			(before ? report.changed : report.added).push(entry.id);
			deleteItemRows(db, entry.id);
			const item = parseLibraryItem(entry.id, raw);
			if (!item) {
				// Stamped as embedded: there is nothing to embed until the file is fixed.
				insertItem.run(entry.id, entry.id, entry.signature, contentHash, '', 'failed', 'the file is not a library item (front matter with a kind and a title)');
				db.run('UPDATE items SET embedded_hash = content_hash WHERE id = ?', [entry.id]);
				continue;
			}
			const drafts = chunk(item);
			if (drafts.length > LIBRARY_LIMITS.chunksPerItem) {
				insertItem.run(entry.id, item.title, entry.signature, contentHash, itemVersion(item), 'failed', `${drafts.length} chunks, over the limit of ${LIBRARY_LIMITS.chunksPerItem}`);
				db.run('UPDATE items SET embedded_hash = content_hash WHERE id = ?', [entry.id]);
				continue;
			}
			const stored = readContexts(paths, entry.id);
			let allStored = drafts.length > 0;
			const ids = chunkIds(entry.id, drafts);
			drafts.forEach((draft, ord) => {
				const saved = stored[contextKey({ title: item.title, summary: item.summary, headingPath: draft.headingPath, text: draft.text })];
				if (!saved) allStored = false;
				const context = saved?.context ?? defaultContext(item, draft.headingPath);
				const { lastInsertRowid } = insertChunk.run(ids[ord] ?? '', entry.id, ord, draft.headingPath, draft.text, context, draft.tokens);
				insertFts.run(lastInsertRowid, item.title, draft.headingPath, context, draft.text);
			});
			insertItem.run(entry.id, item.title, entry.signature, contentHash, itemVersion(item), allStored ? 'ready' : 'pending', '');
		}
		for (const id of known.keys()) {
			deleteItemRows(db, id);
			report.removed.push(id);
		}
		if (report.added.length || report.changed.length || report.removed.length) bumpLibraryVersion(db);
		return report;
	});
}

/** Sets the worker's outcome for an item (`ready`, or `failed` with the reason). It changes no search result. */
export function setItemStatus(db: Database, itemId: string, status: ItemStatus, reason = ''): void {
	writeIndex(db, () => db.run('UPDATE items SET status = ?, reason = ? WHERE id = ?', [status, status === 'failed' ? reason : '', itemId]));
}

/** Items whose vectors are behind their content. */
export const pendingEmbeddings = (db: Database): string[] =>
	db.query<{ id: string }, []>('SELECT id FROM items WHERE embedded_hash IS NULL OR embedded_hash != content_hash ORDER BY id').all().map((row) => row.id);

export interface ReconcileReport extends SyncReport {
	embedded: string[];
	/** Items edited while they were being embedded: still pending, for the next pass. */
	stale: string[];
	/** Chunks whose vectors were computed (an unchanged chunk keeps its vector). */
	embeddedChunks: number;
	modelChanged: boolean;
}

type ChunkRow = { id: string; text: string; context: string };

/**
 * One full pass: sync the files, and with an embedder, apply the model guard, drop the vectors of removed items and of chunks that are
 * gone, then embed each pending item's new or changed chunks (at most `limit` items).
 */
export async function reconcileLibrary(db: Database, paths: LibraryPaths, { chunk, store, embedder, limit = Infinity }: { chunk: Chunker; store?: VectorStore; embedder?: DocumentEmbedder; limit?: number }): Promise<ReconcileReport> {
	const sync = syncLibrary(db, paths, chunk);
	const report: ReconcileReport = { ...sync, embedded: [], stale: [], embeddedChunks: 0, modelChanged: false };
	if (!store || !embedder) return report;
	if (store.model !== embedder.model) throw new Error(`the vector store holds ${store.model} but the embedder is ${embedder.model}`);
	report.modelChanged = await guardModel(db, store);
	// Every item the store holds that the index does not, not only this pass's removals: a crash after the last sync left those behind.
	const indexed = new Set(db.query<{ id: string }, []>('SELECT id FROM items').all().map((row) => row.id));
	for (const id of await store.items()) if (!indexed.has(id)) await store.remove(id);
	for (const id of pendingEmbeddings(db).slice(0, limit)) {
		const row = db.query<{ title: string; content_hash: string }, [string]>('SELECT title, content_hash FROM items WHERE id = ?').get(id);
		if (!row) continue;
		const chunks = db.query<ChunkRow, [string]>('SELECT id, text, context FROM chunks WHERE item = ? ORDER BY ord').all(id);
		const current = await store.stored(id);
		const todo = chunks
			.map((chunkRow) => {
				const input = { title: row.title, text: embedText(chunkRow.context, chunkRow.text) };
				return { chunk: chunkRow.id, input, inputHash: inputHashOf(input) };
			})
			.filter((entry) => current.get(entry.chunk) !== entry.inputHash);
		const vectors = todo.length ? await embedder.embedDocuments(todo.map((entry) => entry.input)) : [];
		if (vectors.length !== todo.length) throw new Error(`the embedder returned ${vectors.length} vectors for ${todo.length} chunks`);
		// The vectors change only with the stamp, in one transaction, and only while the item still has the content they were made from:
		// a pass that overlapped this one (another command) may have re-chunked, embedded and stamped a newer edit meanwhile, and these
		// would be old vectors on an item marked embedded.
		const stamped = await writeLibraryIf(db, async () => {
			if (db.query<{ content_hash: string }, [string]>('SELECT content_hash FROM items WHERE id = ?').get(id)?.content_hash !== row.content_hash) return false;
			await store.remove(id, new Set(chunks.map((chunkRow) => chunkRow.id)));
			if (todo.length) await store.upsert(todo.map((entry, n) => ({ chunk: entry.chunk, item: id, inputHash: entry.inputHash, vector: vectors[n] ?? new Float32Array() })));
			db.run('UPDATE items SET embedded_hash = ? WHERE id = ?', [row.content_hash, id]);
			return true;
		});
		if (stamped) report.embeddedChunks += todo.length;
		(stamped ? report.embedded : report.stale).push(id);
	}
	return report;
}

/** The FTS5 MATCH expression for a raw query: each term quoted (a raw `C++ foo-bar` is a syntax error), any term may match. -> null when no term has a letter or digit */
export function ftsQuery(raw: string): string | null {
	const terms = raw.split(/\s+/).filter((term) => /[\p{L}\p{N}]/u.test(term));
	return terms.length ? terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ') : null;
}

export interface KeywordHit {
	chunk: string;
	item: string;
	/** BM25, higher is better. */
	score: number;
}

/** The best keyword matches by BM25. */
export function keywordSearch(db: Database, query: string, limit = 50): KeywordHit[] {
	const match = ftsQuery(query);
	if (!match) return [];
	return db
		.query<{ chunk: string; item: string; rank: number }, [string, number]>('SELECT c.id AS chunk, c.item AS item, bm25(chunks_fts) AS rank FROM chunks_fts JOIN chunks c ON c.n = chunks_fts.rowid WHERE chunks_fts MATCH ? ORDER BY rank LIMIT ?')
		.all(match, limit)
		.map((row) => ({ chunk: row.chunk, item: row.item, score: -row.rank }));
}
