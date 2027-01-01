// The archive of review items (done/): one card per file in done/YYYY-MM/<id>.md and one index line per card in done/index.jsonl, so a
// refresh reads the index (and only the page of cards it shows), never every card. specs/core/data-lifecycle.md, "The archive".
//
// - A lookup by id goes through the index; a card still in the old flat place (done/<id>.md) and a card the index misses are found too, so
//   no link breaks while the folder is being migrated or when the index is stale.
// - The index is a cache of the cards: `rebuildIndex` writes it again from them. An id and a month are validated before they become a path.
// - Nothing here overwrites a card or deletes one: `migrateFlatArchive` moves with link + unlink and refuses to replace a different file.

import { appendFileSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { ArchiveEntry, ReviewItem } from '../types/review-items.ts';
import { errorCode, writeFileAtomic } from './fs-safe.ts';
import { ITEM_ID_RE, ITEM_MAX_BYTES, parseItem } from './pending-core.ts';

export const ARCHIVE_INDEX_FILE = 'index.jsonl';
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export type { ArchiveEntry };

export const isMonth = (value: unknown): value is string => typeof value === 'string' && MONTH_RE.test(value);
/** The YYYY-MM of an ISO time (UTC), or '' when it is not a time. */
export const monthOfTime = (iso: string): string => {
	const month = iso.slice(0, 7);
	return MONTH_RE.test(month) && Number.isFinite(Date.parse(iso)) ? month : '';
};

/** done/<month>/<id>.md for a valid id and month, else null: the only way an archive path is built from a name. */
export function monthCardPath(doneDir: string, month: string, id: string): string | null {
	return isMonth(month) && ITEM_ID_RE.test(id) ? path.join(doneDir, month, `${id}.md`) : null;
}

const indexPath = (doneDir: string): string => path.join(doneDir, ARCHIVE_INDEX_FILE);

function parseEntry(line: string): (ArchiveEntry & { removed?: boolean }) | null {
	let raw: unknown;
	try {
		raw = JSON.parse(line);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== 'object') return null;
	const rec = raw as Record<string, unknown>;
	const id = rec.id;
	if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return null;
	if (rec.removed === true) return { id, title: '', kind: '', archivedAt: '', trace: '', task: '', outcome: '', scope: '', month: '', removed: true };
	const month = rec.month;
	if (!isMonth(month)) return null;
	const text = (key: string): string => (typeof rec[key] === 'string' ? (rec[key] as string) : '');
	return { id, title: text('title'), kind: text('kind'), archivedAt: text('archivedAt'), trace: text('trace'), task: text('task'), outcome: text('outcome'), scope: text('scope'), month };
}

// The parsed index by folder, reused while the file's size and mtime are unchanged.
const indexCache = new Map<string, { signature: string; entries: ArchiveEntry[] }>();

/** The live entries, newest archived first (a later line for an id replaces an earlier one; a `removed` line drops it). */
export function readArchiveIndex(doneDir: string): ArchiveEntry[] {
	const file = indexPath(doneDir);
	const info = statSync(file, { throwIfNoEntry: false });
	if (!info) return [];
	const signature = `${info.size}:${info.mtimeMs}`;
	const cached = indexCache.get(file);
	if (cached?.signature === signature) return cached.entries;
	const byId = new Map<string, ArchiveEntry>();
	for (const line of readFileSync(file, 'utf8').split('\n')) {
		if (!line.trim()) continue;
		const entry = parseEntry(line);
		if (!entry) continue;
		if (entry.removed) byId.delete(entry.id);
		else byId.set(entry.id, entry);
	}
	const entries = [...byId.values()].sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : a.archivedAt > b.archivedAt ? -1 : a.id < b.id ? 1 : -1));
	indexCache.set(file, { signature, entries });
	return entries;
}

export const entryOf = (item: ReviewItem, scope: string, archivedAt: string): ArchiveEntry => ({
	id: item.id,
	title: item.title,
	kind: item.kind,
	archivedAt,
	trace: item.trace,
	task: item.task,
	outcome: item.outcome,
	scope,
	month: monthOfTime(archivedAt) || monthOfTime(new Date().toISOString()),
});

/** Appends one line (a single small write, so two processes never interleave inside a line). */
export function appendArchiveEntry(doneDir: string, entry: ArchiveEntry | { id: string; removed: true }): void {
	mkdirSync(doneDir, { recursive: true });
	appendFileSync(indexPath(doneDir), `${JSON.stringify(entry)}\n`);
}

/** Where card `id` is: the old flat place, else the index's month, else a look in each month folder (a stale index). null when not archived. */
export function findArchivedCard(doneDir: string, id: string): string | null {
	if (!ITEM_ID_RE.test(id)) return null;
	const flat = path.join(doneDir, `${id}.md`);
	if (existsSync(flat)) return flat;
	const entry = readArchiveIndex(doneDir).find((candidate) => candidate.id === id);
	if (entry) {
		const file = monthCardPath(doneDir, entry.month, id);
		if (file && existsSync(file)) return file;
	}
	for (const month of monthFolders(doneDir)) {
		const file = path.join(doneDir, month, `${id}.md`);
		if (existsSync(file)) return file;
	}
	return null;
}

/** The YYYY-MM folders of done/, oldest first. */
export function monthFolders(doneDir: string): string[] {
	try {
		return readdirSync(doneDir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && isMonth(entry.name)).map((entry) => entry.name).sort();
	} catch {
		return [];
	}
}

/** How many cards the archive holds (a folder listing: no card is read), flat and month folders alike. */
export const countArchivedCards = (doneDir: string): number => new Set(allCards(doneDir).map((card) => card.id)).size;

/** Reads and parses one card file (null for a missing, oversized or unparsable one). */
export function readCardFile(file: string, id: string): ReviewItem | null {
	try {
		const info = lstatSync(file);
		if (!info.isFile() || info.size > ITEM_MAX_BYTES) return null;
		return parseItem(id, readFileSync(file, 'utf8'));
	} catch {
		return null;
	}
}

/** Index entries matching a case-insensitive text (id, title, kind, task, trace, outcome); every word must appear. */
export function searchEntries(entries: readonly ArchiveEntry[], query: string): ArchiveEntry[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [...entries];
	return entries.filter((entry) => {
		const hay = `${entry.id} ${entry.title} ${entry.kind} ${entry.task} ${entry.trace} ${entry.outcome}`.toLowerCase();
		return words.every((word) => hay.includes(word));
	});
}

/**
 * Moves one card file to `target` by link then unlink, so a stop leaves the card in at least one place and a file already at `target` is never replaced:
 * 'already' when `target` holds the same bytes (the source is removed), 'conflict' when it holds different ones (the source stays). The one mover of the
 * archive: the flat-folder migration and `storage/archive.ts` both use it.
 */
export function moveCardFile(from: string, target: string): 'moved' | 'already' | 'conflict' {
	mkdirSync(path.dirname(target), { recursive: true });
	try {
		linkSync(from, target);
		unlinkSync(from);
		return 'moved';
	} catch (err) {
		if (errorCode(err) !== 'EEXIST') throw err;
		if (!readFileSync(from).equals(readFileSync(target))) return 'conflict';
		unlinkSync(from);
		return 'already';
	}
}

export interface MigrationReport {
	moved: number;
	alreadyThere: number;
	conflicts: string[];
	indexed: number;
}

/** The cards of every month folder and the flat place, as `{ id, file, month }`. */
export function allCards(doneDir: string): { id: string; file: string; month: string }[] {
	const found: { id: string; file: string; month: string }[] = [];
	const add = (dir: string, month: string) => {
		let names: string[] = [];
		try {
			names = readdirSync(dir);
		} catch {
			return;
		}
		for (const name of names) {
			if (!name.endsWith('.md')) continue;
			const id = name.slice(0, -3);
			if (ITEM_ID_RE.test(id)) found.push({ id, file: path.join(dir, name), month });
		}
	};
	add(doneDir, '');
	for (const month of monthFolders(doneDir)) add(path.join(doneDir, month), month);
	return found;
}

/**
 * Moves every flat card of done/ into its month folder and gives each card an index line. Idempotent and safe to stop at any point: a card is
 * hard-linked into place before the flat name is removed, a flat card whose month copy already holds different bytes stays where it is (reported as a
 * conflict, never replaced), and a rerun finishes what a stop left. The month is the card's archive time (its change time).
 */
export function migrateFlatArchive(doneDir: string, scope: string): MigrationReport {
	const report: MigrationReport = { moved: 0, alreadyThere: 0, conflicts: [], indexed: 0 };
	if (!existsSync(doneDir)) return report;
	const known = new Set(readArchiveIndex(doneDir).map((entry) => entry.id));
	for (const card of allCards(doneDir)) {
		if (card.month) continue;
		const info = lstatSync(card.file);
		if (!info.isFile()) continue;
		const archivedAt = new Date(info.ctimeMs).toISOString();
		const month = monthOfTime(archivedAt);
		const target = monthCardPath(doneDir, month, card.id);
		if (!target) continue;
		const outcome = moveCardFile(card.file, target);
		if (outcome === 'moved') report.moved += 1;
		else if (outcome === 'already') report.alreadyThere += 1;
		else {
			report.conflicts.push(card.id);
			continue;
		}
		if (!known.has(card.id)) {
			const item = readCardFile(target, card.id);
			if (item) {
				appendArchiveEntry(doneDir, entryOf(item, scope, archivedAt));
				known.add(card.id);
				report.indexed += 1;
			}
		}
	}
	report.indexed += reconcileArchiveIndex(doneDir, scope);
	return report;
}

export interface CardDuplicate {
	id: string;
	kept: string;
	removed: string[];
	/** The copies held the same bytes; otherwise the newer one won (the user, 2026-12-09: "task shouldn't belong in 2 archive month, only end month"). */
	identical: boolean;
}

/**
 * A card lives in ONE month folder, the month of its last archiving: when a stop or an old version left the same id in two folders, the copy the index
 * names (else the newest by change time) is kept and the others are removed; identical copies lose nothing, and a differing older copy is reported so the
 * caller logs it. The index keeps one entry per id (its line is added again when the kept month differs from the one it names). Returns the cases found.
 */
export function dedupeArchivedCards(doneDir: string, scope: string): CardDuplicate[] {
	const byId = new Map<string, { file: string; month: string; mtime: number }[]>();
	for (const card of allCards(doneDir)) {
		if (!card.month) continue;
		const info = statSync(card.file, { throwIfNoEntry: false });
		if (!info?.isFile()) continue;
		byId.set(card.id, [...(byId.get(card.id) ?? []), { file: card.file, month: card.month, mtime: info.mtimeMs }]);
	}
	const indexed = new Map(readArchiveIndex(doneDir).map((entry) => [entry.id, entry]));
	const found: CardDuplicate[] = [];
	for (const [id, copies] of byId) {
		if (copies.length < 2) continue;
		const named = indexed.get(id)?.month;
		const [keep, ...rest] = [...copies].sort((a, b) => Number(b.month === named) - Number(a.month === named) || b.mtime - a.mtime || (a.month < b.month ? 1 : -1));
		if (!keep) continue;
		const keptBytes = readFileSync(keep.file);
		const identical = rest.every((copy) => readFileSync(copy.file).equals(keptBytes));
		for (const copy of rest) unlinkSync(copy.file);
		const item = readCardFile(keep.file, id);
		if (item && named !== keep.month) appendArchiveEntry(doneDir, { ...entryOf(item, scope, indexed.get(id)?.archivedAt || new Date(keep.mtime).toISOString()), month: keep.month });
		found.push({ id, kept: keep.month, removed: rest.map((copy) => copy.month), identical });
	}
	return found;
}

/** Adds an index line for every month-folder card the index misses (a stop between a card and its line) and drops the lines of cards that are gone. Returns the lines added. */
export function reconcileArchiveIndex(doneDir: string, scope: string): number {
	const entries = readArchiveIndex(doneDir);
	const known = new Map(entries.map((entry) => [entry.id, entry]));
	let added = 0;
	const present = new Set<string>();
	for (const card of allCards(doneDir)) {
		present.add(card.id);
		if (known.has(card.id) || !card.month) continue;
		const item = readCardFile(card.file, card.id);
		if (!item) continue;
		appendArchiveEntry(doneDir, entryOf(item, scope, new Date(statSync(card.file).mtimeMs).toISOString()));
		added += 1;
	}
	for (const entry of entries) if (!present.has(entry.id)) appendArchiveEntry(doneDir, { id: entry.id, removed: true });
	return added;
}

/** Writes done/index.jsonl again from the cards (`data.ts --rebuild-index`), keeping the archive time an old line recorded and using the file's mtime otherwise. */
export function rebuildArchiveIndex(doneDir: string, scope: string): number {
	const old = new Map(readArchiveIndex(doneDir).map((entry) => [entry.id, entry]));
	const lines: string[] = [];
	for (const card of allCards(doneDir)) {
		const item = readCardFile(card.file, card.id);
		if (!item) continue;
		const month = card.month || monthOfTime(new Date(statSync(card.file).mtimeMs).toISOString());
		const archivedAt = old.get(card.id)?.archivedAt || new Date(statSync(card.file).mtimeMs).toISOString();
		lines.push(JSON.stringify({ ...entryOf(item, scope, archivedAt), month }));
	}
	mkdirSync(doneDir, { recursive: true });
	writeFileAtomic(indexPath(doneDir), lines.length ? `${lines.join('\n')}\n` : '');
	indexCache.delete(indexPath(doneDir));
	return lines.length;
}
