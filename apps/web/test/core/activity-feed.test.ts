// What Live activity shows, decided without the DOM (apps/web/ui/activity/activity-feed.ts): the rows, the "active, last change ..." line,
// the alerts button and the wording of the alerts and the tab title.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { ActivityEntry, FileActivityEntry } from '../../ui/lib/types.ts';
import { ACTIVE_WINDOW_MS, BURST_COOLDOWN_MS, BURST_DELAY_MS, SHOWN_GROUPS, activityRows, ago, alertButtonView, burstAlertBody, burstDelay, feedStatus, noteAlertTitle, tabTitle } from '../../ui/activity/activity-feed.ts';
import type { FileRow, FilesRow, NoteRow } from '../../ui/activity/activity-feed.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const file = (id: number, p: string, seconds: number, kind: FileActivityEntry['kind'] = 'changed'): FileActivityEntry => ({ id, kind, path: p, at: at(seconds) });
const note = (id: number, kind: string, text: string, seconds: number): ActivityEntry => ({ id, kind, text, at: at(seconds) });

test('a lone file change is a file row, a semantic event is a note row, both newest first', () => {
	const rows = activityRows([file(1, 'src/a.ts', 0), note(2, 'pending', 'New report', 1), file(3, 'src/b.ts', 20, 'removed')]);
	assert.deepEqual(rows.map((row) => row.shape), ['file', 'note', 'file']);
	const [newest, middle] = rows;
	assert.deepEqual(newest, { key: 3, lastId: 3, lastAt: at(20), dataKind: 'files', shape: 'file', kind: 'removed', path: 'src/b.ts' } satisfies FileRow);
	assert.deepEqual(middle, { key: 2, lastId: 2, lastAt: at(1), dataKind: 'pending', shape: 'note', kind: 'pending', text: 'New report' } satisfies NoteRow);
});

test('a burst in one folder is one row that names its folder, its count and its removed files', () => {
	const rows = activityRows([file(1, 'src/ui/a.tsx', 0), file(2, 'src/ui/b.tsx', 1, 'removed'), file(3, 'src/ui/c.tsx', 2)]);
	assert.equal(rows.length, 1);
	const row = defined(rows[0], 'the burst row') as FilesRow;
	assert.equal(row.shape, 'files');
	assert.equal(row.dataKind, 'files');
	assert.equal(row.label, '3 files in src/ui (1 removed)');
	assert.deepEqual(row.lines, ['src/ui/a.tsx', '- src/ui/b.tsx', 'src/ui/c.tsx']);
	assert.equal(row.lastId, 3);
	assert.equal(row.lastAt, at(2));
});

test('a burst without a removed file leaves the label bare, and a file touched twice counts once', () => {
	const [row] = activityRows([file(1, 'src/a.ts', 0), file(2, 'src/b.ts', 1), file(3, 'src/a.ts', 2)]);
	assert.equal((row as FilesRow).label, '2 files in src');
	assert.deepEqual((row as FilesRow).lines, ['src/a.ts', 'src/b.ts']);
});

test('a file row carries its repo, and a burst never mixes repos even in the same folder', () => {
	const inRepo = (id: number, p: string, seconds: number, repo: string): FileActivityEntry => ({ ...file(id, p, seconds), repo });
	const rows = activityRows([inRepo(1, 'src/a.ts', 0, 'fe'), inRepo(2, 'src/b.ts', 1, 'fe'), inRepo(3, 'src/a.ts', 2, 'server')]);
	assert.deepEqual(rows.map((row) => [row.shape, row.repo]), [['file', 'server'], ['files', 'fe']]);
	assert.equal((rows[1] as FilesRow).label, '2 files in src');
	assert.ok(!('repo' in defined(activityRows([file(1, 'src/a.ts', 0)])[0], 'the row')), 'a dashboard whose projects list no repos shows no tag');
});

test('a row keeps its key while its burst grows, and takes the newest event as lastId (that is what flashes it again)', () => {
	const before = defined(activityRows([file(1, 'src/a.ts', 0), file(2, 'src/b.ts', 1)])[0], 'the row');
	const after = defined(activityRows([file(1, 'src/a.ts', 0), file(2, 'src/b.ts', 1), file(3, 'src/c.ts', 2)])[0], 'the grown row');
	assert.equal(before.key, 1);
	assert.equal(after.key, before.key);
	assert.equal(before.lastId, 2);
	assert.equal(after.lastId, 3);
});

test('every row has its own key, and only the newest SHOWN_GROUPS groups are listed', () => {
	const entries = Array.from({ length: SHOWN_GROUPS + 10 }, (_, index) => note(index + 1, 'main', `status ${index}`, index));
	const rows = activityRows(entries);
	assert.equal(rows.length, SHOWN_GROUPS);
	assert.equal(new Set(rows.map((row) => row.key)).size, SHOWN_GROUPS);
	assert.equal(rows[0]?.key, SHOWN_GROUPS + 10, 'newest first');
	assert.deepEqual(activityRows([]), []);
});

test('ago: just now, seconds, minutes, hours; a clock ahead of the entry never goes negative', () => {
	assert.equal(ago(-5000), 'just now');
	assert.equal(ago(1400), 'just now');
	assert.equal(ago(2000), '2s ago');
	assert.equal(ago(59000), '59s ago');
	assert.equal(ago(60000), '1m ago');
	assert.equal(ago(59 * 60000), '59m ago');
	assert.equal(ago(2 * 3600000), '2h ago');
});

test('the status line: quiet with nothing seen, active inside the window, "quiet for" after it', () => {
	const now = Date.parse(at(1000));
	assert.deepEqual(feedStatus(undefined, now), { active: false, label: 'quiet' });
	assert.deepEqual(feedStatus(at(1000), now), { active: true, label: 'active, last change just now' });
	assert.deepEqual(feedStatus(at(990), now), { active: true, label: 'active, last change 10s ago' });
	assert.equal(feedStatus(new Date(now - ACTIVE_WINDOW_MS + 1).toISOString(), now).active, true);
	assert.deepEqual(feedStatus(new Date(now - ACTIVE_WINDOW_MS).toISOString(), now), { active: false, label: 'quiet for 30s' });
	assert.deepEqual(feedStatus(at(1000 - 300), now), { active: false, label: 'quiet for 5m' });
});

test('the alerts button: unsupported is disabled, on needs both the choice and the permission, denied says so', () => {
	assert.deepEqual(alertButtonView('unsupported', true), { label: 'Alerts unsupported', pressed: false, disabled: true });
	assert.deepEqual(alertButtonView('granted', true), { label: 'Desktop alerts: on', pressed: true, disabled: false });
	assert.deepEqual(alertButtonView('granted', false), { label: 'Enable desktop alerts', pressed: false, disabled: false });
	assert.deepEqual(alertButtonView('default', true), { label: 'Enable desktop alerts', pressed: false, disabled: false });
	assert.deepEqual(alertButtonView('denied', true), { label: 'Alerts blocked by browser', pressed: false, disabled: false });
});

test('the alert wording names each kind of event, and any other kind is a worker update', () => {
	assert.equal(noteAlertTitle('pending'), 'New item to review');
	assert.equal(noteAlertTitle('reply'), 'Coordinator replied');
	assert.equal(noteAlertTitle('main'), 'Main session status');
	assert.equal(noteAlertTitle('discard'), 'Item discarded');
	assert.equal(noteAlertTitle('worker'), 'Worker update');
});

test('a burst alert counts the distinct files and names up to three top folders', () => {
	assert.equal(burstAlertBody(['src/ui/a.ts', 'src/ui/b.ts', 'src/ui/a.ts', 'docs/x.md']), '3 files in src/ui, docs/x.md');
	assert.equal(burstAlertBody(['README.md']), '1 file in README.md');
	assert.equal(burstAlertBody(['a/1/x', 'b/1/x', 'c/1/x', 'd/1/x']), '4 files in a/1, b/1, c/1');
});

test('a burst alert waits BURST_DELAY_MS, longer when the last one was recent', () => {
	assert.equal(burstDelay(100000, 0), BURST_DELAY_MS, 'no alert for long: the plain delay');
	assert.equal(burstDelay(100000, 100000), BURST_COOLDOWN_MS, 'one just now: the whole cooldown');
	assert.equal(burstDelay(100000, 100000 - 10000), BURST_COOLDOWN_MS - 10000);
	assert.equal(burstDelay(100000, 100000 - BURST_COOLDOWN_MS + 1000), BURST_DELAY_MS, 'never below the plain delay');
});

test('the tab title carries one count: the chat\'s waiting cards and the unseen activity add up, never two prefixes', () => {
	assert.equal(tabTitle('Demo - Dashboard', { waiting: 0, unseen: 0 }), 'Demo - Dashboard');
	assert.equal(tabTitle('Demo - Dashboard', { waiting: 0, unseen: 3 }), '(3) Demo - Dashboard');
	assert.equal(tabTitle('Demo - Dashboard', { waiting: 2, unseen: 0 }), '(2) Demo - Dashboard');
	assert.equal(tabTitle('Demo - Dashboard', { waiting: 1, unseen: 1 }), '(2) Demo - Dashboard', 'a hidden tab with a card and an unseen event');
});
