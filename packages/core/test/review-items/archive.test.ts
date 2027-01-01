// The archive of review items (specs/core/data-lifecycle.md, "The archive"): month folders, the index, the migration of the old flat folder, the
// paginated list with its search, and the id lookups that keep every link working.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { ARCHIVE_INDEX_FILE, findArchivedCard, migrateFlatArchive, rebuildArchiveIndex, readArchiveIndex } from '@agent-planner/core/storage/archive-index.ts';
import { HOME_DIR, gitCheckoutOf } from '@agent-planner/core/storage/locations.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-archive-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const freshRoot = (): string => {
	counter += 1;
	const root = path.join(tmp, `root-${counter}`);
	for (const dir of ['pending', 'pickup', 'done']) mkdirSync(path.join(root, dir), { recursive: true });
	return root;
};
// A flat card is dated by its change time, which a test cannot set: its month is the current one.
const NOW_MONTH = new Date().toISOString().slice(0, 7);
const card = (title: string, extra = ''): string => `---\nkind: question\ntitle: ${title}\n${extra}---\nBody of ${title}\n`;
/** A card in the old flat place, as the old code left it, with a change time of `at`. */
function flatCard(root: string, id: string, title: string, at: string): void {
	const file = path.join(root, 'done', `${id}.md`);
	writeFileSync(file, card(title, 'outcome: resolved\n'));
	utimesSync(file, new Date(at), new Date(at));
}

describe('writing the archive', () => {
	test('an archived card goes to done/<month>/ with an index line, and every lookup by id finds it', () => {
		const root = freshRoot();
		const store = createPendingStore({ root, dbPath: '', useDb: false });
		const id = store.addItem({ kind: 'question', title: 'Pick one', body: 'which?', trace: 'tr_archive0001', task: 'alpha:t-1' });
		assert.ok(store.moveToPickup(id).ok);
		assert.ok(store.archiveAs(id, { outcome: 'resolved', reason: 'done' }).ok);
		const month = new Date().toISOString().slice(0, 7);
		assert.ok(existsSync(path.join(root, 'done', month, `${id}.md`)), 'the card is in this month\'s folder');
		assert.ok(!existsSync(path.join(root, 'done', `${id}.md`)), 'and not in the flat place');
		const [entry] = readArchiveIndex(path.join(root, 'done'));
		assert.deepEqual([entry?.id, entry?.kind, entry?.title, entry?.trace, entry?.task, entry?.outcome, entry?.month], [id, 'question', 'Pick one', 'tr_archive0001', 'alpha:t-1', 'resolved', month]);
		assert.equal(store.readItem(id)?.status, 'done');
		assert.equal(store.archivedCount(), 1);
		assert.deepEqual(store.scan().map((item) => item.id), [], 'a refresh (scan) reads only live cards');
		assert.deepEqual(store.scanWithArchive().map((item) => item.id), [id]);
		assert.equal(store.addItem({ kind: 'question', title: 'Pick one', body: 'again' }), `${id}-2`, 'an archived id is never reused');
	});

	test('markDone, discard and the other archive moves index the card; restoring it removes the line', () => {
		const root = freshRoot();
		const store = createPendingStore({ root, dbPath: '', useDb: false });
		const a = store.addItem({ kind: 'question', title: 'Via markDone', body: 'x' });
		store.moveToPickup(a);
		assert.ok(store.markDone(a).ok);
		const b = store.addItem({ kind: 'review', title: 'Discard me', body: 'x' });
		assert.ok(store.discard(b).ok);
		assert.deepEqual(readArchiveIndex(path.join(root, 'done')).map((entry) => entry.id).sort(), [a, b].sort());
		assert.ok(store.moveToReview(b).ok);
		assert.deepEqual(readArchiveIndex(path.join(root, 'done')).map((entry) => entry.id), [a]);
		assert.equal(store.readItem(b)?.status, 'pending');
		assert.equal(findArchivedCard(path.join(root, 'done'), b), null);
		assert.equal(store.moveToReview('../x').status, 400);
	});

	test('a card the index does not list (a stop between the card and its line) is still found, and a rebuild or a migration restores the line', () => {
		const root = freshRoot();
		const store = createPendingStore({ root, dbPath: '', useDb: false });
		const id = store.addItem({ kind: 'question', title: 'Lost line', body: 'x' });
		store.moveToPickup(id);
		store.markDone(id);
		rmSync(path.join(root, 'done', ARCHIVE_INDEX_FILE));
		assert.equal(store.readItem(id)?.status, 'done', 'found by looking in the month folders');
		assert.equal(store.archivedCount(), 0);
		assert.equal(rebuildArchiveIndex(path.join(root, 'done'), 'root'), 1);
		assert.equal(store.archivedCount(), 1);
		rmSync(path.join(root, 'done', ARCHIVE_INDEX_FILE));
		assert.equal(migrateFlatArchive(path.join(root, 'done'), 'root').indexed, 1, 'the migration also fills a missing line');
	});
});

describe('paging and search', () => {
	test('a page is newest first with the total, `load more` continues it, and the search narrows over the index', () => {
		const root = freshRoot();
		for (let day = 1; day <= 12; day += 1) flatCard(root, `202611${String(day).padStart(2, '0')}-question-card-${day}`, day % 4 === 0 ? `Pricing note ${day}` : `Plain card ${day}`, `2026-11-${String(day).padStart(2, '0')}T10:00:00Z`);
		migrateFlatArchive(path.join(root, 'done'), 'root');
		const store = createPendingStore({ root, dbPath: '', useDb: false });
		const first = store.archivePage({ limit: 5 });
		assert.equal(first.total, 12);
		assert.equal(first.items.length, 5);
		assert.ok(first.items.every((item, at) => at === 0 || (first.items[at - 1]?.archivedAt ?? '') >= (item.archivedAt ?? '')), 'newest first');
		const second = store.archivePage({ offset: 5, limit: 5 });
		assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 10, 'the next page continues, no overlap');
		const found = store.archivePage({ query: 'pricing' });
		assert.deepEqual(found.items.map((item) => item.title).sort(), ['Pricing note 12', 'Pricing note 4', 'Pricing note 8']);
		assert.equal(found.total, 3);
		assert.equal(store.archivePage({ query: 'pricing note 8' }).total, 1, 'every word must appear');
		assert.equal(store.archivePage({ query: 'nothing-like-this' }).total, 0);
		assert.equal(store.archivePage({ offset: 1000 }).items.length, 0);
		assert.ok(store.archivePage({ limit: 100000 }).items.length <= 2000, 'a page is capped');
	});
});

describe('the migration of the flat folder', () => {
	test('moves each card into its month with its archive time, is idempotent, and never overwrites a different file', () => {
		const root = freshRoot();
		const done = path.join(root, 'done');
		flatCard(root, '20261101-question-old-one', 'Old one', '2026-11-03T08:00:00Z');
		flatCard(root, '20261201-question-new-one', 'New one', '2026-12-02T08:00:00Z');
		const first = migrateFlatArchive(done, 'root');
		assert.deepEqual([first.moved, first.conflicts], [2, []]);
		assert.ok(existsSync(path.join(done, NOW_MONTH, '20261101-question-old-one.md')) && existsSync(path.join(done, NOW_MONTH, '20261201-question-new-one.md')));
		assert.deepEqual(readdirSync(done).filter((name) => name.endsWith('.md')), [], 'no flat card is left');
		const again = migrateFlatArchive(done, 'root');
		assert.deepEqual([again.moved, again.indexed, readArchiveIndex(done).length], [0, 0, 2], 'a rerun changes nothing');
		assert.equal(readArchiveIndex(done).find((entry) => entry.id === '20261101-question-old-one')?.month, NOW_MONTH);
		// A flat card whose month copy holds different text stays in place and is reported: nothing is overwritten.
		writeFileSync(path.join(done, NOW_MONTH, 'twin-card-here.md'), card('Month copy'));
		writeFileSync(path.join(done, 'twin-card-here.md'), card('Flat copy'));
		utimesSync(path.join(done, 'twin-card-here.md'), new Date('2026-11-05T00:00:00Z'), new Date('2026-11-05T00:00:00Z'));
		const clash = migrateFlatArchive(done, 'root');
		assert.deepEqual(clash.conflicts, ['twin-card-here']);
		assert.match(readFileSync(path.join(done, NOW_MONTH, 'twin-card-here.md'), 'utf8'), /Month copy/);
		assert.match(readFileSync(path.join(done, 'twin-card-here.md'), 'utf8'), /Flat copy/);
	});

	test('a stop between linking a card and removing the flat name is finished by the rerun', () => {
		const root = freshRoot();
		const done = path.join(root, 'done');
		flatCard(root, '20261110-question-halfway', 'Halfway', '2026-11-10T08:00:00Z');
		// The state a crash leaves: the month copy exists (the link was made) and the flat name is still there.
		mkdirSync(path.join(done, NOW_MONTH));
		cpSync(path.join(done, '20261110-question-halfway.md'), path.join(done, NOW_MONTH, '20261110-question-halfway.md'));
		const report = migrateFlatArchive(done, 'root');
		assert.deepEqual([report.alreadyThere, existsSync(path.join(done, '20261110-question-halfway.md')), report.indexed], [1, false, 1]);
	});

	test('the server\'s start migrates (logged, idempotent) and a CLI store does not', () => {
		const root = freshRoot();
		flatCard(root, '20261105-question-flat-card', 'Flat card', '2026-11-05T09:00:00Z');
		const cli = createPendingStore({ root, dbPath: '', useDb: false });
		assert.equal(cli.readItem('20261105-question-flat-card')?.status, 'done', 'found in the flat place before any migration');
		assert.ok(existsSync(path.join(root, 'done', '20261105-question-flat-card.md')), 'a CLI moves nothing');
		const lines: string[] = [];
		const log = console.log;
		console.log = (...parts: unknown[]) => void lines.push(parts.join(' '));
		try {
			createPendingStore({ root, dbPath: '', useDb: false, migrateArchive: true }).close();
			createPendingStore({ root, dbPath: '', useDb: false, migrateArchive: true }).close();
		} finally {
			console.log = log;
		}
		assert.equal(lines.length, 1, 'logged once: the second start has nothing to do');
		assert.match(lines[0] ?? '', /moved 1 card\(s\) into month folders/);
		assert.ok(existsSync(path.join(root, 'done', NOW_MONTH, '20261105-question-flat-card.md')));
	});

	test('a path in the index never leaves done/: a hostile line is ignored', () => {
		const root = freshRoot();
		const done = path.join(root, 'done');
		writeFileSync(path.join(done, ARCHIVE_INDEX_FILE), `${JSON.stringify({ id: 'secret-file-name', title: 'x', kind: 'question', archivedAt: '2026-11-01T00:00:00Z', month: '../..' })}\n${JSON.stringify({ id: '../../etc/passwd', title: 'x', kind: 'question', archivedAt: '2026-11-01T00:00:00Z', month: '2026-11' })}\n`);
		assert.deepEqual(readArchiveIndex(done), [], 'an entry with a bad month or a bad id is dropped');
		assert.equal(findArchivedCard(done, '../../etc/passwd'), null);
		assert.equal(createPendingStore({ root, dbPath: '', useDb: false }).readItem('../../etc/passwd'), null);
	});
});

describe('a copy of the real project folder', () => {
	// The repo's own data folder (apd), copied into a temp folder and migrated there: every card is still found. Skipped where there is none (CI).
	const main = gitCheckoutOf(HOME_DIR)?.mainCheckout ?? HOME_DIR;
	const real = path.join(main, '.agents', 'dashboard', 'projects', 'apd');
	test.skipIf(!existsSync(path.join(real, 'done')))('every archived card, task and trace is still found after the migration', () => {
		const copy = path.join(tmp, 'apd-copy');
		cpSync(real, copy, { recursive: true });
		const flat = readdirSync(path.join(copy, 'done')).filter((name) => name.endsWith('.md')).map((name) => name.slice(0, -3));
		const before = new Map(flat.map((id) => [id, readFileSync(path.join(copy, 'done', `${id}.md`), 'utf8')]));
		// The real folder may already be migrated (the server migrates it at start): the cards already in the index count too.
		const indexedBefore = readArchiveIndex(path.join(copy, 'done')).length;
		const report = migrateFlatArchive(path.join(copy, 'done'), 'apd');
		assert.deepEqual(report.conflicts, []);
		assert.equal(report.moved, flat.length);
		const store = createPendingStore({ root: copy, dbPath: '', useDb: false });
		assert.equal(store.archivedCount(), indexedBefore + flat.length);
		for (const id of flat) {
			const found = defined(findArchivedCard(path.join(copy, 'done'), id), id);
			assert.equal(readFileSync(found, 'utf8'), before.get(id), `${id} is byte for byte the same`);
			assert.equal(store.readItem(id)?.status, 'done', id);
		}
		assert.equal(store.archivePage({ limit: 50 }).items.length, Math.min(50, indexedBefore + flat.length));
		assert.equal(rebuildArchiveIndex(path.join(copy, 'done'), 'apd'), indexedBefore + flat.length, 'the index rebuilds from the cards');
		console.log(`migrated a copy of projects/apd: ${flat.length} cards`);
	});
});
