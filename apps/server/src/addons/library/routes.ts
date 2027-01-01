// The context library, read only (specs/addons/library.md): GET /api/library (the list), GET /api/library/item?id= (one item) and
// GET /api/library/search?q=&kind=&tag= (the same hybrid search as `context.ts search`).
//
// The server never writes the library and never starts the embedder: it opens index.sqlite read-only, reads the item files, and connects
// only to an embedder that is already running (an agent's context.ts starts one). Without one, or before an eval found hybrid search
// better (library/settings.json), search is keyword only and the reply says why. It never verifies with Claude and records nothing.
// Everything here is untrusted text the page shows as text; the one link, an item's URL, is sent only when it is http(s).

import type { DashboardContext } from '../../context.ts';
import { dashboardEnv } from '../../switches.ts';
import type { ServerResponse } from 'node:http';
import type { Database } from 'bun:sqlite';
import { DEFAULT_RESULTS, OUTPUT_HEADER } from '@agent-planner/core/domain/library-search.ts';
import { connectEmbedder } from '@agent-planner/core/integrations/embedder.ts';
import { readLibrarySettings, searchLibrary, semanticOffBySettings } from '@agent-planner/core/integrations/library-search-run.ts';
import type { LibrarySearchResult } from '@agent-planner/core/integrations/library-search-run.ts';
import { LIBRARY_ITEM_ID_RE, LIBRARY_ITEM_KINDS, LIBRARY_SOURCE_WEB, libraryPaths, listItemFiles, readLibraryItem } from '@agent-planner/core/storage/library.ts';
import type { LibraryItem, LibraryItemKind, LibraryPaths } from '@agent-planner/core/storage/library.ts';
import { openLibraryIndexReadonly, pendingEmbeddings } from '@agent-planner/core/storage/library-index.ts';
import { sendJson, sendText } from '../../http.ts';

export const QUERY_MAX_CHARS = 500;
export const TAG_MAX_CHARS = 100;
export const NO_LIBRARY = 'No library yet: an agent runs context.ts setup';

export type ItemStatus = 'ready' | 'pending' | 'failed';

/** One item as the list shows it (no body). */
export interface LibraryListEntry {
	id: string;
	kind: LibraryItemKind;
	/** The text was read from a web page (`link --fetch`, source: web), not written by an agent. */
	fromWeb: boolean;
	title: string;
	summary: string;
	tags: string[];
	/** The item's URL when it is http(s), else ''. */
	url: string;
	created: string;
	/** The last-edited date, or the created date of an item never edited. */
	edited: string;
	status: ItemStatus;
	supersededBy: string;
	related: string[];
}

/** No library (no folder or no index this code can read) is `library: false`, and the page shows the empty state. */
export type LibraryListResponse = { library: false; notice: string } | { library: true; items: LibraryListEntry[] };

export type LibraryItemResponse = { library: false; notice: string } | { library: true; item: LibraryListEntry & { body: string; supersededAt: string; plans: string[] } };

export interface LibrarySearchHit {
	rank: number;
	item: string;
	chunk: string;
	score: number;
	kind: LibraryItemKind;
	/** The text was read from a web page (`link --fetch`, source: web), not written by an agent. */
	fromWeb: boolean;
	title: string;
	summary: string;
	tags: string[];
	url: string;
	edited: string;
	supersededBy: string;
	headingPath: string;
	context: string;
	text: string;
}

export type LibrarySearchResponse =
	| { library: false; notice: string }
	| { library: true; notice: string; query: string; semantic: { on: true; model: string } | { on: false; reason: string }; results: LibrarySearchHit[] };

/** The URL as the page may link it: http(s) only (checked when written too; this is the check when it is drawn). */
export function linkableUrl(raw: string): string {
	try {
		const url = new URL(raw);
		return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
	} catch {
		return '';
	}
}

const paths = (ctx: DashboardContext): LibraryPaths => libraryPaths(ctx.dataDir);

/** One item as the list and the item view send it. */
export function entryOf(item: LibraryItem, status: ItemStatus): LibraryListEntry {
	return { id: item.id, kind: item.kind, fromWeb: item.source === LIBRARY_SOURCE_WEB, title: item.title, summary: item.summary, tags: item.tags, url: linkableUrl(item.url), created: item.created, edited: item.edited || item.created, status, supersededBy: item.supersededBy, related: item.related };
}

/**
 * Each indexed item's status, as `context.ts list` gives it: failed, pending (the worker or the embedding has not reached it), or ready.
 * An item file the index does not know yet (written since the CLI last ran) is pending.
 */
function statuses(db: Database): Map<string, ItemStatus> {
	const unembedded = new Set(pendingEmbeddings(db));
	const rows = db.query<{ id: string; status: string }, []>('SELECT id, status FROM items').all();
	return new Map(rows.map((row) => [row.id, row.status === 'failed' ? 'failed' : row.status === 'pending' || unembedded.has(row.id) ? 'pending' : 'ready']));
}

/** Runs `work` with the index open read-only and closes it after, or answers the empty state when there is no index. */
async function withIndex(ctx: DashboardContext, res: ServerResponse, work: (db: Database, library: LibraryPaths) => void | Promise<void>): Promise<void> {
	const library = paths(ctx);
	// An index that cannot be opened (not a missing one) throws: server.ts answers 500 without echoing why.
	const db = openLibraryIndexReadonly(library);
	if (!db) return sendJson(res, 200, { library: false, notice: NO_LIBRARY } satisfies LibraryListResponse);
	try {
		await work(db, library);
	} finally {
		db.close();
	}
}

/** GET /api/library: every item (removed ones are in items/archive/ and not listed), newest edit first. */
export function handleLibraryList(ctx: DashboardContext, res: ServerResponse): Promise<void> {
	return withIndex(ctx, res, (db, library) => {
		const status = statuses(db);
		const items = listItemFiles(library)
			.flatMap((entry) => readLibraryItem(library, entry.id) ?? [])
			.map((item) => entryOf(item, status.get(item.id) ?? 'pending'))
			.sort((a, b) => b.edited.localeCompare(a.edited) || a.id.localeCompare(b.id));
		return sendJson(res, 200, { library: true, items } satisfies LibraryListResponse);
	});
}

/** GET /api/library/item?id=<id>: one item with its body, found only by its pattern-checked id. */
export async function handleLibraryItem(ctx: DashboardContext, res: ServerResponse, url: URL): Promise<void> {
	const id = url.searchParams.get('id') ?? '';
	if (!LIBRARY_ITEM_ID_RE.test(id)) return sendText(res, 400, 'Bad item id');
	return withIndex(ctx, res, (db, library) => {
		const item = readLibraryItem(library, id);
		if (!item) return sendText(res, 404, 'No such item');
		const entry = entryOf(item, statuses(db).get(id) ?? 'pending');
		return sendJson(res, 200, { library: true, item: { ...entry, body: item.body, supersededAt: item.supersededAt, plans: item.plans } } satisfies LibraryItemResponse);
	});
}

/** One search result as the page gets it: the item's URL only when it is http(s), and whether the text came from the web. */
export function searchHitOf(result: LibrarySearchResult): LibrarySearchHit {
	return {
		rank: result.rank,
		item: result.item,
		chunk: result.chunk,
		score: result.score,
		kind: result.kind,
		fromWeb: result.source === LIBRARY_SOURCE_WEB,
		title: result.title,
		summary: result.summary,
		tags: result.tags,
		url: linkableUrl(result.url),
		edited: result.edited,
		supersededBy: result.supersededBy,
		headingPath: result.headingPath,
		context: result.context,
		text: result.text,
	};
}

/** The query and filters of a search request, checked. -> or the reason it is refused */
export function searchRequestOf(url: URL): { query: string; kind?: LibraryItemKind; tag?: string } | string {
	const query = (url.searchParams.get('q') ?? '').trim();
	if (!query) return 'q is required';
	if (query.length > QUERY_MAX_CHARS) return `q is longer than ${QUERY_MAX_CHARS} characters`;
	const kindArg = url.searchParams.get('kind') ?? '';
	const kind = LIBRARY_ITEM_KINDS.find((known) => known === kindArg);
	if (kindArg && !kind) return `kind is one of ${LIBRARY_ITEM_KINDS.join(', ')}`;
	const tag = (url.searchParams.get('tag') ?? '').trim();
	if (tag.length > TAG_MAX_CHARS) return `tag is longer than ${TAG_MAX_CHARS} characters`;
	return { query, ...(kind ? { kind } : {}), ...(tag ? { tag } : {}) };
}

/**
 * GET /api/library/search?q=&kind=&tag=: semantic only when the last eval turned it on and an embedder is already running; never
 * verified, nothing written (no query cache, no searches log, no feedback).
 */
export async function handleLibrarySearch(ctx: DashboardContext, res: ServerResponse, url: URL): Promise<void> {
	const request = searchRequestOf(url);
	if (typeof request === 'string') return sendText(res, 400, request);
	return withIndex(ctx, res, async (db, library) => {
		const offBySettings = semanticOffBySettings(readLibrarySettings(library));
		const connection = offBySettings ? null : await connectEmbedder({ env: dashboardEnv(ctx) });
		const embedder = connection?.ok ? connection.client : null;
		const semanticOff = offBySettings ?? (connection && !connection.ok ? connection.reason : '');
		const outcome = await searchLibrary(
			{ db, paths: library, embedder, semanticOff, write: false },
			{ query: request.query, k: DEFAULT_RESULTS, filters: { ...(request.kind ? { kind: request.kind } : {}), ...(request.tag ? { tag: request.tag } : {}) }, useFeedback: process.env.DASHBOARD_LIBRARY_FEEDBACK === 'on' },
		);
		const results = outcome.results.map(searchHitOf);
		return sendJson(res, 200, { library: true, notice: OUTPUT_HEADER, query: request.query, semantic: outcome.semantic, results } satisfies LibrarySearchResponse);
	});
}
