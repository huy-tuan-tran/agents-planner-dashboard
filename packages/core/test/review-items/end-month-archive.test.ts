// The end-month rule for the archive (the user, 2026-12-09: "task shouldn't belong in 2 archive month, only end month"): a board task lives in exactly one
// board-archive/YYYY-MM.json and an archived card in exactly one done/YYYY-MM/ folder, the month of its last change; a duplicate left by a stop or an old
// version is settled at the server's start, keeping the latest.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { appendArchiveEntry, dedupeArchivedCards, monthOfTime, readArchiveIndex } from '@agent-planner/core/storage/archive-index.ts';
import { archivedTaskIds, dedupeBoardArchive, readArchivedTask, shortTask, writeBoardArchive } from '@agent-planner/core/storage/board-archive.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-endmonth-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const folder = (): string => {
	counter += 1;
	const dir = path.join(tmp, `case-${counter}`);
	mkdirSync(dir, { recursive: true });
	return dir;
};

const task = (id: string, updatedAt: string, outcome = 'o'): ManifestTask => ({ id, wave: null, phase: 'P1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'done', outcome, evidence: 'e', verified_by_coordinator: false, updatedAt }) as ManifestTask;
/** The month of a task's done time (its `updatedAt`, UTC). */
const doneMonthOf = (row: ManifestTask): string => new Date(row.updatedAt ?? '').toISOString().slice(0, 7);
// The age rule moved to storage/archive-policy.ts (a window from the last activity, not a week count): these cases test the writers, so each given task is a candidate.
const candidatesOf = (rows: ManifestTask[], _now: Date) => rows.map((row) => ({ id: row.id, month: doneMonthOf(row), task: row, state: null }));
const monthFiles = (plan: string): string[] => (existsSync(path.join(plan, 'board-archive')) ? readdirSync(path.join(plan, 'board-archive')).sort() : []);
const idsIn = (plan: string, file: string): string[] => Object.keys((JSON.parse(readFileSync(path.join(plan, 'board-archive', file), 'utf8')) as { tasks: object }).tasks).sort();

describe('the board archive: a task lives in one month file, the month of its last change', () => {
	test('done in October, sent back, done again in December: one entry, in December, and the short row names December', () => {
		const plan = folder();
		const first = task('1-1', '2026-10-05T10:00:00.000Z', 'first time');
		writeBoardArchive(plan, candidatesOf([first], new Date('2026-12-09T00:00:00Z')), new Date('2026-12-09T00:00:00Z'));
		assert.deepEqual(monthFiles(plan), ['2026-10.json']);
		// Sent back in November (the board gets its full row back and loses the mark), done again in December, archived again later.
		const second = task('1-1', '2026-12-01T10:00:00.000Z', 'second time');
		const candidates = candidatesOf([second], new Date('2027-02-01T00:00:00Z'));
		assert.equal(shortTask(second, candidates[0]?.month ?? '').archived, '2026-12', 'the short row names the one month');
		writeBoardArchive(plan, candidates, new Date('2027-02-01T00:00:00Z'));
		assert.deepEqual(monthFiles(plan), ['2026-12.json'], 'the October file held only that task and is gone');
		assert.equal(readArchivedTask(plan, '1-1', '2026-12')?.plan.outcome, 'second time');
		assert.deepEqual([...archivedTaskIds(plan)], [['1-1', '2026-12']]);
	});

	test('an October file that also holds other tasks keeps them when one task moves to December', () => {
		const plan = folder();
		writeBoardArchive(plan, candidatesOf([task('1-1', '2026-10-05T10:00:00.000Z'), task('1-2', '2026-10-06T10:00:00.000Z')], new Date('2026-12-09T00:00:00Z')));
		writeBoardArchive(plan, candidatesOf([task('1-1', '2026-12-01T10:00:00.000Z', 'again')], new Date('2027-02-01T00:00:00Z')));
		assert.deepEqual(monthFiles(plan), ['2026-10.json', '2026-12.json']);
		assert.deepEqual(idsIn(plan, '2026-10.json'), ['1-2']);
		assert.deepEqual(idsIn(plan, '2026-12.json'), ['1-1']);
	});

	test('archived twice in the same month: one entry, the second row replaces the first', () => {
		const plan = folder();
		writeBoardArchive(plan, candidatesOf([task('2-1', '2026-10-05T10:00:00.000Z', 'v1')], new Date('2026-12-09T00:00:00Z')));
		writeBoardArchive(plan, candidatesOf([task('2-1', '2026-10-20T10:00:00.000Z', 'v2')], new Date('2026-12-10T00:00:00Z')));
		assert.deepEqual(monthFiles(plan), ['2026-10.json']);
		assert.deepEqual(idsIn(plan, '2026-10.json'), ['2-1']);
		assert.equal(readArchivedTask(plan, '2-1', '2026-10')?.plan.outcome, 'v2');
	});

	test('the server\'s start check: a task in two month files keeps the newest and loses the other; identical rows are reported as identical', () => {
		const plan = folder();
		mkdirSync(path.join(plan, 'board-archive'), { recursive: true });
		const row = (outcome: string, archivedAt: string) => ({ plan: task('3-1', '2026-10-05T10:00:00.000Z', outcome), state: null, archivedAt });
		writeFileSync(path.join(plan, 'board-archive', '2026-10.json'), JSON.stringify({ tasks: { '3-1': row('old', '2026-11-01T00:00:00.000Z'), '3-2': row('stays', '2026-11-01T00:00:00.000Z') } }));
		writeFileSync(path.join(plan, 'board-archive', '2026-12.json'), JSON.stringify({ tasks: { '3-1': row('new', '2026-12-20T00:00:00.000Z') } }));
		const found = dedupeBoardArchive(plan);
		assert.deepEqual(found.map((entry) => [entry.id, entry.kept, entry.removed, entry.identical]), [['3-1', '2026-12', ['2026-10'], false]]);
		assert.deepEqual(idsIn(plan, '2026-10.json'), ['3-2']);
		assert.equal(readArchivedTask(plan, '3-1')?.plan.outcome, 'new');
		assert.deepEqual(dedupeBoardArchive(plan), [], 'a second run finds nothing');

		const same = folder();
		mkdirSync(path.join(same, 'board-archive'), { recursive: true });
		const identical = JSON.stringify({ tasks: { '4-1': row('same', '2026-11-01T00:00:00.000Z') } });
		writeFileSync(path.join(same, 'board-archive', '2026-11.json'), identical);
		writeFileSync(path.join(same, 'board-archive', '2026-12.json'), identical);
		const result = dedupeBoardArchive(same);
		assert.equal(result[0]?.identical, true);
		assert.equal(monthFiles(same).length, 1);
	});
});

describe('archived cards: one month folder, one index entry', () => {
	const cardText = (title: string): string => `---\nkind: question\ntitle: ${title}\n---\nbody of ${title}\n`;
	const oldMonth = '2020-10';

	test('archived in an old month, moved back to review, archived again now: one file in the current month\'s folder and one index entry', () => {
		const root = folder();
		const store = createPendingStore({ root, useDb: false });
		const id = '20201005-question-moved-around';
		mkdirSync(path.join(root, 'done', oldMonth), { recursive: true });
		writeFileSync(path.join(root, 'done', oldMonth, `${id}.md`), cardText('Moved around'));
		appendArchiveEntry(path.join(root, 'done'), { id, title: 'Moved around', kind: 'question', archivedAt: '2020-10-05T10:00:00.000Z', trace: '', task: '', outcome: '', scope: 'p', month: oldMonth });
		assert.equal(store.moveToReview(id).ok, true);
		assert.equal(store.moveToPickup(id).ok, true);
		assert.equal(store.markDone(id).ok, true);
		const now = monthOfTime(new Date().toISOString());
		assert.ok(existsSync(path.join(root, 'done', now, `${id}.md`)));
		assert.ok(!existsSync(path.join(root, 'done', oldMonth, `${id}.md`)), 'not in two folders');
		const entries = readArchiveIndex(path.join(root, 'done')).filter((entry) => entry.id === id);
		assert.equal(entries.length, 1);
		assert.equal(entries[0]?.month, now);
	});

	test('a duplicate in two month folders is settled at the start (the folder the index names, else the newest): the older copy goes, the index keeps one entry', () => {
		const root = folder();
		const doneDir = path.join(root, 'done');
		const id = '20201005-question-two-places';
		for (const [month, title] of [['2020-10', 'Older'], ['2020-11', 'Newer']] as const) {
			mkdirSync(path.join(doneDir, month), { recursive: true });
			writeFileSync(path.join(doneDir, month, `${id}.md`), cardText(title));
		}
		utimesSync(path.join(doneDir, '2020-10', `${id}.md`), new Date('2020-10-05T00:00:00Z'), new Date('2020-10-05T00:00:00Z'));
		utimesSync(path.join(doneDir, '2020-11', `${id}.md`), new Date('2020-11-05T00:00:00Z'), new Date('2020-11-05T00:00:00Z'));
		appendArchiveEntry(doneDir, { id, title: 'Newer', kind: 'question', archivedAt: '2020-11-05T00:00:00.000Z', trace: '', task: '', outcome: '', scope: 'p', month: '2020-11' });
		const found = dedupeArchivedCards(doneDir, 'p');
		assert.deepEqual(found.map((entry) => [entry.id, entry.kept, entry.removed, entry.identical]), [[id, '2020-11', ['2020-10'], false]]);
		assert.ok(!existsSync(path.join(doneDir, '2020-10', `${id}.md`)));
		assert.ok(existsSync(path.join(doneDir, '2020-11', `${id}.md`)));
		assert.equal(readArchiveIndex(doneDir).filter((entry) => entry.id === id).length, 1);
		assert.deepEqual(dedupeArchivedCards(doneDir, 'p'), []);

		// Without an index line, the newest copy wins; identical copies are reported as identical.
		const other = folder();
		const otherDone = path.join(other, 'done');
		for (const month of ['2020-08', '2020-09']) {
			mkdirSync(path.join(otherDone, month), { recursive: true });
			writeFileSync(path.join(otherDone, month, `${id}.md`), cardText('Same'));
		}
		utimesSync(path.join(otherDone, '2020-08', `${id}.md`), new Date('2020-08-05T00:00:00Z'), new Date('2020-08-05T00:00:00Z'));
		const result = dedupeArchivedCards(otherDone, 'p');
		assert.deepEqual([result[0]?.kept, result[0]?.identical], ['2020-09', true]);
		assert.equal(readdirSync(otherDone).filter((name) => /^\d{4}-\d{2}$/.test(name) && existsSync(path.join(otherDone, name, `${id}.md`))).length, 1);
	});

	test('the store\'s start runs the same check, so a duplicate left by a stop is gone once the server is up', () => {
		const root = folder();
		const id = '20201005-question-start-check';
		for (const month of ['2020-10', '2020-11']) {
			mkdirSync(path.join(root, 'done', month), { recursive: true });
			writeFileSync(path.join(root, 'done', month, `${id}.md`), cardText('Start check'));
		}
		utimesSync(path.join(root, 'done', '2020-10', `${id}.md`), new Date('2020-10-05T00:00:00Z'), new Date('2020-10-05T00:00:00Z'));
		const store = createPendingStore({ root, useDb: false, migrateArchive: true });
		assert.equal(store.archivedCount(), 1);
		assert.ok(existsSync(path.join(root, 'done', '2020-11', `${id}.md`)) && !existsSync(path.join(root, 'done', '2020-10', `${id}.md`)));
	});
});
