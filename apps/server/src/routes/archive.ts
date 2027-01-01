// GET /api/archive?plan=<id>|project=<id>[&q=<text>][&offset=<n>][&limit=<n>] and GET /api/archive?plan=<id>&id=<item id>: the Archived list, read only.
// The page's refresh carries only an archived count (the archive index); this route reads the index and then only the page of cards asked for,
// newest first, and `q` filters over the index's id, title, kind, task, trace and outcome (specs/core/data-lifecycle.md, "The archive").
// The request names a page and an item id, never a path: the page is looked up among this server's runtimes, an id must match the item id pattern,
// and an archive path is built only from an index entry's validated month and id (storage/archive-index.ts). It sends nothing to any session.

import { ITEM_ID_RE } from '@agent-planner/core/storage/pending-core.ts';
import { projectRuntimeOf } from '../shared-view.ts';
import type { DashboardContext } from '../context.ts';
import { pageFromQuery, unknownPage } from '../page-ref.ts';
import type { ArchiveEntry } from '@agent-planner/core/types/review-items.ts';
import type { PayloadItem, PlanRuntime } from '../types.ts';

const PAGE_DEFAULT = 50;
/** The most cards one request returns: the page asks for the whole archive in chunks of this size. */
const PAGE_MAX = 500;
/** How far into the list a request may reach (a sane bound, far above any archive). */
const REACH_MAX = 1_000_000;

const numberOf = (value: string | null, fallback: number): number => {
	const parsed = Number(value);
	return value !== null && Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
};

/** The runtimes whose archive a page lists: its own, then (for a plan) its project's and the global folder's, the last two marked shared. */
function archiveOwners(page: PlanRuntime): { runtime: PlanRuntime; shared: boolean }[] {
	const owners = [{ runtime: page, shared: false }];
	if (page.global || page.project) return owners;
	const project = projectRuntimeOf(page);
	if (project) owners.push({ runtime: project, shared: true });
	const global = page.ctx.live.global;
	if (global) owners.push({ runtime: global, shared: true });
	return owners;
}

export type ArchiveReply = { status: number; body: { total: number; items: PayloadItem[] } | { item: PayloadItem } | { error: string } };

export function archiveReply(ctx: DashboardContext, query: URLSearchParams): ArchiveReply {
	const page = pageFromQuery(ctx, query);
	if (!page) return { status: 404, body: { error: unknownPage({ plan: query.get('plan'), project: query.get('project') }) } };
	const owners = archiveOwners(page);
	const id = query.get('id');
	if (id !== null) {
		if (!ITEM_ID_RE.test(id)) return { status: 400, body: { error: 'invalid item id' } };
		for (const { runtime, shared } of owners) {
			const found = runtime.pendingStore.readItem(id);
			if (found?.status === 'done') return { status: 200, body: { item: { ...found, movedAt: null, ...(shared ? { shared: true as const } : {}) } } };
		}
		return { status: 404, body: { error: 'no such archived item' } };
	}
	const offset = Math.min(REACH_MAX, numberOf(query.get('offset'), 0));
	const limit = Math.min(PAGE_MAX, Math.max(1, numberOf(query.get('limit'), PAGE_DEFAULT)));
	const text = (query.get('q') ?? '').slice(0, 200);
	// Merge the owners' matching index entries newest first, cut the page, and read only that page's card files.
	const entries: { entry: ArchiveEntry; runtime: PlanRuntime; shared: boolean }[] = [];
	for (const { runtime, shared } of owners) for (const entry of runtime.pendingStore.archiveMatches(text)) entries.push({ entry, runtime, shared });
	const stamp = (entry: ArchiveEntry): number => Date.parse(entry.archivedAt) || 0;
	entries.sort((a, b) => stamp(b.entry) - stamp(a.entry));
	const merged: PayloadItem[] = [];
	for (const { entry, runtime, shared } of entries.slice(offset, offset + limit)) {
		const [item] = runtime.pendingStore.archiveCards([entry]);
		if (item) merged.push(shared ? { ...item, shared: true as const } : item);
	}
	return { status: 200, body: { total: entries.length, items: merged } };
}
