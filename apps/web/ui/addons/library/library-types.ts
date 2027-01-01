// The replies of the library routes, as apps/server/src/addons/library/routes.ts sends them (the page cannot import the server's types).

export type LibraryKind = 'note' | 'link' | 'doc';
export type LibraryItemStatus = 'ready' | 'pending' | 'failed';

export interface LibraryListEntry {
	id: string;
	kind: LibraryKind;
	/** The text was read from a web page (`link --fetch`), not written by an agent. */
	fromWeb: boolean;
	title: string;
	summary: string;
	tags: string[];
	/** http(s) only, else ''. */
	url: string;
	created: string;
	edited: string;
	status: LibraryItemStatus;
	supersededBy: string;
	related: string[];
}

export type LibraryListResponse = { library: false; notice: string } | { library: true; items: LibraryListEntry[] };

export type LibraryItemDetail = LibraryListEntry & { body: string; supersededAt: string; plans: string[] };

export type LibraryItemResponse = { library: false; notice: string } | { library: true; item: LibraryItemDetail };

export interface LibrarySearchHit {
	rank: number;
	item: string;
	chunk: string;
	score: number;
	kind: LibraryKind;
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

export type LibrarySemantic = { on: true; model: string } | { on: false; reason: string };

export type LibrarySearchResponse = { library: false; notice: string } | { library: true; notice: string; query: string; semantic: LibrarySemantic; results: LibrarySearchHit[] };
