// One library search end to end, shared by context.ts and the dashboard server: the keyword list (FTS5 BM25, top 50), the vector list
// (the query embedded with the query prefix or read from query_cache, cosine top 50, cut at the score floor), the feedback list
// (DASHBOARD_LIBRARY_FEEDBACK=on), weighted RRF, then the filters and removed/superseded checks, 3 chunks per item, the top k.
//
// Who may write: context.ts passes `write: true` (query_cache, the searches log); the server opens the index read-only, passes an embedder
// only when one is already running, and writes nothing. Bringing the index up to date first (sync, embedding pending items) is the
// caller's job, because only the CLI can do it.

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { Database } from 'bun:sqlite';
import { CANDIDATES_PER_LIST, DEFAULT_RESULTS, DEFAULT_SCORE_FLOOR, MAX_RESULTS, aboveFloor, cosine, fuseResults, nearAnyQuery, normalizeQuery, rankFeedback } from '../domain/library-search.ts';
import type { FeedbackCandidate, FeedbackSignal, VerifyThresholds } from '../domain/library-search.ts';
import { errorCode, errorMessage, withFileLock, writeFileAtomic } from '../storage/fs-safe.ts';
import { jsonObject, listField, objectFields } from '../storage/json-fields.ts';
import { feedbackLock, itemVersion, readFeedback, readLibraryItem } from '../storage/library.ts';
import type { FeedbackRow, LibraryItem, LibraryItemKind, LibraryPaths } from '../storage/library.ts';
import { keywordSearch, storedModel, writeIndex } from '../storage/library-index.ts';
import { SqliteVectorStore, fromBlob, toBlob } from '../storage/library-vectors.ts';

export const QUERY_CACHE_MAX = 2000;
export const SEARCHES_KEPT = 10_000;
export const SEARCH_ID_RE = /^sr_[a-z0-9]{8,24}$/;

/** What a search needs from an embedder: the model name (the cache key and the model guard) and query vectors. */
export interface QueryEmbedder {
	readonly model: string;
	embedQueries(texts: readonly string[]): Promise<Float32Array[]>;
}

export interface SearchFilters {
	kind?: LibraryItemKind;
	tag?: string;
	plan?: string;
}

export interface SearchRequest {
	query: string;
	k?: number;
	filters?: SearchFilters;
	includeSuperseded?: boolean;
	/** Use recorded feedback in the ranking (DASHBOARD_LIBRARY_FEEDBACK=on, and no --no-feedback). */
	useFeedback?: boolean;
	/** Eval questions: feedback rows of queries this close to one (cosine >= 0.95) are ignored, so the eval cannot learn its own answers. */
	ignoreFeedbackNear?: readonly Float32Array[];
}

export interface SearchContext {
	db: Database;
	paths: LibraryPaths;
	/** null: keyword only, for `semanticOff`. */
	embedder: QueryEmbedder | null;
	semanticOff?: string;
	/** The CLI: may write query_cache. The server: false. */
	write: boolean;
	now?: Date;
}

/** One result: a chunk with its context, and the item it belongs to. */
export interface LibrarySearchResult {
	rank: number;
	item: string;
	chunk: string;
	ord: number;
	score: number;
	/** The raw cosine, when the vector list had this chunk. */
	cosine?: number;
	keywordRank?: number;
	vectorRank?: number;
	feedbackRank?: number;
	kind: LibraryItemKind;
	/** Where the text came from: `web` for a page the worker read (`link --fetch`), `doc:<plan>:<doc>` for a copied doc, or ''. */
	source: string;
	title: string;
	summary: string;
	tags: string[];
	url: string;
	plans: string[];
	related: string[];
	/** The last-edited date, or the created date of an item never edited. */
	edited: string;
	supersededBy: string;
	supersededAt: string;
	headingPath: string;
	context: string;
	text: string;
}

export interface SearchOutcome {
	query: string;
	results: LibrarySearchResult[];
	semantic: { on: true; model: string } | { on: false; reason: string };
	feedbackUsed: boolean;
	/** For the "unsure" check: the raw cosines best first, and each list's items in rank order (before the floor for neither). */
	vectorScores: number[];
	keywordItems: string[];
	vectorItems: string[];
}

/** library/settings.json, written by `context.ts eval`. */
export interface LibrarySettings {
	/** true when the eval found hybrid better than keyword search on recall@20; null before any eval. */
	semantic: boolean | null;
	thresholds: VerifyThresholds | null;
	/** true only when the last eval's hybrid + verifier mode held or improved recall@5 and MRR: unsure searches then verify by themselves. */
	autoVerify: boolean;
}

export function readLibrarySettings(paths: LibraryPaths): LibrarySettings {
	let text: string | null;
	try {
		text = readFileSync(paths.settings, 'utf8');
	} catch {
		text = null;
	}
	return parseLibrarySettings(text);
}

/** A library's settings from the text of its settings.json (null: none, or unreadable). */
export function parseLibrarySettings(text: string | null): LibrarySettings {
	let parsed: Record<string, unknown> | null;
	try {
		parsed = text === null ? null : jsonObject(JSON.parse(text));
	} catch {
		parsed = null;
	}
	if (!parsed) return { semantic: null, thresholds: null, autoVerify: false };
	const thresholds = objectFields(parsed?.thresholds);
	const numberAt = (name: string) => (typeof thresholds?.[name] === 'number' && Number.isFinite(thresholds[name]) ? thresholds[name] : null);
	const [floor, confident, gap] = [numberAt('floor'), numberAt('confident'), numberAt('gap')];
	return {
		semantic: typeof parsed?.semantic === 'boolean' ? parsed.semantic : null,
		thresholds: floor !== null && confident !== null && gap !== null ? { floor, confident, gap } : null,
		autoVerify: parsed?.autoVerify === true,
	};
}

/**
 * Why search stays keyword only by the settings, or null. Semantic search is the default only once the eval found hybrid better than
 * keyword search on recall@20 (the plan's eval gate); the eval itself runs every mode through searchLibrary, whatever this says.
 */
export function semanticOffBySettings(settings: LibrarySettings): string | null {
	if (settings.semantic === true) return null;
	return settings.semantic === false ? 'the last eval found keyword search as good (library/settings.json)' : 'no eval yet (run context.ts eval)';
}

/**
 * The vectors of these queries under the embedder's model: from query_cache when there, else embedded in one batch (and cached when
 * `write`; the least recently used entries go past 2,000). -> one vector per query, in order
 */
export async function queryVectors(db: Database, embedder: QueryEmbedder, queries: readonly string[], { write, now = new Date() }: { write: boolean; now?: Date }): Promise<Float32Array[]> {
	const normalized = queries.map(normalizeQuery);
	const lookup = db.query<{ data: Uint8Array }, [string, string]>('SELECT data FROM query_cache WHERE model = ? AND query = ?');
	const found = new Map<string, Float32Array>();
	for (const query of new Set(normalized)) {
		const row = lookup.get(embedder.model, query);
		if (row) found.set(query, fromBlob(row.data));
	}
	const missing = [...new Set(normalized)].filter((query) => !found.has(query));
	const embedded = missing.length ? await embedder.embedQueries(missing) : [];
	if (embedded.length !== missing.length) throw new Error(`the embedder returned ${embedded.length} vectors for ${missing.length} queries`);
	missing.forEach((query, index) => {
		const vector = embedded[index];
		if (vector) found.set(query, vector);
	});
	if (write) {
		const stamp = now.toISOString();
		writeIndex(db, () => {
			const touch = db.query('UPDATE query_cache SET used_at = ? WHERE model = ? AND query = ?');
			const insert = db.query('INSERT OR REPLACE INTO query_cache (model, query, dims, data, used_at) VALUES (?, ?, ?, ?, ?)');
			for (const query of new Set(normalized)) {
				const vector = found.get(query);
				if (!vector) continue;
				if (missing.includes(query)) insert.run(embedder.model, query, vector.length, toBlob(vector), stamp);
				else touch.run(stamp, embedder.model, query);
			}
			db.run('DELETE FROM query_cache WHERE rowid IN (SELECT rowid FROM query_cache ORDER BY used_at DESC, rowid DESC LIMIT -1 OFFSET ?)', [QUERY_CACHE_MAX]);
		});
	}
	return normalized.map((query) => found.get(query) ?? new Float32Array());
}

/** Reads each item file once per search; a removed item (archived, or deleted by hand) is null. */
function itemReader(paths: LibraryPaths): (id: string) => LibraryItem | null {
	const items = new Map<string, LibraryItem | null>();
	return (id) => {
		if (!items.has(id)) items.set(id, readLibraryItem(paths, id));
		return items.get(id) ?? null;
	};
}

const clampK = (k: number | undefined): number => Math.min(MAX_RESULTS, Math.max(1, Math.floor(k ?? DEFAULT_RESULTS)));

/**
 * The feedback that may count for this query: rows of the current model about items still at the version they were judged at, each with
 * its query's cosine to this one. Rows near an eval question are dropped.
 */
async function feedbackSignals(context: SearchContext & { embedder: QueryEmbedder }, queryVector: Float32Array, request: SearchRequest, readItem: (id: string) => LibraryItem | null): Promise<FeedbackSignal[]> {
	const rows = readFeedback(context.paths).filter((row) => {
		const item = readItem(row.item);
		return row.model === context.embedder.model && item !== null && itemVersion(item) === row.itemVersion;
	});
	if (!rows.length) return [];
	const queries = [...new Set(rows.map((row) => row.query))];
	const vectors = await queryVectors(context.db, context.embedder, queries, { write: context.write, now: context.now });
	const vectorOf = new Map(queries.map((query, index) => [query, vectors[index] ?? new Float32Array()]));
	const signals: FeedbackSignal[] = [];
	for (const row of rows) {
		const vector = vectorOf.get(row.query) ?? new Float32Array();
		if (request.ignoreFeedbackNear?.length && nearAnyQuery(vector, request.ignoreFeedbackNear)) continue;
		signals.push({ search: row.search, item: row.item, verdict: row.verdict, by: row.by, at: row.at, similarity: cosine(vector, queryVector) });
	}
	return signals;
}

type ChunkRow = { id: string; item: string; ord: number; heading_path: string; text: string; context: string };

export async function searchLibrary(context: SearchContext, request: SearchRequest): Promise<SearchOutcome> {
	const { db, paths } = context;
	const now = context.now ?? new Date();
	const readItem = itemReader(paths);
	const keyword = keywordSearch(db, request.query, CANDIDATES_PER_LIST);

	let semantic: SearchOutcome['semantic'] = { on: false, reason: context.semanticOff ?? 'no embedder' };
	let vectorHits: { chunk: string; item: string; score: number }[] = [];
	let feedback: FeedbackCandidate[] = [];
	let demotion = new Map<string, number>();
	let feedbackUsed = false;
	const embedder = context.embedder;
	if (embedder) {
		const indexModel = storedModel(db);
		if (indexModel !== null && indexModel !== embedder.model) {
			semantic = { on: false, reason: `the index holds vectors of ${indexModel}, not ${embedder.model} (context.ts reindex --embeddings)` };
		} else {
			try {
				const [queryVector = new Float32Array()] = await queryVectors(db, embedder, [request.query], { write: context.write, now });
				const floor = readLibrarySettings(paths).thresholds?.floor ?? DEFAULT_SCORE_FLOOR;
				vectorHits = aboveFloor(await new SqliteVectorStore(db, embedder.model).nearest(queryVector, CANDIDATES_PER_LIST), floor);
				semantic = { on: true, model: embedder.model };
				if (request.useFeedback) {
					const ranking = rankFeedback(await feedbackSignals({ ...context, embedder }, queryVector, request, readItem), now);
					const firstChunk = db.query<{ id: string }, [string]>('SELECT id FROM chunks WHERE item = ? ORDER BY ord LIMIT 1');
					feedback = ranking.items.flatMap((item) => {
						const chunk = firstChunk.get(item)?.id;
						return chunk ? [{ item, chunk }] : [];
					});
					demotion = ranking.demotion;
					feedbackUsed = true;
				}
			} catch (err) {
				vectorHits = [];
				semantic = { on: false, reason: `the embedder failed: ${errorMessage(err)}` };
			}
		}
	}

	const filters = request.filters ?? {};
	const keep = (id: string): boolean => {
		const item = readItem(id);
		if (!item) return false;
		if (item.supersededBy && !request.includeSuperseded) return false;
		if (filters.kind && item.kind !== filters.kind) return false;
		if (filters.tag && !item.tags.includes(filters.tag)) return false;
		return !filters.plan || item.plans.includes(filters.plan);
	};
	const fused = fuseResults({ keyword, vector: vectorHits, feedback, demotion, keep, limit: clampK(request.k) });

	const chunkRow = db.query<ChunkRow, [string]>('SELECT id, item, ord, heading_path, text, context FROM chunks WHERE id = ?');
	const cosineOf = new Map(vectorHits.map((hit) => [hit.chunk, hit.score]));
	const results: LibrarySearchResult[] = [];
	for (const hit of fused) {
		const row = chunkRow.get(hit.chunk);
		const item = readItem(hit.item);
		if (!row || !item) continue;
		const raw = cosineOf.get(hit.chunk);
		results.push({
			rank: results.length + 1,
			item: item.id,
			chunk: row.id,
			ord: row.ord,
			score: hit.score,
			...(raw !== undefined ? { cosine: raw } : {}),
			...(hit.keywordRank ? { keywordRank: hit.keywordRank } : {}),
			...(hit.vectorRank ? { vectorRank: hit.vectorRank } : {}),
			...(hit.feedbackRank ? { feedbackRank: hit.feedbackRank } : {}),
			kind: item.kind,
			source: item.source,
			title: item.title,
			summary: item.summary,
			tags: item.tags,
			url: item.url,
			plans: item.plans,
			related: item.related,
			edited: item.edited || item.created,
			supersededBy: item.supersededBy,
			supersededAt: item.supersededAt,
			headingPath: row.heading_path,
			context: row.context,
			text: row.text,
		});
	}
	return {
		query: request.query,
		results,
		semantic,
		feedbackUsed,
		vectorScores: vectorHits.map((hit) => hit.score),
		keywordItems: keyword.map((hit) => hit.item),
		vectorItems: vectorHits.map((hit) => hit.item),
	};
}

// ---- the searches log, which `context.ts feedback <search id>` reads ----

export const newSearchId = (now: Date = new Date()): string => `sr_${now.getTime().toString(36)}${randomBytes(3).toString('hex')}`;

/** What the searches log keeps of one search: enough to record feedback on it later. */
export interface RecordedSearch {
	id: string;
	query: string;
	filters: SearchFilters & { includeSuperseded?: boolean };
	/** The embedding model of the search, or '' for a keyword-only one. */
	model: string;
	results: { item: string; chunk: string; score: number }[];
	at: string;
}

/** Logs a search (the CLI only), keeping the newest 10,000. -> its id */
export function recordSearch(db: Database, outcome: SearchOutcome, filters: RecordedSearch['filters'], now: Date = new Date()): string {
	const id = newSearchId(now);
	const results = { model: outcome.semantic.on ? outcome.semantic.model : '', hits: outcome.results.map((result) => ({ item: result.item, chunk: result.chunk, score: result.score })) };
	writeIndex(db, () => {
		db.run('INSERT INTO searches (id, query, filters, results, at) VALUES (?, ?, ?, ?, ?)', [id, outcome.query, JSON.stringify(filters), JSON.stringify(results), now.toISOString()]);
		db.run('DELETE FROM searches WHERE rowid IN (SELECT rowid FROM searches ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)', [SEARCHES_KEPT]);
	});
	return id;
}

/** A logged search by id, or null. */
export function findSearch(db: Database, id: string): RecordedSearch | null {
	if (!SEARCH_ID_RE.test(id)) return null;
	const row = db.query<{ id: string; query: string; filters: string; results: string; at: string }, [string]>('SELECT id, query, filters, results, at FROM searches WHERE id = ?').get(id);
	if (!row) return null;
	const parse = (text: string): Record<string, unknown> | null => {
		try {
			return jsonObject(JSON.parse(text));
		} catch {
			return null;
		}
	};
	const results = parse(row.results);
	const hits = listField(results?.hits).flatMap((entry) => {
		const fields = objectFields(entry);
		return typeof fields?.item === 'string' && typeof fields.chunk === 'string' ? [{ item: fields.item, chunk: fields.chunk, score: typeof fields.score === 'number' ? fields.score : 0 }] : [];
	});
	return { id: row.id, query: row.query, filters: parse(row.filters) ?? {}, model: typeof results?.model === 'string' ? results.model : '', results: hits, at: row.at };
}

/**
 * Forgets every feedback row about one item (`context.ts feedback --clear`): the file is rewritten without them, under the lock appends
 * take too, so a row appended meanwhile is not lost. -> how many went
 */
export function clearItemFeedback(paths: LibraryPaths, itemId: string): number {
	if (!existsSync(paths.feedback)) return 0;
	return withFileLock(feedbackLock(paths), () => {
		let text: string;
		try {
			text = readFileSync(paths.feedback, 'utf8');
		} catch (err) {
			if (errorCode(err) === 'ENOENT') return 0;
			throw err;
		}
		let dropped = 0;
		const kept = text.split('\n').filter((line) => {
			if (!line.trim()) return false;
			try {
				if (objectFields(JSON.parse(line))?.item === itemId) {
					dropped += 1;
					return false;
				}
			} catch {
				// a torn line is not about this item: kept as it is
			}
			return true;
		});
		if (dropped) writeFileAtomic(paths.feedback, kept.length ? `${kept.join('\n')}\n` : '');
		return dropped;
	});
}

/** The feedback rows about one item, or every row, newest first (`context.ts feedback --list`). */
export const listFeedback = (paths: LibraryPaths, itemId?: string): FeedbackRow[] =>
	readFeedback(paths)
		.filter((row) => !itemId || row.item === itemId)
		.reverse();
