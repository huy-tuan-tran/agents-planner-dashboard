// The Archived list, read whole (in chunks) once the section is opened, from GET /api/archive (the page's refresh carries only an archived count), and one archived card by id
// for a deep link to an old card. specs/core/data-lifecycle.md, "The archive".
import { url } from '../lib/base.ts';
import { errorMessage } from '../lib/format.ts';
import { pageQueryOf } from '../lib/page-ref.ts';
import type { InboxItem } from '../lib/types.ts';

/** Cards per request while the whole archive loads; the user never sees a page. */
export const ARCHIVE_CHUNK = 500;

/** The Archived section is collapsed until the user opens it; nothing is fetched while it is closed. */
export const archiveFold = $state({ open: false });

interface ArchivePageReply {
	total: number;
	items: InboxItem[];
	error?: string;
}

/** One page's Archived list: every card (newest first), how many match in all, and the text they were searched with. */
export class ArchiveList {
	items = $state<InboxItem[]>([]);
	total = $state(0);
	query = $state('');
	loading = $state(false);
	error = $state('');
	/** The archived count the list was last loaded at: a different one from the snapshot reloads it. */
	private loadedAt = -1;
	private generation = 0;
	readonly page: string;

	constructor(page: string) {
		this.page = page;
	}

	private async fetchPage(offset: number, limit: number): Promise<ArchivePageReply> {
		const text = this.query.trim() ? `&q=${encodeURIComponent(this.query.trim())}` : '';
		const res = await fetch(url(`/api/archive?${pageQueryOf(this.page)}&offset=${offset}&limit=${limit}${text}`));
		const data: ArchivePageReply = await res.json().catch(() => ({ total: 0, items: [] }));
		if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
		return data;
	}

	/** Loads the whole archive (newest first), in chunks behind the scenes, when the snapshot's archived count or the search changed. */
	async sync(archivedCount: number, force = false): Promise<void> {
		if (!force && this.loadedAt === archivedCount) return;
		this.loadedAt = archivedCount;
		const generation = ++this.generation;
		this.loading = true;
		try {
			const items: InboxItem[] = [];
			let total = 0;
			do {
				const data = await this.fetchPage(items.length, ARCHIVE_CHUNK);
				if (generation !== this.generation) return;
				total = data.total;
				items.push(...data.items);
				if (data.items.length === 0) break;
			} while (items.length < total);
			this.items = items;
			this.total = total;
			this.error = '';
		} catch (err) {
			if (generation === this.generation) this.error = errorMessage(err);
		} finally {
			if (generation === this.generation) this.loading = false;
		}
	}

	search(text: string): Promise<void> {
		this.query = text;
		return this.sync(this.loadedAt, true);
	}
}

const lists = new Map<string, ArchiveList>();
/** The page's Archived list, made once per page so a search and the loaded cards survive a snapshot. */
export function archiveListOf(page: string): ArchiveList {
	let found = lists.get(page);
	if (!found) {
		found = new ArchiveList(page);
		lists.set(page, found);
	}
	return found;
}

/** Archived cards fetched by id for the detail page (a link to a card older than the loaded pages). */
export const archivedById = $state<Record<string, InboxItem>>({});
const asked = new Set<string>();

export async function ensureArchivedItem(page: string, id: string): Promise<void> {
	const key = `${page}:${id}`;
	if (archivedById[id] || asked.has(key)) return;
	asked.add(key);
	try {
		const res = await fetch(url(`/api/archive?${pageQueryOf(page)}&id=${encodeURIComponent(id)}`));
		const data: { item?: InboxItem } = await res.json().catch(() => ({}));
		if (res.ok && data.item) archivedById[id] = data.item;
	} catch {
		// the detail page then says nothing was found
	}
}
