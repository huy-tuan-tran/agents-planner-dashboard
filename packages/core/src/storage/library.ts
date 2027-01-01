// The context library's files, which are the truth: everything in index.sqlite is rebuilt from them (library-index.ts).
//
//   <data folder>/library/items/<id>.md             one item: a front matter block, then the markdown body
//   <data folder>/library/items/<id>.history/       the versions an edit replaced (as docs keep theirs)
//   <data folder>/library/items/<id>.contexts.json  the chunk contexts Claude wrote, so a reindex keeps what was paid for
//   <data folder>/library/items/archive/            removed items, with their contexts and history
//   <data folder>/library/feedback.jsonl            relevance feedback, append-only, kept across reindexes
//
// The whole library/ folder is local to this machine: init.ts prints its gitignore line.

import { createHash } from 'node:crypto';
import { constants as fsConstants, appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { errorCode, withFileLock, writeFileAtomic } from './fs-safe.ts';
import { splitFrontMatter } from './front-matter.ts';
import { jsonObject, objectFields } from './json-fields.ts';
import { slugify } from './pending-core.ts';

export const LIBRARY_ITEM_KINDS = ['note', 'link', 'doc'] as const;
export type LibraryItemKind = (typeof LIBRARY_ITEM_KINDS)[number];

export const LIBRARY_ITEM_ID_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;
export const LIBRARY_LIMITS = { bodyBytes: 512 * 1024, chunksPerItem: 400, contextChars: 600, titleChars: 200 } as const;
/** An item's `source` when its text was read from a web page (`link --fetch`): marked [web] wherever it is shown. */
export const LIBRARY_SOURCE_WEB = 'web';

/** One library item: its front matter fields and its markdown body. */
export interface LibraryItem {
	id: string;
	kind: LibraryItemKind;
	title: string;
	summary: string;
	tags: string[];
	url: string;
	plans: string[];
	/** Where the text came from: `doc:<plan>:<doc>`, `web`, or empty for an agent's own text. */
	source: string;
	/** The version hash of the copied doc, for an item made with `--from-doc`. */
	sourceHash: string;
	related: string[];
	supersededBy: string;
	supersededAt: string;
	created: string;
	edited: string;
	session: string;
	trace: string;
	body: string;
}

/** The fields a new item is built from: everything optional but the kind, the title and the body. */
export type LibraryItemFields = Pick<LibraryItem, 'id' | 'kind' | 'title' | 'body'> & Partial<Omit<LibraryItem, 'id' | 'kind' | 'title' | 'body'>>;

export interface LibraryPaths {
	root: string;
	items: string;
	archive: string;
	feedback: string;
	index: string;
	settings: string;
}

export function libraryPaths(dataFolder: string): LibraryPaths {
	const root = path.join(dataFolder, 'library');
	const items = path.join(root, 'items');
	return { root, items, archive: path.join(items, 'archive'), feedback: path.join(root, 'feedback.jsonl'), index: path.join(root, 'index.sqlite'), settings: path.join(root, 'settings.json') };
}

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

const oneLine = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();
const listOf = (value: string | undefined): string[] => (value ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
const uniqueList = (values: readonly string[] | undefined): string[] => [...new Set((values ?? []).map(oneLine).filter((value) => value && !value.includes(',')))];
const isItemKind = (value: unknown): value is LibraryItemKind => LIBRARY_ITEM_KINDS.some((kind) => kind === value);

/** `<yyyymmdd>-<slug of the title>`, with `-2`, `-3`... when that id is already taken (in items/ or archive/). */
export function makeLibraryItemId(paths: LibraryPaths, title: string, now: Date = new Date()): string {
	const base = `${now.toISOString().slice(0, 10).replaceAll('-', '')}-${slugify(title) || 'item'}`;
	const taken = (id: string) => [paths.items, paths.archive].some((dir) => existsSync(path.join(dir, `${id}.md`)));
	for (let n = 1; ; n += 1) {
		const id = n === 1 ? base : `${base}-${n}`;
		if (!taken(id)) return id;
	}
}

/** The item's file text. Throws on a bad id, kind, title or body, and on a title or body over its limit. */
export function buildLibraryItem(fields: LibraryItemFields): string {
	if (!LIBRARY_ITEM_ID_RE.test(fields.id)) throw new Error(`bad item id "${fields.id}"`);
	if (!isItemKind(fields.kind)) throw new Error(`kind must be one of ${LIBRARY_ITEM_KINDS.join(', ')}`);
	const title = oneLine(fields.title);
	if (!title) throw new Error('title is required');
	if (title.length > LIBRARY_LIMITS.titleChars) throw new Error(`the title is longer than ${LIBRARY_LIMITS.titleChars} characters`);
	const body = String(fields.body ?? '').trim();
	if (!body) throw new Error('the body is empty');
	if (Buffer.byteLength(body) > LIBRARY_LIMITS.bodyBytes) throw new Error(`the body is larger than ${LIBRARY_LIMITS.bodyBytes / 1024} KB`);
	const lines: [string, string][] = [
		['id', fields.id],
		['kind', fields.kind],
		['title', title],
		['summary', oneLine(fields.summary)],
		['tags', uniqueList(fields.tags).join(',')],
		['url', oneLine(fields.url)],
		['plans', uniqueList(fields.plans).join(',')],
		['source', oneLine(fields.source)],
		['source_hash', oneLine(fields.sourceHash)],
		['related', uniqueList(fields.related).join(',')],
		['superseded_by', oneLine(fields.supersededBy)],
		['superseded_at', oneLine(fields.supersededAt)],
		['created', oneLine(fields.created) || new Date().toISOString()],
		['edited', oneLine(fields.edited)],
		['session', oneLine(fields.session)],
		['trace', oneLine(fields.trace)],
	];
	const block = lines.filter(([key, value]) => value || key === 'summary').map(([key, value]) => `${key}: ${value}`).join('\n');
	return `---\n${block}\n---\n\n${body}\n`;
}

/** An item file's text -> the item, or null when it is not one (no front matter, a bad kind, no title, an id other than the file's). */
export function parseLibraryItem(id: string, raw: string): LibraryItem | null {
	const parts = splitFrontMatter(raw);
	if (!parts) return null;
	const { fields, body } = parts;
	if (!isItemKind(fields.kind) || !fields.title || (fields.id && fields.id !== id)) return null;
	return {
		id,
		kind: fields.kind,
		title: fields.title,
		summary: fields.summary ?? '',
		tags: listOf(fields.tags),
		url: fields.url ?? '',
		plans: listOf(fields.plans),
		source: fields.source ?? '',
		sourceHash: fields.source_hash ?? '',
		related: listOf(fields.related),
		supersededBy: fields.superseded_by ?? '',
		supersededAt: fields.superseded_at ?? '',
		created: fields.created ?? '',
		edited: fields.edited ?? '',
		session: fields.session ?? '',
		trace: fields.trace ?? '',
		body,
	};
}

// Feedback is tied to this, not to the whole file: a worker adding a summary or tags, or a `related` link, must not drop what was learned.
export const itemVersion = (item: Pick<LibraryItem, 'title' | 'body'>): string => sha256(JSON.stringify([item.title, item.body]));

const itemFile = (dir: string, id: string) => path.join(dir, `${id}.md`);
export const contextsFileOf = (dir: string, id: string) => path.join(dir, `${id}.contexts.json`);
const historyDirOf = (dir: string, id: string) => path.join(dir, `${id}.history`);

/** The item with this id in items/ (or archive/ with `archived`), or null. */
export function readLibraryItem(paths: LibraryPaths, id: string, { archived = false } = {}): LibraryItem | null {
	if (!LIBRARY_ITEM_ID_RE.test(id)) return null;
	try {
		return parseLibraryItem(id, readFileSync(itemFile(archived ? paths.archive : paths.items, id), 'utf8'));
	} catch (err) {
		if (errorCode(err) === 'ENOENT') return null;
		throw err;
	}
}

/** Writes a new item; never replaces one. -> the file written */
export function writeNewLibraryItem(paths: LibraryPaths, fields: LibraryItemFields): string {
	const text = buildLibraryItem(fields);
	mkdirSync(paths.items, { recursive: true });
	if (existsSync(itemFile(paths.archive, fields.id))) throw new Error(`${fields.id} is an archived item (restore it instead)`);
	const target = itemFile(paths.items, fields.id);
	writeFileSync(target, text, { flag: 'wx' });
	return target;
}

/** Replaces an existing item, keeping the old file as <id>.history/<timestamp>.md first. -> the history file */
export function updateLibraryItem(paths: LibraryPaths, fields: LibraryItemFields): string {
	const target = itemFile(paths.items, fields.id);
	if (!existsSync(target)) throw new Error(`no item ${fields.id}`);
	const text = buildLibraryItem(fields);
	const kept = keepItemVersion(paths.items, fields.id);
	writeFileAtomic(target, text);
	return kept;
}

function keepItemVersion(dir: string, id: string): string {
	const history = historyDirOf(dir, id);
	mkdirSync(history, { recursive: true });
	const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
	for (let n = 0; ; n += 1) {
		const file = path.join(history, `${stamp}${n ? `-${n}` : ''}.md`);
		try {
			copyFileSync(itemFile(dir, id), file, fsConstants.COPYFILE_EXCL);
			return file;
		} catch (err) {
			if (errorCode(err) !== 'EEXIST' || n > 20) throw err;
		}
	}
}

/** The versions an edit replaced, oldest first. */
export function itemVersionsOf(paths: LibraryPaths, id: string): string[] {
	try {
		return readdirSync(historyDirOf(paths.items, id)).sort();
	} catch {
		return [];
	}
}

/** Moves an item with its contexts and history between items/ and archive/; never replaces anything there. */
function moveItem(fromDir: string, toDir: string, id: string): void {
	const companions = [itemFile, contextsFileOf, historyDirOf].map((place) => [place(fromDir, id), place(toDir, id)] as const);
	if (!existsSync(itemFile(fromDir, id))) throw new Error(`no item ${id}`);
	if (companions.some(([, to]) => existsSync(to))) throw new Error(`${id} already exists in ${path.basename(toDir)}/`);
	mkdirSync(toDir, { recursive: true });
	for (const [from, to] of companions) if (existsSync(from)) renameSync(from, to);
}

export const archiveLibraryItem = (paths: LibraryPaths, id: string): void => moveItem(paths.items, paths.archive, id);
export const restoreLibraryItem = (paths: LibraryPaths, id: string): void => moveItem(paths.archive, paths.items, id);

/** One item file as a folder scan sees it: its id and a signature (size and mtime) that changes with any edit, a hand edit included. */
export interface ItemFileEntry {
	id: string;
	file: string;
	signature: string;
}

const signatureOf = (file: string): string | null => {
	const info = lstatSync(file, { throwIfNoEntry: false });
	return info?.isFile() ? `${info.size}:${info.mtimeMs}` : null;
};

/** Every item file in items/ (archive/ and the companions are skipped), sorted by id. Each signature also covers the item's contexts file. */
export function listItemFiles(paths: LibraryPaths): ItemFileEntry[] {
	let names: string[];
	try {
		names = readdirSync(paths.items).sort();
	} catch (err) {
		if (errorCode(err) === 'ENOENT') return [];
		throw err;
	}
	const entries: ItemFileEntry[] = [];
	for (const name of names) {
		if (!name.endsWith('.md')) continue;
		const id = name.slice(0, -3);
		if (!LIBRARY_ITEM_ID_RE.test(id)) continue;
		const file = path.join(paths.items, name);
		const signature = signatureOf(file);
		if (signature) entries.push({ id, file, signature: `${signature}|${signatureOf(contextsFileOf(paths.items, id)) ?? '-'}` });
	}
	return entries;
}

// ---- chunk contexts ----

/** What a chunk's context is keyed by: it describes the chunk within the whole document, so all four go in. */
export interface ContextKeyParts {
	title: string;
	summary: string;
	headingPath: string;
	text: string;
}

export const contextKey = ({ title, summary, headingPath, text }: ContextKeyParts): string => sha256(JSON.stringify([title, summary, headingPath, text]));

/** One stored context: the text Claude wrote, and when. */
export interface StoredContext {
	context: string;
	at: string;
}

export type ContextsFile = Record<string, StoredContext>;

/** A context as it is stored: one line, at most 600 characters. */
export const capContext = (text: string): string => oneLine(text).slice(0, LIBRARY_LIMITS.contextChars);

/** The item's stored contexts by key ({} when it has none, or the file is not readable JSON). */
export function readContexts(paths: LibraryPaths, id: string): ContextsFile {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(contextsFileOf(paths.items, id), 'utf8'));
	} catch {
		return {};
	}
	const contexts: ContextsFile = {};
	for (const [key, value] of Object.entries(jsonObject(objectFields(parsed)?.contexts) ?? {})) {
		const fields = objectFields(value);
		if (/^[0-9a-f]{64}$/.test(key) && typeof fields?.context === 'string' && fields.context.trim()) contexts[key] = { context: capContext(fields.context), at: typeof fields.at === 'string' ? fields.at : '' };
	}
	return contexts;
}

/**
 * Stores contexts for some chunks of an item, merged over the ones already there.
 * Keys no longer in `liveKeys` (when given) are dropped, so the file holds only contexts of the item's current chunks.
 */
export function writeContexts(paths: LibraryPaths, id: string, added: Record<string, string>, { liveKeys, now = new Date() }: { liveKeys?: ReadonlySet<string>; now?: Date } = {}): void {
	if (!existsSync(itemFile(paths.items, id))) throw new Error(`no item ${id}`);
	const merged = readContexts(paths, id);
	for (const [key, context] of Object.entries(added)) if (context.trim()) merged[key] = { context: capContext(context), at: now.toISOString() };
	const kept = Object.fromEntries(Object.entries(merged).filter(([key]) => !liveKeys || liveKeys.has(key)).sort(([a], [b]) => a.localeCompare(b)));
	writeFileAtomic(contextsFileOf(paths.items, id), `${JSON.stringify({ version: 1, contexts: kept }, null, 2)}\n`);
}

/** The context a chunk has until Claude writes a better one: "title › heading path", then the summary. */
export function defaultContext(item: Pick<LibraryItem, 'title' | 'summary'>, headingPath: string): string {
	const where = headingPath ? `${item.title} › ${headingPath}` : item.title;
	return capContext(item.summary ? `${where}. ${item.summary}` : where);
}

// ---- feedback ----

export type FeedbackVerdict = 'relevant' | 'partly' | 'no' | 'useful' | 'not-useful';

/** One line of feedback.jsonl: a verdict on one item for one search. */
export interface FeedbackRow {
	at: string;
	search: string;
	query: string;
	item: string;
	itemVersion: string;
	model: string;
	verdict: FeedbackVerdict;
	by: 'verifier' | 'agent';
	reason?: string;
	session: string;
	trace?: string;
}

const FEEDBACK_VERDICTS: readonly FeedbackVerdict[] = ['relevant', 'partly', 'no', 'useful', 'not-useful'];

/**
 * The lock every write of feedback.jsonl holds: an append and `feedback --clear`'s rewrite (clearItemFeedback) must not interleave, or the
 * rewrite, made from what it read before, drops the row appended meanwhile.
 */
export const feedbackLock = (paths: LibraryPaths): string => `${paths.feedback}.lock`;

export function appendFeedback(paths: LibraryPaths, row: FeedbackRow): void {
	mkdirSync(paths.root, { recursive: true });
	withFileLock(feedbackLock(paths), () => appendFileSync(paths.feedback, `${JSON.stringify(row)}\n`));
}

/** Every well-formed feedback row, oldest first; a torn or foreign line is skipped. */
export function readFeedback(paths: LibraryPaths): FeedbackRow[] {
	let text: string;
	try {
		text = readFileSync(paths.feedback, 'utf8');
	} catch (err) {
		if (errorCode(err) === 'ENOENT') return [];
		throw err;
	}
	const rows: FeedbackRow[] = [];
	for (const line of text.split('\n')) {
		if (!line.trim()) continue;
		let fields: Record<string, unknown> | null;
		try {
			fields = jsonObject(JSON.parse(line));
		} catch {
			continue;
		}
		const text = (name: string) => (typeof fields?.[name] === 'string' ? fields[name] : '');
		const verdict = FEEDBACK_VERDICTS.find((known) => known === fields?.verdict);
		const by = fields?.by === 'verifier' || fields?.by === 'agent' ? fields.by : null;
		if (!fields || !verdict || !by || !text('item') || !text('search')) continue;
		rows.push({ at: text('at'), search: text('search'), query: text('query'), item: text('item'), itemVersion: text('itemVersion'), model: text('model'), verdict, by, ...(text('reason') ? { reason: text('reason') } : {}), session: text('session'), ...(text('trace') ? { trace: text('trace') } : {}) });
	}
	return rows;
}
