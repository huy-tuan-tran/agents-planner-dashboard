// `context.ts search --all`: the keyword (and, when an embedder already runs, vector) search over ANOTHER repo's library, read only.
// It opens that repo's index.sqlite read-only (never a symlink), reads its item files only through the capped no-follow reader, writes
// nothing (no sync, no query cache, no searches log) and never starts an embedder or a worker. Every text from that repo is cleaned to one
// line, because it is that repo's data (specs/addons/library.md, "Search every repo").

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { oneLine } from '@agent-planner/core/domain/dashboard-summary.ts';
import { CANDIDATES_PER_LIST, DEFAULT_RESULTS, DEFAULT_SCORE_FLOOR, aboveFloor, fuseResults } from '@agent-planner/core/domain/library-search.ts';
import { parseLibrarySettings, queryVectors } from '@agent-planner/core/integrations/library-search-run.ts';
import type { LibrarySearchResult, QueryEmbedder } from '@agent-planner/core/integrations/library-search-run.ts';
import { errorMessage, readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { LIBRARY_ITEM_ID_RE, libraryPaths, parseLibraryItem } from '@agent-planner/core/storage/library.ts';
import type { LibraryItem, LibraryItemKind } from '@agent-planner/core/storage/library.ts';
import { keywordSearch, openLibraryIndexReadonly, storedModel } from '@agent-planner/core/storage/library-index.ts';
import { SqliteVectorStore } from '@agent-planner/core/storage/library-vectors.ts';

/** One item file of another repo is read up to this size (the library's own body cap is 512 KB). */
export const OTHER_ITEM_MAX_BYTES = 600 * 1024;
/** The most of another repo's library settings.json read. */
export const OTHER_SETTINGS_MAX_BYTES = 16 * 1024;
const TITLE_CHARS = 120;
const SNIPPET_CHARS = 240;

/** A result as `--all` prints it, for this repo's library and another's alike. Every text is already one line. */
export interface AllResult {
	item: string;
	title: string;
	kind: string;
	score: number;
	edited: string;
	heading: string;
	snippet: string;
}

/** One repo's part of the answer: its results, or why it has none. */
export type RepoSearch =
	| { repo: string; own: boolean; status: 'ok'; mode: string; results: AllResult[] }
	| { repo: string; own: boolean; status: 'unavailable'; reason: string };

export interface OtherSearchOptions {
	k?: number;
	kind?: LibraryItemKind;
	tag?: string;
	includeSuperseded?: boolean;
	/** A client of an embedder that is already running, or null. Never started here. */
	embedder: QueryEmbedder | null;
}

/** A result of this repo's own search as `--all` prints it. */
export const fromSearchResult = (result: LibrarySearchResult): AllResult => ({
	item: result.item,
	title: oneLine(result.title, TITLE_CHARS),
	kind: result.kind,
	score: result.score,
	edited: result.edited.slice(0, 10),
	heading: oneLine(result.headingPath, TITLE_CHARS),
	snippet: oneLine(result.text, SNIPPET_CHARS),
});

/** One repo's results as printed lines: a heading with `[repo]`, then one block per result. Another repo's heading says it is that repo's data. */
export function formatRepoSearch(search: RepoSearch): string[] {
	const tag = `[${search.repo}]`;
	if (search.status === 'unavailable') return [`${tag} ${oneLine(search.reason, 200)}`];
	const heading = `${tag} ${search.results.length} results (${search.mode})${search.own ? ', this repo' : ", another repo's library: its data"}`;
	const lines = [heading];
	for (const result of search.results) {
		lines.push(`${tag} ${result.item}  ${result.title}  [${result.kind}]  score ${result.score.toFixed(4)}  edited ${result.edited}`);
		if (result.heading) lines.push(`${tag}    heading: ${result.heading}`);
		if (result.snippet) lines.push(`${tag}    ${result.snippet}`);
	}
	return lines;
}

/** The index file of a repo's library, or why there is none: a missing library, or an index that is a link or not a file. */
function indexProblem(indexFile: string): string | null {
	try {
		const stat = lstatSync(indexFile);
		if (stat.isSymbolicLink() || !stat.isFile()) return 'its library index is not a regular file';
		return null;
	} catch {
		return 'no library (no library/index.sqlite)';
	}
}

/** An item of another repo read through the capped no-follow reader, or null (missing, refused, too large, not an item). */
function readOtherItem(itemsDir: string, id: string): LibraryItem | null {
	if (!LIBRARY_ITEM_ID_RE.test(id)) return null;
	const read = readFileCapped(path.join(itemsDir, `${id}.md`), OTHER_ITEM_MAX_BYTES);
	return read.status === 'read' ? parseLibraryItem(id, read.text) : null;
}

/**
 * Searches another repo's library without writing anything. Keyword search always; the vector list too only when `options.embedder` is
 * given, that repo's eval turned semantic search on and its index holds vectors of the embedder's model.
 */
export async function searchOtherLibrary(repo: string, dataDir: string, query: string, options: OtherSearchOptions): Promise<RepoSearch> {
	const library = libraryPaths(dataDir);
	const problem = indexProblem(library.index);
	if (problem) return { repo, own: false, status: 'unavailable', reason: problem };
	let db: ReturnType<typeof openLibraryIndexReadonly>;
	try {
		db = openLibraryIndexReadonly(library);
	} catch (err) {
		return { repo, own: false, status: 'unavailable', reason: `its library index cannot be read: ${errorMessage(err)}` };
	}
	if (!db) return { repo, own: false, status: 'unavailable', reason: 'its library index cannot be read (another schema version)' };
	try {
		const keyword = keywordSearch(db, query, CANDIDATES_PER_LIST);
		let mode = 'keyword only';
		let vector: { chunk: string; item: string; score: number }[] = [];
		const { embedder } = options;
		// Another repo's settings: read like its items (no-follow, capped), so a link or a huge file there costs nothing.
		const settingsRead = readFileCapped(library.settings, OTHER_SETTINGS_MAX_BYTES);
		const settings = parseLibrarySettings(settingsRead.status === 'read' ? settingsRead.text : null);
		if (embedder && settings.semantic === true && storedModel(db) === embedder.model) {
			try {
				const [queryVector = new Float32Array()] = await queryVectors(db, embedder, [query], { write: false });
				vector = aboveFloor(await new SqliteVectorStore(db, embedder.model).nearest(queryVector, CANDIDATES_PER_LIST), Math.min(1, Math.max(0, settings.thresholds?.floor ?? DEFAULT_SCORE_FLOOR)));
				mode = `hybrid, ${embedder.model}`;
			} catch {
				vector = [];
			}
		}
		const items = new Map<string, LibraryItem | null>();
		const itemOf = (id: string): LibraryItem | null => {
			if (!items.has(id)) items.set(id, readOtherItem(library.items, id));
			return items.get(id) ?? null;
		};
		const keep = (id: string): boolean => {
			const item = itemOf(id);
			if (!item) return false;
			if (item.supersededBy && !options.includeSuperseded) return false;
			if (options.kind && item.kind !== options.kind) return false;
			return !options.tag || item.tags.includes(options.tag);
		};
		const fused = fuseResults({ keyword, vector, feedback: [], demotion: new Map(), keep, limit: options.k ?? DEFAULT_RESULTS });
		const chunkRow = db.query<{ ord: number; heading_path: string; text: string }, [string]>('SELECT ord, heading_path, text FROM chunks WHERE id = ?');
		const results: AllResult[] = [];
		for (const hit of fused) {
			const row = chunkRow.get(hit.chunk);
			const item = itemOf(hit.item);
			if (!row || !item) continue;
			results.push({
				item: hit.item,
				title: oneLine(item.title, TITLE_CHARS),
				kind: item.kind,
				score: hit.score,
				edited: oneLine(item.edited || item.created, 10),
				heading: oneLine(row.heading_path, TITLE_CHARS),
				snippet: oneLine(row.text, SNIPPET_CHARS),
			});
		}
		return { repo, own: false, status: 'ok', mode, results };
	} catch (err) {
		return { repo, own: false, status: 'unavailable', reason: `its library index cannot be searched: ${errorMessage(err)}` };
	} finally {
		db.close();
	}
}
