// What the library page keeps: the list (GET /api/library), the last search (GET /api/library/search) and the open item
// (GET /api/library/item). Each is null until its first answer; a failed request keeps what was on screen and sets its error.

import type { LibraryItemDetail, LibraryItemResponse, LibraryListResponse, LibrarySearchResponse } from './library-types.ts';
import { searchPath } from './library-view.ts';
import type { ListFilter } from './library-view.ts';
import { url } from '../../lib/base.ts';

class LibraryState {
	list = $state.raw<LibraryListResponse | null>(null);
	listError = $state('');
	search = $state.raw<LibrarySearchResponse | null>(null);
	searching = $state(false);
	searchError = $state('');
	item = $state.raw<LibraryItemDetail | null>(null);
	itemError = $state('');
}

export const library = new LibraryState();

async function getJson<T>(path: string): Promise<T> {
	const res = await fetch(path);
	if (!res.ok) throw new Error(res.status === 404 ? 'not found' : `the server answered ${res.status}`);
	return res.json();
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : 'the request failed');

export async function loadLibraryList(): Promise<void> {
	try {
		library.list = await getJson<LibraryListResponse>(url('/api/library'));
		library.listError = '';
	} catch (err) {
		library.listError = reason(err);
	}
}

// Only the newest search may fill the results: an older, slower answer arriving later is dropped.
let searchTurn = 0;

export async function runLibrarySearch(query: string, filter: ListFilter): Promise<void> {
	const turn = (searchTurn += 1);
	library.searching = true;
	try {
		const reply = await getJson<LibrarySearchResponse>(searchPath(query, filter));
		if (turn !== searchTurn) return;
		library.search = reply;
		library.searchError = '';
	} catch (err) {
		if (turn === searchTurn) library.searchError = reason(err);
	} finally {
		if (turn === searchTurn) library.searching = false;
	}
}

let itemTurn = 0;

export async function loadLibraryItem(id: string): Promise<void> {
	const turn = (itemTurn += 1);
	library.item = null;
	library.itemError = '';
	try {
		const reply = await getJson<LibraryItemResponse>(url(`/api/library/item?id=${encodeURIComponent(id)}`));
		if (turn !== itemTurn) return;
		if (reply.library) library.item = reply.item;
		else library.itemError = reply.notice;
	} catch (err) {
		if (turn === itemTurn) library.itemError = reason(err);
	}
}
