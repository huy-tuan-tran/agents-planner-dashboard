// What the library page shows, worked out without the DOM: the one link an item may have, the list's filters and tags, the search
// request, the line that says how a search ran, and which item the address names.

import type { LibraryItemStatus, LibraryKind, LibraryListEntry, LibrarySemantic } from './library-types.ts';
import { url } from '../../lib/base.ts';

export const LIBRARY_KINDS: readonly LibraryKind[] = ['note', 'link', 'doc'];
export const KIND_LABELS: Record<LibraryKind, string> = { note: 'Note', link: 'Link', doc: 'Doc' };
export const SECTION_LATEST = 5;
// The same pattern the server checks (LIBRARY_ITEM_ID_RE in packages/core/src/storage/library.ts).
const ITEM_ID_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;

/** The href of an item's URL, checked again when drawn: http(s) only, else null (the URL is then shown as text, never linked). */
export function linkHref(url: string): string | null {
	if (!url) return null;
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
	} catch {
		return null;
	}
}

export interface ListFilter {
	kind: LibraryKind | '';
	tag: string;
}

export const filterEntries = (items: readonly LibraryListEntry[], { kind, tag }: ListFilter): LibraryListEntry[] => items.filter((item) => (!kind || item.kind === kind) && (!tag || item.tags.includes(tag)));

/** Every tag in use, sorted, for the tag filter. */
export const allTags = (items: readonly LibraryListEntry[]): string[] => [...new Set(items.flatMap((item) => item.tags))].sort((a, b) => a.localeCompare(b));

/** The newest items for the section on the plans page (the list already comes newest first). */
export const latestEntries = (items: readonly LibraryListEntry[], count = SECTION_LATEST): LibraryListEntry[] => items.filter((item) => !item.supersededBy).slice(0, count);

/** The date part of an ISO time, or '' for none. */
export const dayOf = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '');

export const kindOf = (value: string): LibraryKind | '' => LIBRARY_KINDS.find((kind) => kind === value) ?? '';

export function searchPath(query: string, { kind, tag }: ListFilter): string {
	const params = new URLSearchParams({ q: query.trim() });
	if (kind) params.set('kind', kind);
	if (tag) params.set('tag', tag);
	return url(`/api/library/search?${params}`);
}

/** How a search ran, in one line: hybrid with the model, or keyword only and why. */
export const semanticLine = (semantic: LibrarySemantic): string => (semantic.on ? `Hybrid search (keywords and meaning, ${semantic.model})` : `Keyword search only: ${semantic.reason}`);

export const statusLabel = (status: LibraryItemStatus): string => (status === 'ready' ? '' : status === 'pending' ? 'Pending' : 'Failed');

/** The mark on an item whose text was read from a web page (source: web), so it reads as an outside source; '' for any other. */
export const sourceLabel = (fromWeb: boolean): string => (fromWeb ? 'From the web' : '');

/**
 * What the address asks the page for: one item (`/library?item=<id>`), or the list, searched when it has `q` and filtered by `kind` and
 * `tag`. The search form is a plain GET form to /library, so the browser's back button walks through searches and items.
 */
export interface PageRequest {
	item: string | null;
	query: string;
	filter: ListFilter;
}

export function pageRequest(search: string): PageRequest {
	const params = new URLSearchParams(search);
	const id = params.get('item') ?? '';
	return { item: ITEM_ID_RE.test(id) ? id : null, query: (params.get('q') ?? '').trim(), filter: { kind: kindOf(params.get('kind') ?? ''), tag: (params.get('tag') ?? '').trim() } };
}

export const itemHref = (id: string): string => url(`/library?item=${encodeURIComponent(id)}`);
