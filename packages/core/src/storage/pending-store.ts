// Pending-review store. The two folders are the source of truth; SQLite is an
// index plus an audit log of moves (and can be rebuilt by deleting the db file).
//
// The only filesystem mutations here are: addItem (writes one new file into
// pending/, used by the pending.ts CLI, never by an HTTP route), markDone (CLI
// only: pickup/ -> done/YYYY-MM/, with a line in done/index.jsonl: storage/archive-index.ts), and the two HTTP-reachable moves: moveToPickup
// (pending/ -> pickup/) and its undo moveToReview (pickup/ or done/ -> pending/), both link+unlink. Each refuses to overwrite and takes only an item
// id matching ITEM_ID_RE, never a path.

import { Database } from 'bun:sqlite';
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { errorCode, errorMessage, writeFileAtomic } from './fs-safe.ts';
import path from 'node:path';
import type { Handoff } from '../types/handoff.ts';
import type { StatusResult } from '../types/results.ts';
import type { ArchiveResult,CompleteResult, DeleteAskResult, DiscardResult, EditPendingResult, ItemStatus, LocatedItem, MarkDoneResult, MoveResult, NewItem, PendingStore, PendingStoreOptions, ReviewItem, ReviewMoveResult, ScannedItem, SqliteIndex } from '../types/review-items.ts';
import { askTransformMarker, isPartialBaseline, isUnreadBaseline } from './ask-marks.ts';
import { type ArchiveEntry, appendArchiveEntry, entryOf, dedupeArchivedCards, findArchivedCard, migrateFlatArchive, monthCardPath, monthOfTime, readArchiveIndex, readCardFile, searchEntries } from './archive-index.ts';
import { ITEM_ID_RE, ITEM_MAX_BYTES, buildItem, makeItemId, parseItem } from './pending-core.ts';

// A handoff card stays in Pending review until the dashboard archives it as `handed-over` (integrations/handoff-write.ts).
const HANDOFF_STAYS = 'a handoff card is moved only by the handoff itself: it closes when the new session has picked everything up (handoff.ts done)';

// The two outcomes a ticket decided in chat ends with; domain/improvement-state.ts names the same strings (storage cannot import domain, a test pins them equal).
export const TICKET_CHAT_OUTCOMES = ['approved-in-chat', 'rejected-in-chat'] as const;

/** An item as one folder read gives it: done/ items also carry when they were archived. */
type FolderItem = LocatedItem & { archivedAt?: string };

/** What moving a file without overwriting did. */
type MoveOutcome = 'moved' | 'missing' | 'exists';

/** The SQLite index behind the get/all/run/exec/close surface the store uses (statements take their parameters as one array). */
export function openSqliteIndex(dbPath: string | undefined): SqliteIndex {
	const sqlite = new Database(dbPath, { create: true });
	return {
		exec: (sql) => sqlite.exec(sql),
		get: (sql, params = []) => sqlite.query(sql).get(...params),
		all: (sql, params = []) => sqlite.query(sql).all(...params),
		run: (sql, params = []) => sqlite.query(sql).run(...params),
		close: () => sqlite.close(),
	};
}

// useDb:false (the CLI) skips SQLite entirely: only the long-running server writes the
// database, so two processes never write the same file.
// `database` lets tests inject a stand-in with the same get/all/run/exec/close surface.
export function createPendingStore({ root, dbPath, useDb = true, database, migrateArchive = false }: PendingStoreOptions): PendingStore {
	const pendingDir = path.join(root, 'pending');
	const pickupDir = path.join(root, 'pickup');
	const doneDir = path.join(root, 'done');
	for (const dir of [pendingDir, pickupDir, doneDir]) mkdirSync(dir, { recursive: true });

	// The server's start moves any flat done/<id>.md card into its month folder and fills the index (idempotent, never overwrites: archive-index.ts); a CLI never does.
	if (migrateArchive) {
		try {
			const report = migrateFlatArchive(doneDir, path.basename(root));
			// A card in two month folders keeps the latest (one entry per id): the user's end-month rule for the archive.
			for (const duplicate of dedupeArchivedCards(doneDir, path.basename(root))) {
				console.log(`[dashboard] archive of ${path.basename(root)}: card ${duplicate.id} was in ${[duplicate.kept, ...duplicate.removed].join(' and ')}; kept ${duplicate.kept}${duplicate.identical ? ' (the copies were identical)' : ' (the newer copy won, the older one was removed)'}`);
			}
			if (report.moved || report.alreadyThere || report.conflicts.length || report.indexed) {
				console.log(`[dashboard] archive of ${path.basename(root)}: moved ${report.moved} card(s) into month folders, ${report.alreadyThere} already there, indexed ${report.indexed}${report.conflicts.length ? `, left ${report.conflicts.length} in place because a different file has the same name (${report.conflicts.slice(0, 5).join(', ')})` : ''}`);
			}
		} catch (err) {
			console.error(`[dashboard] archive migration of ${path.basename(root)} stopped (a rerun finishes it):`, errorMessage(err));
		}
	}

	const db = database ?? (useDb ? openSqliteIndex(dbPath) : null);
	db?.exec(`
		CREATE TABLE IF NOT EXISTS items (
			id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL,
			created TEXT, first_seen TEXT NOT NULL, moved_at TEXT
		);
		CREATE TABLE IF NOT EXISTS moves (id TEXT NOT NULL, from_status TEXT NOT NULL, to_status TEXT NOT NULL, at TEXT NOT NULL);
	`);

	// A folder whose entries (name, size, mtime) are all unchanged holds the same items: reuse the parsed list instead of
	// re-reading and re-parsing every file on each poll (matters for done/, which only ever grows). Each file is stat'ed
	// because an edit in place (an editor, sed -i) changes neither the folder's mtime nor its entry count.
	const folderCache = new Map<string, { signature: string; items: FolderItem[] }>();
	let rereadFolders = false;
	let lastScan: ScannedItem[] | null = null;

	// The folder an archived card is written to and the index line that finds it again.
	const scope = path.basename(root);

	function readFolder(dir: string, status: ItemStatus): FolderItem[] {
		const names = readdirSync(dir).sort();
		const signature = names.map((name) => {
			const info = lstatSync(path.join(dir, name), { throwIfNoEntry: false });
			return `${name}:${info?.size}:${info?.mtimeMs}`;
		}).join('|');
		const cached = folderCache.get(dir);
		if (cached?.signature === signature) return cached.items.map((item) => ({ ...item, status }));
		rereadFolders = true;
		const items: FolderItem[] = [];
		for (const name of names) {
			if (!name.endsWith('.md')) continue;
			const id = name.slice(0, -3);
			if (!ITEM_ID_RE.test(id)) continue;
			const file = path.join(dir, name);
			const info = lstatSync(file);
			if (!info.isFile() || info.size > ITEM_MAX_BYTES) continue;
			const item = parseItem(id, readFileSync(file, 'utf8'));
			// done/ items carry when they were archived: the change time of the file (the move into done/ updates it).
			if (item) items.push({ ...item, status, ...(status === 'done' ? { archivedAt: new Date(info.ctimeMs).toISOString() } : {}) });
		}
		folderCache.set(dir, { signature, items });
		return items;
	}

	// Folder scan -> db upsert -> merged list. Folder wins on status, db supplies moved_at.
	function scan(): ScannedItem[] {
		const now = new Date().toISOString();
		rereadFolders = false;
		// A refresh reads only what is live: the archive is read through its index, a page at a time (archivePage), never here.
		const items = [...readFolder(pendingDir, 'pending'), ...readFolder(pickupDir, 'pickup')];
		// No folder changed since the last scan: same items, same database rows, nothing to do.
		if (!rereadFolders && lastScan) return lastScan;
		if (!db) return (lastScan = items.map((item) => ({ ...item, movedAt: null })));
		// Rows come from the items table created above, so they have its columns.
		for (const item of items) {
			const known = db.get('SELECT status FROM items WHERE id = ?', [item.id]) as { status: string } | null | undefined;
			if (!known) {
				db.run('INSERT INTO items (id, kind, title, status, created, first_seen) VALUES (?, ?, ?, ?, ?, ?)', [item.id, item.kind, item.title, item.status, item.created, now]);
			} else if (known.status !== item.status) {
				db.run('UPDATE items SET status = ?, moved_at = COALESCE(moved_at, ?) WHERE id = ?', [item.status, now, item.id]);
			}
		}
		const rows = db.all('SELECT id, moved_at FROM items') as { id: string; moved_at: string | null }[];
		const movedAt = new Map(rows.map((row) => [row.id, row.moved_at]));
		return (lastScan = items.map((item) => ({ ...item, movedAt: movedAt.get(item.id) ?? null })));
	}

	/** Is item `id`, wherever it is, a handoff card? Its moves are refused (HANDOFF_STAYS). */
	const isHandoff = (id: string): boolean => readItem(id)?.kind === 'handoff';

	/** Is card `id` archived (in a month folder, the old flat place, or found by the index)? */
	const archived = (id: string): boolean => findArchivedCard(doneDir, id) !== null;

	/** Writes an archived card into this month's folder (never over an existing one) and adds its index line. 'exists' when the id is archived already. */
	function writeArchived(item: ReviewItem, content: string, at = new Date()): 'written' | 'exists' {
		if (archived(item.id)) return 'exists';
		const archivedAt = at.toISOString();
		const target = monthCardPath(doneDir, monthOfTime(archivedAt), item.id);
		if (!target) throw new Error('invalid archive path');
		mkdirSync(path.dirname(target), { recursive: true });
		try {
			writeFileSync(target, content, { flag: 'wx' });
		} catch (err) {
			if (errorCode(err) === 'EEXIST') return 'exists';
			throw err;
		}
		appendArchiveEntry(doneDir, entryOf(parseItem(item.id, content) ?? item, scope, archivedAt));
		return 'written';
	}

	// link + unlink instead of rename: link fails with EEXIST rather than replacing an existing target.
	function moveWithoutOverwrite(from: string, to: string): MoveOutcome {
		try {
			if (!lstatSync(from).isFile()) return 'missing';
			linkSync(from, to);
		} catch (err) {
			if (errorCode(err) === 'EEXIST') return 'exists';
			if (errorCode(err) === 'ENOENT') return 'missing';
			throw err;
		}
		unlinkSync(from);
		return 'moved';
	}

	function moveToPickup(id: unknown): MoveResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		if (isHandoff(id)) return { ok: false, status: 409, error: HANDOFF_STAYS };
		const from = path.join(pendingDir, `${id}.md`);
		const to = path.join(pickupDir, `${id}.md`);
		const outcome = moveWithoutOverwrite(from, to);
		if (outcome === 'missing') return { ok: false, status: 404, error: 'no such pending item' };
		if (outcome === 'exists') return { ok: false, status: 409, error: 'pickup already has an item with that id' };
		const at = new Date().toISOString();
		// The folder is the source of truth: if these writes fail after the file moved, the next
		// scan() sees status 'pickup' and reconciles the row (and sets moved_at).
		try {
			db?.run('INSERT INTO moves (id, from_status, to_status, at) VALUES (?, ?, ?, ?)', [id, 'pending', 'pickup', at]);
			db?.run('UPDATE items SET status = ?, moved_at = ? WHERE id = ?', ['pickup', at, id]);
		} catch (err) {
			console.error('[dashboard] move recorded on disk but not in the database:', errorMessage(err));
		}
		return { ok: true, status: 200, id, at };
	}

	// The user marks an item complete ("approved, nothing to change"): an item in Pending review moves to pickup first, then the pickup file is
	// marked `outcome: user-complete` with the user's note as its reason. The main session checks it and archives it with `pending.ts done`, which
	// records the final outcome `user-closed`. Atomic rewrite; nothing is lost if the second step fails (the item is in pickup).
	function completeByUser(id: unknown, { note = '' }: { note?: string } = {}): CompleteResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		if (isHandoff(id)) return { ok: false, status: 409, error: HANDOFF_STAYS };
		if (existsSync(path.join(pendingDir, `${id}.md`))) {
			const moved = moveToPickup(id);
			if (!moved.ok) return moved;
		}
		const file = path.join(pickupDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			return { ok: false, status: 404, error: 'no such item in pending review or pickup' };
		}
		if (!item) return { ok: false, status: 404, error: 'no such item in pending review or pickup' };
		writeFileAtomic(file, buildItem({ ...item, outcome: 'user-complete', reason: note }));
		lastScan = null;
		return { ok: true, status: 200, id, kind: item.kind, title: item.title, trace: item.trace };
	}

	// The shared archive step of a summary card: pending/ or pickup/ -> done/ with an outcome, a one-line reason and optionally an extra body. `check` may refuse after the card is read.
	function archiveSummary(id: unknown, outcome: string, { reason = '', appendBody = '', check }: { reason?: string; appendBody?: string; check?: (item: ReviewItem) => string | null }): ArchiveResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const from = [pendingDir, pickupDir].map((dir) => path.join(dir, `${id}.md`)).find((file) => existsSync(file));
		if (!from) return { ok: false, status: 404, error: 'no such item in pending review or pickup' };
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(from, 'utf8'));
		} catch {
			return { ok: false, status: 404, error: 'no such item in pending review or pickup' };
		}
		if (!item) return { ok: false, status: 404, error: 'no such item in pending review or pickup' };
		if (item.kind !== 'summary') return { ok: false, status: 400, error: 'only a session summary is archived this way' };
		const refused = check?.(item);
		if (refused) return { ok: false, status: 409, error: refused };
		if (writeArchived(item, buildItem({ ...item, outcome, reason, body: `${item.body.trimEnd()}${appendBody}` })) === 'exists') return { ok: false, status: 409, error: 'the archive already has an item with that id' };
		unlinkSync(from);
		const at = new Date().toISOString();
		try {
			db?.run('INSERT INTO moves (id, from_status, to_status, at) VALUES (?, ?, ?, ?)', [id, from.startsWith(pendingDir) ? 'pending' : 'pickup', outcome, at]);
			db?.run('UPDATE items SET status = ?, moved_at = COALESCE(moved_at, ?) WHERE id = ?', ['done', at, id]);
		} catch (err) {
			console.error('[dashboard] summary archive recorded on disk but not in the database:', errorMessage(err));
		}
		lastScan = null;
		return { ok: true, status: 200, id, kind: item.kind, title: item.title, trace: item.trace, members: item.members, group: item.group };
	}

	// The user's Mark read on a session summary: it goes straight to the archive as read and no session is told. Refused while a Complete session wrap-up runs on it.
	function markRead(id: unknown, { note = '' }: { note?: string } = {}): ArchiveResult {
		return archiveSummary(id, 'user-read', { reason: note, check: (item) => (item.completeSessionRequested ? 'a Complete session wrap-up was requested on this summary: the main session closes it with its result' : null) });
	}

	// The user's Complete session on a summary: only stamps the request (the card stays where it is); the server then tells the main session once.
	function requestCompleteSession(id: unknown): StatusResult<{ id: string; title: string; trace: string; at: string }> {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		for (const dir of [pendingDir, pickupDir]) {
			const file = path.join(dir, `${id}.md`);
			let item: ReviewItem | null = null;
			try {
				item = parseItem(id, readFileSync(file, 'utf8'));
			} catch {
				continue;
			}
			if (!item) continue;
			if (item.kind !== 'summary') return { ok: false, status: 400, error: `${item.kind} is not a session summary` };
			if (item.completeSessionRequested) return { ok: false, status: 409, error: 'the session wrap-up was already asked for: the main session is on it' };
			const at = new Date().toISOString();
			writeFileAtomic(file, buildItem({ ...item, completeSessionRequested: at }));
			lastScan = null;
			return { ok: true, status: 200, id, title: item.title, trace: item.trace, at };
		}
		return { ok: false, status: readItem(id) ? 409 : 404, error: readItem(id) ? 'already archived' : 'no such item in pending review or pickup' };
	}

	// `remind.ts --complete-summary`: the wrap-up result is appended as a Results section and the card is archived as `session-completed`. Only after the user's click stamped it.
	function completeSummary(id: unknown, { result }: { result: string }): ArchiveResult {
		const text = String(result ?? '').replace(/\r\n/g, '\n').trim().slice(0, 20000);
		if (!text) return { ok: false, status: 400, error: 'the result is empty' };
		return archiveSummary(id, 'session-completed', {
			reason: 'session wrap-up done: see Results',
			appendBody: `\n\n## Results of Complete session\n\n${text}\n`,
			check: (item) => (item.completeSessionRequested ? null : 'the user did not press Complete session on this summary: only their click lets a session close it'),
		});
	}

	// Undo, reachable from the dashboard: pickup/ -> pending/ (moved too early) or done/ -> pending/
	// (archived by mistake). Never overwrites.
	function moveToReview(id: unknown): ReviewMoveResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		if (isHandoff(id)) return { ok: false, status: 409, error: 'a handoff card is not moved back: an archived one is only a record' };
		const to = path.join(pendingDir, `${id}.md`);
		// Back from pickup (moved too early) or from the archive (archived by mistake, e.g. an
		// unanswered question): either way it returns to Pending review, never replacing anything there.
		let outcome: MoveOutcome = 'missing';
		let origin: 'pickup' | 'done' = 'pickup';
		outcome = moveWithoutOverwrite(path.join(pickupDir, `${id}.md`), to);
		if (outcome === 'missing') {
			const card = findArchivedCard(doneDir, id);
			if (card) {
				origin = 'done';
				outcome = moveWithoutOverwrite(card, to);
				if (outcome === 'moved') appendArchiveEntry(doneDir, { id, removed: true });
			}
		}
		if (outcome === 'missing') return { ok: false, status: 404, error: 'no such item in pickup or the archive' };
		if (outcome === 'exists') return { ok: false, status: 409, error: 'review already has an item with that id' };
		const at = new Date().toISOString();
		try {
			db?.run('INSERT INTO moves (id, from_status, to_status, at) VALUES (?, ?, ?, ?)', [id, origin, 'pending', at]);
			db?.run('UPDATE items SET status = ?, moved_at = NULL WHERE id = ?', ['pending', id]);
		} catch (err) {
			console.error('[dashboard] move recorded on disk but not in the database:', errorMessage(err));
		}
		// Leaving pickup (or the archive) for Pending review withdraws a recorded Turn into a task click, and a restore also clears a discard mark: it is a live review item again.
		try {
			const restored = parseItem(id, readFileSync(to, 'utf8'));
			if (restored && (restored.askTransformRequested || (origin === 'done' && restored.outcome))) {
				writeFileAtomic(to, buildItem({ ...restored, askTransformRequested: '', ...(origin === 'done' ? { outcome: '', reason: '' } : {}) }));
			}
		} catch {
			// leave the file as it is
		}
		lastScan = null;
		return { ok: true, status: 200, id, at, from: origin };
	}

	// The user's "Discard" on an item in Pending review: it goes straight to the archive marked
	// `outcome: discarded` (so it still shows in Archived and in the trace) without ever reaching the main session.
	// `withdraw` is the same move for an item its own creator no longer wants reviewed: outcome `withdrawn` plus the reason.
	function discard(id: unknown, { outcome = 'discarded', reason = '', requireSession = '' }: { outcome?: string; reason?: string; requireSession?: string } = {}): DiscardResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const from = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(from, 'utf8'));
		} catch {
			return { ok: false, status: 404, error: 'no such item in pending review' };
		}
		if (!item) return { ok: false, status: 404, error: 'no such item in pending review' };
		// Only the user's own Discard removes a handoff that will never finish; a session's withdraw never does.
		if (item.kind === 'handoff' && outcome !== 'discarded') return { ok: false, status: 409, error: HANDOFF_STAYS };
		if (requireSession && item.session !== requireSession) return { ok: false, status: 403, error: 'this item was created by another session: only its creator, or the plan or project\'s main session once the creator has ended, can withdraw it' };
		if (writeArchived(item, buildItem({ ...item, outcome, reason })) === 'exists') return { ok: false, status: 409, error: 'the archive already has an item with that id' };
		unlinkSync(from);
		const at = new Date().toISOString();
		try {
			db?.run('INSERT INTO moves (id, from_status, to_status, at) VALUES (?, ?, ?, ?)', [id, 'pending', outcome, at]);
			db?.run('UPDATE items SET status = ?, moved_at = COALESCE(moved_at, ?) WHERE id = ?', ['done', at, id]);
		} catch (err) {
			console.error('[dashboard] discard recorded on disk but not in the database:', errorMessage(err));
		}
		lastScan = null;
		return { ok: true, status: 200, id, at, kind: item.kind, title: item.title, trace: item.trace, members: item.members, group: item.group };
	}

	// An ask removed for good: the file in Pending review, its rows in the index; nothing is archived. Pickup and the archive are refused on purpose.
	function deleteAsk(id: unknown): DeleteAskResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		let file = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			// In pickup only the user's Complete (an ask closed by the session) lands there, and a Turn into a task request: that one is never deleted.
			file = path.join(pickupDir, `${id}.md`);
			try {
				item = parseItem(id, readFileSync(file, 'utf8'));
			} catch {
				return { ok: false, status: 404, error: 'no such ask waiting in Pending review or pickup' };
			}
		}
		if (!item) return { ok: false, status: 404, error: 'no such ask waiting in Pending review or pickup' };
		if (item.kind !== 'ask') return { ok: false, status: 400, error: `${id} is a ${item.kind}, not an ask` };
		if (item.askTransformRequested) return { ok: false, status: 409, error: 'this ask waits in pickup for a Turn into a task: it is not deleted' };
		unlinkSync(file);
		try {
			db?.run('DELETE FROM items WHERE id = ?', [id]);
			db?.run('DELETE FROM moves WHERE id = ?', [id]);
		} catch (err) {
			console.error('[dashboard] delete recorded on disk but not in the database:', errorMessage(err));
		}
		lastScan = null;
		return { ok: true, status: 200, id, title: item.title, trace: item.trace };
	}

	// The Brainstorm session's request to delete a live ask (a reason sets it, an empty one clears it): only a card waiting in Pending review, and the card stays.
	// A request makes the card `delete-requested` (a real status: sorted first, no Ready, no transform), remembering the status it had; an empty reason (Keep, or an edit
	// of the card) returns it there. Who asked (`by`) and when are on the card.
	function requestAskDelete(id: unknown, reason: string, by = 'ask-session'): StatusResult<{ id: string; title: string; trace: string }> {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const file = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			return { ok: false, status: 404, error: 'no such ask waiting in Pending review' };
		}
		if (!item || item.kind !== 'ask') return { ok: false, status: 400, error: `${id} is not an ask` };
		const clean = reason.replace(/\s+/g, ' ').trim().slice(0, 200);
		const { askStatus, askStatusBy: _by, askStatusAt: _at, askDeletePrev, ...rest } = item;
		const was = askStatus === 'delete-requested' ? askDeletePrev : askStatus === 'ready' || askStatus === 'idea' ? askStatus : undefined;
		const next = clean
			? { ...rest, askStatus: 'delete-requested' as const, askStatusBy: by, askStatusAt: new Date().toISOString(), askDeleteRequested: new Date().toISOString(), askDeleteReason: clean, askDeleteStamp: item.edited || item.created, ...(was ? { askDeletePrev: was } : {}) }
			: { ...rest, askDeleteRequested: '', askDeleteReason: '', askDeleteStamp: '', ...(was ? { askStatus: was, askStatusBy: 'restored', askStatusAt: new Date().toISOString() } : {}) };
		writeFileAtomic(file, buildItem(next));
		lastScan = null;
		return { ok: true, status: 200, id, title: item.title, trace: item.trace };
	}

	/** The user's fresh Confirm delete after the card changed: the request now binds to the card's current content (the click after it deletes). */
	function restampAskDelete(id: unknown): StatusResult<{ id: string; title: string; trace: string }> {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const file = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			return { ok: false, status: 404, error: 'no such ask waiting in Pending review' };
		}
		if (!item || item.kind !== 'ask' || !item.askDeleteRequested) return { ok: false, status: 409, error: 'no delete is requested on this ask' };
		writeFileAtomic(file, buildItem({ ...item, askDeleteStamp: item.edited || item.created }));
		lastScan = null;
		return { ok: true, status: 200, id, title: item.title, trace: item.trace };
	}

	// The main session closes an item in pickup (close.ts): archived with how it ended (outcome resolved | rejected | superseded)
	// and why (the note, the reason, or the id of the item that replaced it).
	function archiveAs(id: unknown, { outcome, reason = '' }: { outcome: string; reason?: string }): ArchiveResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const from = path.join(pickupDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(from, 'utf8'));
		} catch {
			return { ok: false, status: 404, error: 'no such item in pickup' };
		}
		if (!item) return { ok: false, status: 404, error: 'no such item in pickup' };
		if (writeArchived(item, buildItem({ ...item, outcome, reason })) === 'exists') return { ok: false, status: 409, error: 'the archive already has an item with that id' };
		unlinkSync(from);
		lastScan = null;
		return { ok: true, status: 200, id, kind: item.kind, title: item.title, trace: item.trace, members: item.members, group: item.group };
	}

	// A ticket still in Pending review, decided by the user in chat: `improve.ts approve|reject --user-msg` checked their words against the
	// transcript, and this is the one archive an agent may do from pending/. Only a ticket, and only these two outcomes.
	function archiveTicketInChat(id: unknown, { outcome, reason }: { outcome: string; reason: string }): ArchiveResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		if (!TICKET_CHAT_OUTCOMES.some((allowed) => allowed === outcome)) return { ok: false, status: 400, error: `a ticket decided in chat ends as ${TICKET_CHAT_OUTCOMES.join(' or ')}` };
		const from = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(from, 'utf8'));
		} catch {
			return { ok: false, status: 404, error: 'no such item in pending review' };
		}
		if (!item) return { ok: false, status: 404, error: 'no such item in pending review' };
		if (item.kind !== 'ticket') return { ok: false, status: 400, error: 'only a ticket is archived this way' };
		if (writeArchived(item, buildItem({ ...item, outcome, reason })) === 'exists') return { ok: false, status: 409, error: 'the archive already has an item with that id' };
		unlinkSync(from);
		lastScan = null;
		return { ok: true, status: 200, id, kind: item.kind, title: item.title, trace: item.trace, members: item.members, group: item.group };
	}

	function handoffInPending(id: unknown): { file: string; item: ReviewItem } | null {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return null;
		const file = path.join(pendingDir, `${id}.md`);
		try {
			const item = parseItem(id, readFileSync(file, 'utf8'));
			return item?.kind === 'handoff' ? { file, item } : null;
		} catch {
			return null;
		}
	}

	function updateHandoff(id: unknown, { handoff, body }: { handoff: Handoff; body?: string }): boolean {
		const found = handoffInPending(id);
		if (!found) return false;
		const content = buildItem({ ...found.item, handoff, body: body ?? found.item.body });
		if (Buffer.byteLength(content) > ITEM_MAX_BYTES) return false;
		writeFileAtomic(found.file, content);
		lastScan = null;
		return true;
	}

	function archiveHandoff(id: unknown, { handoff, reason }: { handoff: Handoff; reason: string }): ArchiveResult {
		const found = handoffInPending(id);
		if (!found) return { ok: false, status: 404, error: 'no such handoff card in pending review' };
		const { item, file } = found;
		// An archived card of this id is this one, from a run that stopped before the pending file was removed: ids are never reused.
		writeArchived(item, buildItem({ ...item, handoff, outcome: 'handed-over', reason }));
		unlinkSync(file);
		const at = new Date().toISOString();
		try {
			db?.run('INSERT INTO moves (id, from_status, to_status, at) VALUES (?, ?, ?, ?)', [item.id, 'pending', 'handed-over', at]);
			db?.run('UPDATE items SET status = ?, moved_at = COALESCE(moved_at, ?) WHERE id = ?', ['done', at, item.id]);
		} catch (err) {
			console.error('[dashboard] handoff archive recorded on disk but not in the database:', errorMessage(err));
		}
		lastScan = null;
		return { ok: true, status: 200, id: item.id, kind: item.kind, title: item.title, trace: item.trace, members: item.members, group: item.group };
	}

	// The main session calls this (via pending.ts) after acting on a reviewed item.
	function markDone(id: unknown): MarkDoneResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const from = path.join(pickupDir, `${id}.md`);
		let item: ReviewItem | null = null;
		try {
			item = parseItem(id, readFileSync(from, 'utf8'));
		} catch {
			// missing: reported below
		}
		if (!item) return { ok: false, status: 404, error: 'no such item in pickup (only reviewed items can be marked done)' };
		// The card moves unchanged (its bytes are the pickup file's); the index line is added after it is in place.
		const archivedAt = new Date();
		const to = monthCardPath(doneDir, monthOfTime(archivedAt.toISOString()), id);
		if (!to || archived(id)) return { ok: false, status: 409, error: 'done already has an item with that id' };
		mkdirSync(path.dirname(to), { recursive: true });
		const outcome = moveWithoutOverwrite(from, to);
		if (outcome === 'missing') return { ok: false, status: 404, error: 'no such item in pickup (only reviewed items can be marked done)' };
		if (outcome === 'exists') return { ok: false, status: 409, error: 'done already has an item with that id' };
		appendArchiveEntry(doneDir, entryOf(item, scope, archivedAt.toISOString()));
		lastScan = null;
		return { ok: true, status: 200, id };
	}

	// A live ask: pending/ or pickup/, the file and the parsed item, or null.
	function liveAsk(id: string): { file: string; item: ReviewItem; folder: 'pending' | 'pickup' } | null {
		for (const [dir, folder] of [[pendingDir, 'pending'], [pickupDir, 'pickup']] as const) {
			const file = path.join(dir, `${id}.md`);
			try {
				const item = parseItem(id, readFileSync(file, 'utf8'));
				if (item?.kind === 'ask') return { file, item, folder };
			} catch {
				// not in this folder
			}
		}
		return null;
	}

	// An answer is appended to the body and counted, never edited in place: the earlier text stays byte for byte as it was.
	function appendAskAnswer(id: unknown, block: string): StatusResult<{ id: string; answers: number }> {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const live = liveAsk(id);
		if (!live) return { ok: false, status: archived(id) ? 409 : 404, error: 'no live ask with that id (pending or picked up)' };
		const answers = (live.item.answers ?? 0) + 1;
		// An answer changes what the card says: a ready card goes back to open, to be marked again on what it now holds.
		const content = buildItem({ ...live.item, ...clearReady(live.item), body: `${live.item.body.replace(/\s+$/, '')}\n\n${block.trim()}\n`, answers, edited: new Date().toISOString() });
		if (Buffer.byteLength(content) > ITEM_MAX_BYTES) return { ok: false, status: 413, error: `the ask would be larger than ${ITEM_MAX_BYTES / 1024} KB` };
		writeFileAtomic(live.file, content);
		lastScan = null;
		return { ok: true, status: 200, id, answers };
	}

	function recordAsk(id: unknown, { baseline, transform }: { baseline?: string; transform?: string | null }): boolean {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return false;
		const live = liveAsk(id);
		if (!live) return false;
		// A complete baseline is kept (the first write wins); a partial one (HEAD only, from the server) is completed once, and only by a full baseline with the same HEAD (never replaced by another partial).
		const kept = isUnreadBaseline(live.item.askBaseline) ? '' : live.item.askBaseline ?? '';
		const completes = isPartialBaseline(kept) && Boolean(baseline) && !isPartialBaseline(baseline) && kept.split(' ')[0] === baseline?.split(' ')[0];
		const askBaseline = kept && !completes ? kept : baseline || kept;
		const askTransform = transform === undefined ? live.item.askTransform ?? '' : transform ? askTransformMarker(transform) : '';
		if (askBaseline === (live.item.askBaseline ?? '') && askTransform === (live.item.askTransform ?? '')) return true;
		writeFileAtomic(live.file, buildItem({ ...live.item, askBaseline, askTransform }));
		lastScan = null;
		return true;
	}

	// A changed ask goes back to open, but an idea stays an idea: only the user's words (ask.ts idea, ask.ts open) move a card to or from it.
	// A delete request stays through an edit or an answer (only Confirm delete, Keep or the user's words end it); a ready card under request is open again after Keep, since its content changed.
	const clearReady = (item: ReviewItem): Partial<ReviewItem> => {
		if (item.askStatus === 'delete-requested') return item.askDeletePrev === 'ready' ? { askDeletePrev: undefined } : {};
		const noDelete = { askDeleteRequested: '', askDeleteReason: '', askDeletePrev: undefined };
		if (item.askStatus === 'idea') return noDelete;
		return { askStatus: undefined, askStatusBy: undefined, askStatusAt: undefined, ...noDelete };
	};

	// Open (still discussed) is the default and writes nothing; ready and idea are `askStatus: ready|idea` with who set it and when. An ask in pickup waits for a Turn into a task: its status is not changed.
	// A move to or from idea needs `userWords` (the caller checked the user's words); ready and idea never meet directly (idea, then open, then ready).
	function setAskStatus(id: unknown, { status, by, userWords = false }: { status: 'open' | 'ready' | 'idea'; by: string; userWords?: boolean }): StatusResult<{ id: string; title: string; trace: string; changed: boolean }> {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const live = liveAsk(id);
		if (!live) {
			const other = readItem(id);
			if (other && other.status !== 'done') return { ok: false, status: 400, error: `${other.kind} is not an ask` };
			return { ok: false, status: other ? 409 : 404, error: 'no live ask with that id (pending or picked up)' };
		}
		if (live.folder === 'pickup') return { ok: false, status: 409, error: 'this ask is in pickup: its status is not changed there' };
		const { item } = live;
		const result = { ok: true as const, status: 200 as const, id, title: item.title, trace: item.trace };
		if (item.askStatus === 'delete-requested') return { ok: false, status: 409, error: 'a delete is requested on this ask: the user keeps it (Keep) or deletes it first' };
		const current = item.askStatus ?? 'open';
		if (current === status) return { ...result, changed: false };
		if (current === 'idea' && status === 'ready') return { ok: false, status: 409, error: `ask ${id} is an idea (parked, not discussed): move it to open first with ask.ts open ${id}, on the user's words` };
		if (status === 'idea' && current === 'ready') return { ok: false, status: 409, error: 'a ready card is reopened first, then moved to idea' };
		if ((status === 'idea' || current === 'idea') && !userWords) return { ok: false, status: 403, error: `only the user's typed words move a card ${status === 'idea' ? 'to' : 'from'} idea: they type words that ask for it (the exact phrase "mark ${id} ${status === 'idea' ? 'idea' : 'open'}" always works)` };
		const { askStatus: _askStatus, askStatusBy: _askStatusBy, askStatusAt: _askStatusAt, ...rest } = item;
		writeFileAtomic(live.file, buildItem(status === 'open' ? rest : { ...rest, askStatus: status, askStatusBy: by, askStatusAt: new Date().toISOString() }));
		lastScan = null;
		return { ...result, changed: true };
	}

	// The user's Turn into a task: the server stamps the request on the card and the card goes to pickup like Move to pickup. Nothing is sent to a session.
	function requestAskTransform(id: unknown): StatusResult<{ id: string; title: string; trace: string; at: string }> {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const live = liveAsk(id);
		if (!live) {
			const other = readItem(id);
			if (other && other.status !== 'done') return { ok: false, status: 400, error: `${other.kind} is not an ask` };
			return { ok: false, status: other ? 409 : 404, error: 'no live ask with that id (pending or picked up)' };
		}
		if (live.item.askTransformRequested) return { ok: false, status: 409, error: 'the task was already asked for: a session turns it into one' };
		if (live.item.askStatus === 'idea') return { ok: false, status: 409, error: `ask ${id} is an idea (parked, not discussed): move it to open first with ask.ts open ${id}, on the user's words` };
		if (live.item.askStatus === 'delete-requested') return { ok: false, status: 409, error: 'a delete is requested on this ask: Keep it or Confirm delete first' };
		if (live.folder === 'pending') {
			const moved = moveToPickup(id);
			if (!moved.ok) return moved;
		}
		const again = liveAsk(id);
		if (!again) return { ok: false, status: 404, error: 'no live ask with that id (pending or picked up)' };
		const at = new Date().toISOString();
		writeFileAtomic(again.file, buildItem({ ...again.item, askTransformRequested: at }));
		lastScan = null;
		return { ok: true, status: 200, id, title: again.item.title, trace: again.item.trace, at };
	}

	function archiveAsk(id: unknown, { outcome, reason }: { outcome: string; reason: string }): ArchiveResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const live = liveAsk(id);
		if (!live) return { ok: false, status: 404, error: 'no live ask with that id (pending or picked up)' };
		const { item } = live;
		if (writeArchived(item, buildItem({ ...item, outcome, reason, askTransform: '', askTransformRequested: '' })) === 'exists') return { ok: false, status: 409, error: 'the archive already has an item with that id' };
		unlinkSync(live.file);
		const at = new Date().toISOString();
		try {
			db?.run('INSERT INTO moves (id, from_status, to_status, at) VALUES (?, ?, ?, ?)', [id, live.folder, outcome, at]);
			db?.run('UPDATE items SET status = ?, moved_at = COALESCE(moved_at, ?) WHERE id = ?', ['done', at, id]);
		} catch (err) {
			console.error('[dashboard] ask archive recorded on disk but not in the database:', errorMessage(err));
		}
		lastScan = null;
		return { ok: true, status: 200, id, kind: item.kind, title: item.title, trace: item.trace, members: item.members, group: item.group };
	}

	// The user's Move to Brainstorm: the same file keeps its id, trace, session and comments (they point at `pending:<id>`); only the kind changes.
	function convertToAsk(id: unknown): StatusResult<{ id: string; title: string; trace: string }> {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const file = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			return { ok: false, status: existsSync(path.join(pickupDir, `${id}.md`)) || archived(id) ? 409 : 404, error: 'only a card still waiting in Pending review moves to Brainstorm' };
		}
		if (!item) return { ok: false, status: 404, error: 'no such pending item' };
		if (item.kind !== 'question' && item.kind !== 'review') return { ok: false, status: 400, error: 'only a question or a review moves to Brainstorm' };
		writeFileAtomic(file, buildItem({ ...item, kind: 'ask', becameAskAt: new Date().toISOString() }));
		try {
			db?.run('UPDATE items SET kind = ? WHERE id = ?', ['ask', id]);
		} catch (err) {
			console.error('[dashboard] brainstorm move recorded on disk but not in the database:', errorMessage(err));
		}
		lastScan = null;
		return { ok: true, status: 200, id, title: item.title, trace: item.trace };
	}

	function addItem({ kind, title, body, trace = '', session = '', from = '', follows = '', group = '', members = [], task = '', commits = '', worktree = '', improves = [], repo = '', windowFrom = '', windowTo = '', questionKind = '', handoff }: NewItem): string {
		if ((kind === 'handoff') !== Boolean(handoff)) throw new Error('a handoff card is created with its handoff fields, and no other kind has them');
		const content = buildItem({ handoff, kind, title, body, trace, session, from, follows, group, members, task, commits, worktree, improves, repo, windowFrom, windowTo, questionKind, ...(kind === 'ask' ? { becameAskAt: new Date().toISOString() } : {}) });
		if (Buffer.byteLength(content) > ITEM_MAX_BYTES) throw new Error(`item exceeds ${ITEM_MAX_BYTES} bytes`);
		// The id must be unique across every folder an item can live in, and across its attachment
		// folder: a title that starts like an archived item's must never reuse that id.
		const taken = (candidate: string) => [pendingDir, pickupDir].some((dir) => existsSync(path.join(dir, `${candidate}.md`))) || archived(candidate) || existsSync(path.join(root, 'attachments', candidate));
		const base = makeItemId({ kind, title });
		for (let suffix = 1; suffix < 1000; suffix += 1) {
			const id = suffix === 1 ? base : `${base}-${suffix}`;
			if (!ITEM_ID_RE.test(id)) throw new Error('could not derive a valid id from the title');
			if (taken(id)) continue;
			try {
				writeFileSync(path.join(pendingDir, `${id}.md`), content, { flag: 'wx' });
				return id;
			} catch (err) {
				if (errorCode(err) !== 'EEXIST') throw err; // two writers picked the same id at once: try the next
			}
		}
		throw new Error('could not find a free id for this title');
	}

	// One item by id, wherever it is now (pending/, pickup/ or done/); null when unknown.
	function readItem(id: unknown): LocatedItem | null {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return null;
		const folders: [string, ItemStatus][] = [[pendingDir, 'pending'], [pickupDir, 'pickup']];
		for (const [dir, status] of folders) {
			const file = path.join(dir, `${id}.md`);
			try {
				if (!lstatSync(file).isFile()) continue;
				const item = parseItem(id, readFileSync(file, 'utf8'));
				if (item) return { ...item, status };
			} catch {
				// not in this folder
			}
		}
		const card = findArchivedCard(doneDir, id);
		const item = card ? readCardFile(card, id) : null;
		return item ? { ...item, status: 'done' } : null;
	}

	// Rewrites the title and body of an item that is still in pending/ (a comment batch gaining comments).
	// Atomic (temp file + rename), so readers never see half a file; everything else in the front matter stays.
	function updatePendingItem(id: unknown, { title, body, members }: { title?: string; body?: string; members?: readonly string[] }): boolean {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return false;
		const file = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			return false;
		}
		if (!item) return false;
		// A changed title or body is not what the user marked ready: the status goes back to open (the user's consent was for the content they saw).
		const changed = (title !== undefined && title !== item.title) || (body !== undefined && body !== item.body);
		const settled = item.kind === 'ask' && changed ? clearReady(item) : {};
		const content = buildItem({ ...item, ...settled, title: title ?? item.title, body: body ?? item.body, members: members ?? item.members });
		if (Buffer.byteLength(content) > ITEM_MAX_BYTES) return false;
		writeFileAtomic(file, content);
		lastScan = null;
		return true;
	}

	// The creator changes an item that is still in Pending review: same id, trace, comments and place; the file records when.
	function editPending(id: unknown, { title, body, commits, worktree, repo, windowFrom, windowTo, requireSession = '', now = new Date() }: { title?: string; body?: string; commits?: string; worktree?: string; repo?: string; windowFrom?: string; windowTo?: string; requireSession?: string; now?: Date } = {}): EditPendingResult {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return { ok: false, status: 400, error: 'invalid item id' };
		const file = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			return { ok: false, status: 404, error: 'no such item in pending review' };
		}
		if (!item) return { ok: false, status: 404, error: 'no such item in pending review' };
		if (item.kind === 'handoff') return { ok: false, status: 409, error: 'a handoff card is written only by handoff.ts' };
		if (requireSession && item.session !== requireSession) return { ok: false, status: 403, error: 'this item was created by another session: only its creator, or the plan or project\'s main session once the creator has ended, can edit it' };
		const edited = now.toISOString();
		// A changed title or body is not what the user marked ready: the status goes back to open (the user's consent was for the content they saw).
		const changed = (title !== undefined && title !== item.title) || (body !== undefined && body !== item.body);
		const settled = item.kind === 'ask' && changed ? clearReady(item) : {};
		const content = buildItem({ ...item, ...settled, title: title ?? item.title, body: body ?? item.body, commits: commits ?? item.commits, worktree: worktree ?? item.worktree, repo: repo ?? item.repo ?? '', windowFrom: windowFrom ?? item.windowFrom ?? '', windowTo: windowTo ?? item.windowTo ?? '', edited });
		if (Buffer.byteLength(content) > ITEM_MAX_BYTES) return { ok: false, status: 413, error: `the item would be larger than ${ITEM_MAX_BYTES / 1024} KB` };
		writeFileAtomic(file, content);
		lastScan = null;
		return { ok: true, status: 200, id, edited, item: { ...item, title: title ?? item.title } };
	}

	// The autopilot gate left this question for the user: the reason goes into the front matter, nothing else changes (no `edited` stamp).
	function recordWaited(id: unknown, reason: string, at: Date = new Date(), facts: { rule?: string; verdict?: string; matched?: string } = {}): boolean {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return false;
		const file = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			return false;
		}
		const clean = reason.replace(/\s+/g, ' ').trim();
		if (!item || !clean) return false;
		const content = buildItem({ ...item, autopilotWaited: clean, autopilotWaitedAt: at.toISOString(), autopilotWaitedRule: facts.rule ?? '', autopilotWaitedVerdict: facts.verdict ?? '', autopilotWaitedMatched: facts.matched ?? '', autopilotVerdictWhy: '', autopilotVerdictAt: '', autopilotVerdictTicket: '' });
		if (Buffer.byteLength(content) > ITEM_MAX_BYTES) return false;
		writeFileAtomic(file, content);
		lastScan = null;
		return true;
	}

	// The session settles a `needs-check` wait (pending.ts verdict): the verdict replaces the recorded one, with its one line and, later, the ticket.
	function recordVerdict(id: unknown, verdict: 'necessary' | 'harness-fail', why: string, options: { ticket?: string; at?: Date } = {}): boolean {
		if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return false;
		const file = path.join(pendingDir, `${id}.md`);
		let item: ReviewItem | null;
		try {
			item = parseItem(id, readFileSync(file, 'utf8'));
		} catch {
			return false;
		}
		const clean = why.replace(/\s+/g, ' ').trim();
		if (!item?.autopilotWaited || !clean) return false;
		const content = buildItem({ ...item, autopilotWaitedVerdict: verdict, autopilotVerdictWhy: clean, autopilotVerdictAt: (options.at ?? new Date()).toISOString(), autopilotVerdictTicket: options.ticket ?? item.autopilotVerdictTicket ?? '' });
		if (Buffer.byteLength(content) > ITEM_MAX_BYTES) return false;
		writeFileAtomic(file, content);
		lastScan = null;
		return true;
	}

	/** The archived cards as items, parsed from their files (cached by the file's size and mtime), for the index entries given. */
	const cardCache = new Map<string, { signature: string; item: ReviewItem }>();
	function itemsOfEntries(entries: readonly ArchiveEntry[]): ScannedItem[] {
		const out: ScannedItem[] = [];
		for (const entry of entries) {
			const file = findArchivedCard(doneDir, entry.id);
			if (!file) continue;
			const info = lstatSync(file, { throwIfNoEntry: false });
			if (!info?.isFile()) continue;
			const signature = `${info.size}:${info.mtimeMs}`;
			let cached = cardCache.get(file);
			if (cached?.signature !== signature) {
				const item = readCardFile(file, entry.id);
				if (!item) continue;
				cached = { signature, item };
				if (cardCache.size > 500) cardCache.clear();
				cardCache.set(file, cached);
			}
			out.push({ ...cached.item, status: 'done', archivedAt: entry.archivedAt, movedAt: null });
		}
		return out;
	}

	/** How many cards are archived (the index's count: no card is read). */
	const archivedCount = (): number => readArchiveIndex(doneDir).length;

	/** A page of the archive, newest first, optionally narrowed by a text over the index (id, title, kind, task, trace, outcome). */
	function archivePage({ offset = 0, limit = 50, query = '' }: { offset?: number; limit?: number; query?: string } = {}): { total: number; items: ScannedItem[] } {
		const matching = searchEntries(readArchiveIndex(doneDir), query.slice(0, 200));
		const start = Math.max(0, Math.floor(offset) || 0);
		const count = Math.min(2000, Math.max(1, Math.floor(limit) || 50));
		return { total: matching.length, items: itemsOfEntries(matching.slice(start, start + count)) };
	}

	/** The index entries matching a text, newest first: no card file is read (the route merges several stores' entries before it reads a page of cards). */
	const archiveMatches = (query = ''): ArchiveEntry[] => searchEntries(readArchiveIndex(doneDir), query.slice(0, 200));

	/** Every live item and the archived cards `keep` accepts (by index entry: the card files of the others stay unread). */
	function scanWithArchive(keep: (entry: ArchiveEntry) => boolean = () => true): ScannedItem[] {
		return [...scan(), ...itemsOfEntries(readArchiveIndex(doneDir).filter(keep))];
	}

	return { scan, restampAskDelete, scanWithArchive, archivePage, archiveMatches, archiveCards: itemsOfEntries, archivedCount, readItem, updatePendingItem, editPending, recordWaited, recordVerdict, discard, moveToPickup, completeByUser, markRead, requestCompleteSession, completeSummary, moveToReview, markDone, updateHandoff, archiveHandoff, archiveAs, archiveTicketInChat, appendAskAnswer, deleteAsk, requestAskDelete, recordAsk, setAskStatus, requestAskTransform, archiveAsk, convertToAsk, addItem, close: () => db?.close(), pendingDir, pickupDir, doneDir };
}
