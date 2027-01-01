import assert from 'node:assert/strict';
import { findArchivedCard } from '@agent-planner/core/storage/archive-index.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { ITEM_ID_RE, buildItem, makeItemId, parseItem } from '@agent-planner/core/storage/pending-core.ts';
import { createPendingStore, openSqliteIndex } from '@agent-planner/core/storage/pending-store.ts';
import type { SqliteIndex, SqlValue } from '@agent-planner/core/types/review-items.ts';
import { defined, succeeded } from '@agent-planner/test-support/values.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'dashboard-pending-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('item ids are sortable, valid file stems derived from kind and title', () => {
	const id = makeItemId({ kind: 'question', title: 'Keep the Star icon?!', now: new Date('2026-10-12T00:00:00Z') });
	assert.equal(id, '20261012-question-keep-the-star-icon');
	assert.ok(ITEM_ID_RE.test(id));
	assert.ok(!ITEM_ID_RE.test('../x'));
	assert.ok(!ITEM_ID_RE.test('a/b'));
});

test('buildItem / parseItem round-trip; bad kind and malformed files are rejected', () => {
	const raw = buildItem({ kind: 'review', title: '  Spike   verdict ', body: '## Hi', created: '2026-01-01T00:00:00Z' });
	assert.deepEqual(parseItem('x-y-z', raw), { id: 'x-y-z', kind: 'review', title: 'Spike verdict', created: '2026-01-01T00:00:00Z', trace: '', session: '', from: '', follows: '', task: '', group: '', members: [], outcome: '', reason: '', edited: '', commits: '', worktree: '', improves: [], body: '## Hi' });
	const linked = defined(parseItem('x-y-z', buildItem({ kind: 'ticket', title: 't', body: 'b', commits: 'abc1234..def5678', worktree: '2026-11-26T00:00:00Z', improves: ['imp-1', 'imp-2'] })), 'the parsed ticket');
	assert.deepEqual([linked.kind, linked.commits, linked.worktree, linked.improves], ['ticket', 'abc1234..def5678', '2026-11-26T00:00:00Z', ['imp-1', 'imp-2']]);
	const traced = defined(parseItem('x-y-z', buildItem({ kind: 'review', title: 't', body: 'b', trace: 'tr_abcdefgh12', session: 'sess-1' })), 'the parsed item');
	assert.deepEqual([traced.trace, traced.session], ['tr_abcdefgh12', 'sess-1']);
	assert.throws(() => buildItem({ kind: 'note', title: 't', body: 'b' }));
	assert.throws(() => buildItem({ kind: 'review', title: ' ', body: 'b' }));
	// `report` was the old name of `review`: old files and old callers keep working.
	assert.equal(parseItem('x-y-z', '---\nkind: report\ntitle: Old\n---\nb')?.kind, 'review');
	assert.match(buildItem({ kind: 'report', title: 'Old', body: 'b' }), /kind: review/);
	assert.equal(parseItem('x-y-z', 'no front matter'), null);
	assert.equal(parseItem('x-y-z', '---\nkind: nope\ntitle: t\n---\nb'), null);
});

test('store: add -> scan -> move persists in sqlite and survives reopen', () => {
	const dbPath = path.join(dir, 'a.db');
	const store = createPendingStore({ root: dir, dbPath });
	const id = store.addItem({ kind: 'question', title: 'Pick one', body: 'Which?' });
	assert.equal(store.addItem({ kind: 'question', title: 'Pick one', body: 'again' }), `${id}-2`, 'same title gets a suffix, never overwrites');
	assert.deepEqual(store.scanWithArchive().map((item) => item.status), ['pending', 'pending']);
	assert.equal(store.moveToPickup(id).ok, true);
	assert.equal(store.moveToPickup(id).status, 404);
	assert.equal(store.moveToPickup('../etc').status, 400);
	assert.equal(store.markDone(`${id}-2`).status, 404, 'unreviewed (still pending) items cannot be archived');
	assert.equal(store.markDone('../etc').status, 400);
	assert.equal(store.markDone(id).ok, true);
	assert.equal(store.markDone(id).status, 404);
	store.close();

	const reopened = createPendingStore({ root: dir, dbPath });
	const moved = defined(reopened.scanWithArchive().find((item) => item.id === id), 'the moved item');
	assert.equal(moved.status, 'done');
	assert.ok(moved.archivedAt, 'the archive index records when it was archived');
	reopened.close();
});

const item = (title: string) => `---\nkind: question\ntitle: ${title}\n---\nBody\n`;
const freshRoot = (name: string) => {
	const root = mkdtempSync(path.join(dir, `${name}-`));
	for (const folder of ['pending', 'pickup', 'done']) mkdirSync(path.join(root, folder));
	return root;
};

test('moves never overwrite an existing pickup or done file', () => {
	const root = freshRoot('nooverwrite');
	const store = createPendingStore({ root, dbPath: '', useDb: false });
	const id = '20260101-question-dup-item';
	writeFileSync(path.join(root, 'pending', `${id}.md`), item('New'));
	writeFileSync(path.join(root, 'pickup', `${id}.md`), item('Existing pickup'));
	assert.equal(store.moveToPickup(id).status, 409);
	assert.match(readFileSync(path.join(root, 'pickup', `${id}.md`), 'utf8'), /Existing pickup/);
	assert.ok(existsSync(path.join(root, 'pending', `${id}.md`)), 'source untouched on refusal');
	writeFileSync(path.join(root, 'done', `${id}.md`), item('Existing done'));
	assert.equal(store.markDone(id).status, 409);
	assert.match(readFileSync((findArchivedCard(path.join(root, 'done'), id) ?? 'no-card'), 'utf8'), /Existing done/);
	assert.ok(existsSync(path.join(root, 'pickup', `${id}.md`)));
});

test('an edit in place (an editor, sed -i) shows on the next scan', () => {
	const root = freshRoot('inplace');
	const store = createPendingStore({ root, dbPath: '', useDb: false });
	const id = '20260101-review-edit-in-place';
	const file = path.join(root, 'pending', `${id}.md`);
	writeFileSync(file, item('Old body'));
	const title = () => store.scanWithArchive().find((entry) => entry.id === id)?.title;
	assert.equal(title(), 'Old body');
	writeFileSync(file, item('New body, longer than the old one'));
	assert.equal(title(), 'New body, longer than the old one');
});

test('updatePendingItem keeps every front matter field it does not change (a task link, a follow-up)', () => {
	const root = freshRoot('update-keeps');
	const store = createPendingStore({ root, dbPath: '', useDb: false });
	const id = store.addItem({ kind: 'question', title: 'Card stopped', body: 'first', trace: 'tr_a', session: 's', task: 'v-1', follows: '20260101-review-earlier' });
	assert.equal(store.updatePendingItem(id, { body: 'second' }), true);
	const updated = defined(store.readItem(id), 'the updated item');
	assert.equal(updated.body.trim(), 'second');
	assert.equal(updated.task, 'v-1');
	assert.equal(updated.follows, '20260101-review-earlier');
	assert.equal(updated.trace, 'tr_a');
});

test('symlinks and non-regular files in the folders are ignored and never moved', () => {
	const root = freshRoot('symlink');
	const outside = path.join(root, 'outside.md');
	writeFileSync(outside, item('Outside'));
	symlinkSync(outside, path.join(root, 'pending', '20260101-question-linked.md'));
	mkdirSync(path.join(root, 'pending', '20260101-question-adir.md'));
	writeFileSync(path.join(root, 'pending', '20260101-question-real.md'), item('Real'));
	const store = createPendingStore({ root, dbPath: '', useDb: false });
	assert.deepEqual(store.scanWithArchive().map((entry) => entry.id), ['20260101-question-real']);
	assert.equal(store.moveToPickup('20260101-question-linked').status, 404);
	assert.equal(store.moveToPickup('20260101-question-adir').status, 404);
	assert.ok(!existsSync(path.join(root, 'pickup', '20260101-question-linked.md')));
});

test('a database failure after the file moved still succeeds and the next scan reconciles', () => {
	const root = freshRoot('faildb');
	const real = openSqliteIndex(path.join(root, 'x.db'));
	let failWrites = false;
	const flaky: SqliteIndex = {
		exec: (sql: string) => real.exec(sql),
		get: (sql: string, params?: SqlValue[]) => real.get(sql, params),
		all: (sql: string, params?: SqlValue[]) => real.all(sql, params),
		close: () => real.close(),
		run: (sql: string, params?: SqlValue[]) => {
			if (failWrites) throw new Error('disk I/O error');
			return real.run(sql, params);
		},
	};
	const store = createPendingStore({ root, dbPath: '', database: flaky });
	const id = '20260101-question-flaky-item';
	writeFileSync(path.join(root, 'pending', `${id}.md`), item('Flaky'));
	assert.equal(store.scanWithArchive()[0]?.status, 'pending');
	failWrites = true;
	assert.equal(store.moveToPickup(id).ok, true);
	assert.ok(existsSync(path.join(root, 'pickup', `${id}.md`)) && !existsSync(path.join(root, 'pending', `${id}.md`)));
	failWrites = false;
	const reconciled = defined(store.scanWithArchive()[0], 'the reconciled item');
	assert.equal(reconciled.status, 'pickup');
	assert.ok(reconciled.movedAt, 'moved_at filled in by the reconciling scan');
	store.close();
});

test('moveToReview undoes a move to pickup or an archive, and never overwrites', () => {
	const root = mkdtempSync(path.join(dir, 'undo-'));
	const store = createPendingStore({ root, dbPath: path.join(root, 'u.db') });
	const id = store.addItem({ kind: 'question', title: 'Undo me', body: 'x' });
	assert.equal(store.moveToReview(id).status, 404, 'still pending: nothing to undo');
	assert.ok(store.moveToPickup(id).ok);
	assert.equal(store.moveToReview('../x').status, 400);
	assert.ok(store.moveToReview(id).ok);
	assert.equal(store.scanWithArchive().find((item) => item.id === id)?.status, 'pending');
	assert.equal(store.scanWithArchive().find((item) => item.id === id)?.movedAt, null);
	assert.ok(store.moveToPickup(id).ok, 'the move can be redone');
	writeFileSync(path.join(root, 'pending', `${id}.md`), '---\nkind: report\ntitle: Dup\n---\nx');
	assert.equal(store.moveToReview(id).status, 409, 'never replaces an item in review');
	rmSync(path.join(root, 'pending', `${id}.md`));
	assert.ok(store.markDone(id).ok);
	assert.ok(store.moveToReview(id).ok, 'an item archived by mistake can be restored to review');
	assert.equal(store.scanWithArchive().find((item) => item.id === id)?.status, 'pending');
	assert.equal(store.moveToReview(id).status, 404, 'now it is in review: nothing to undo');
	store.close();
});

test('addItem never reuses an id: unique across pending, pickup, done and the attachments folder', () => {
	const root = mkdtempSync(path.join(dir, 'unique-'));
	const store = createPendingStore({ root, dbPath: path.join(root, 'u.db') });
	const title = 'Claim bAXS badge: keep tera dark style or restore the old solid pills for the status column?';
	const first = store.addItem({ kind: 'question', title, body: 'one' });
	assert.ok(store.moveToPickup(first).ok);
	assert.ok(store.markDone(first).ok);
	const second = store.addItem({ kind: 'question', title, body: 'two' });
	assert.equal(second, `${first}-2`, 'a new item whose title matches an archived one gets a new id');
	assert.match(readFileSync((findArchivedCard(path.join(root, 'done'), first) ?? 'no-card'), 'utf8'), /one/, 'the archived item is untouched');
	assert.match(readFileSync(path.join(root, 'pending', `${second}.md`), 'utf8'), /two/);
	mkdirSync(path.join(root, 'attachments', `${first}-3`), { recursive: true });
	assert.equal(store.addItem({ kind: 'question', title, body: 'three' }), `${first}-4`, 'an id with an attachments folder is taken too');
	assert.equal(new Set(store.scanWithArchive().map((item) => item.id)).size, store.scanWithArchive().length, 'no two items share an id');
	store.close();
});

test('discard: pending -> archive marked discarded (never via pickup); restoring clears the mark; other states refused', () => {
	const root = mkdtempSync(path.join(dir, 'discard-'));
	const store = createPendingStore({ root, dbPath: path.join(root, 'd.db') });
	const id = store.addItem({ kind: 'question', title: 'Drop me', body: 'b', trace: 'tr_discardtr01' });
	assert.equal(store.discard('../x').status, 400);
	assert.equal(store.discard('20260101-question-nope').status, 404);
	const result = succeeded(store.discard(id));
	assert.deepEqual([result.ok, result.title, result.trace], [true, 'Drop me', 'tr_discardtr01']);
	assert.ok(!existsSync(path.join(root, 'pending', `${id}.md`)) && existsSync((findArchivedCard(path.join(root, 'done'), id) ?? 'no-card')));
	const archived = defined(store.scanWithArchive().find((item) => item.id === id), 'the archived item');
	assert.deepEqual([archived.status, archived.outcome], ['done', 'discarded']);
	assert.equal(store.discard(id).status, 404, 'a second discard has nothing in pending');
	assert.ok(store.moveToReview(id).ok);
	const back = defined(store.scanWithArchive().find((item) => item.id === id), 'the restored item');
	assert.deepEqual([back.status, back.outcome], ['pending', ''], 'restored as a live item');
	assert.ok(store.moveToPickup(id).ok);
	assert.equal(store.discard(id).status, 404, 'an item already in pickup cannot be discarded');
	writeFileSync(path.join(root, 'done', `${id}-x.md`), 'x');
	store.close();
});
