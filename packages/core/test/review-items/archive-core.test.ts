// The archive core (specs/core/archive.md): the window rule of storage/archive-policy.ts and the mover of storage/archive.ts. The cases are the edge cases of
// the data-lifecycle matrix, case 11. A fake clock (the `now` argument) and UTC throughout; the TZ cases run the same scenario under two zones.
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { archiveMoves, isArchivable, latestActiveWindow, oneMonthBefore } from '@agent-planner/core/storage/archive-policy.ts';
import { archiveGroup, listArchived, restoreArchived, type ArchiveGroup } from '@agent-planner/core/storage/archive.ts';
import { appendArchiveEntry, readArchiveIndex } from '@agent-planner/core/storage/archive-index.ts';
import { archivedTaskIds, readArchivedTask, writeBoardArchive } from '@agent-planner/core/storage/board-archive.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-archive-core-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;

const at = (iso: string): number => Date.parse(iso);
const task = (id: string, updatedAt: string, status: ManifestTask['status'] = 'done', outcome = `outcome of ${id}`): ManifestTask => ({ id, wave: null, phase: 'P1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: ['a.ts'], acceptance_gates: ['g'], status, outcome, evidence: 'e', verified_by_coordinator: false, updatedAt }) as ManifestTask;

/** A plan folder with a board; returns the folder and the one-scope group the archive runs over. */
function plan(tasks: ManifestTask[]): { folder: string; group: ArchiveGroup } {
	counter += 1;
	const folder = path.join(tmp, `plan-${counter}`);
	mkdirSync(path.join(folder, 'done'), { recursive: true });
	mkdirSync(path.join(folder, 'pending'), { recursive: true });
	writeFileSync(path.join(folder, 'plan.json'), JSON.stringify({ tasks }, null, 2));
	writeFileSync(path.join(folder, 'state.json'), JSON.stringify({ meta: {}, tasks: tasks.map((row) => ({ id: row.id, title: row.title, status: row.status, note: row.outcome, updatedAt: row.updatedAt })), findings: [], log: [] }, null, 2));
	return { folder, group: { name: `plan p${counter}`, scopes: [{ kind: 'plan', id: `p${counter}`, folder }] } };
}
const board = (folder: string): ManifestTask[] => (JSON.parse(readFileSync(path.join(folder, 'plan.json'), 'utf8')) as { tasks: ManifestTask[] }).tasks;
const boardMonths = (folder: string): string[] => (existsSync(path.join(folder, 'board-archive')) ? readdirSync(path.join(folder, 'board-archive')).sort() : []);

function card(folder: string, id: string, month: string, archivedAt: string, kind = 'review'): void {
	mkdirSync(path.join(folder, 'done', month), { recursive: true });
	writeFileSync(path.join(folder, 'done', month, `${id}.md`), `---\nkind: ${kind}\ntitle: Card ${id}\n---\nbody of ${id}\n`);
	appendArchiveEntry(path.join(folder, 'done'), { id, title: `Card ${id}`, kind, archivedAt, trace: '', task: '', outcome: '', scope: 'p', month });
}

describe('the window: the month that ends at the last activity', () => {
	test('one month before keeps the day and the time; a day the earlier month lacks becomes its last day', () => {
		assert.equal(new Date(oneMonthBefore(at('2027-03-31T10:20:30.000Z'))).toISOString(), '2027-02-28T10:20:30.000Z');
		assert.equal(new Date(oneMonthBefore(at('2028-03-31T10:20:30.000Z'))).toISOString(), '2028-02-29T10:20:30.000Z', '2028 is a leap year');
		assert.equal(new Date(oneMonthBefore(at('2028-03-29T00:00:00.000Z'))).toISOString(), '2028-02-29T00:00:00.000Z');
		assert.equal(new Date(oneMonthBefore(at('2027-03-29T00:00:00.000Z'))).toISOString(), '2027-02-28T00:00:00.000Z');
		assert.equal(new Date(oneMonthBefore(at('2027-01-15T12:00:00.000Z'))).toISOString(), '2026-12-15T12:00:00.000Z', 'across the year');
		assert.equal(new Date(oneMonthBefore(at('2026-12-31T23:59:59.999Z'))).toISOString(), '2026-11-30T23:59:59.999Z');
	});

	test('last activity on Mar 31 and on Feb 28 / Feb 29 (2028): the window start follows the calendar, an item the day before it moves and the day itself stays', () => {
		const cases: [string, string][] = [
			['2027-03-31T12:00:00.000Z', '2027-02-28T12:00:00.000Z'],
			['2028-03-31T12:00:00.000Z', '2028-02-29T12:00:00.000Z'],
			['2027-02-28T12:00:00.000Z', '2027-01-28T12:00:00.000Z'],
			['2028-02-29T12:00:00.000Z', '2028-01-29T12:00:00.000Z'],
		];
		for (const [last, start] of cases) {
			const window = latestActiveWindow(at(last));
			assert.equal(new Date(window?.startMs ?? 0).toISOString(), start);
			const before = new Date(at(start) - 1).toISOString();
			assert.deepEqual(archiveMoves([{ kind: 'task', id: 'a', lastChange: before, finished: true }, { kind: 'task', id: 'b', lastChange: start, finished: true }], at(last)).map((move) => move.id), ['a'], `${last}: one ms before the start moves, the start itself stays`);
		}
	});

	test('an item exactly at the window edge is live; one millisecond older is archivable', () => {
		const window = latestActiveWindow(at('2026-12-09T08:00:00.000Z'));
		assert.equal(isArchivable({ kind: 'task', id: 'x', lastChange: '2026-11-09T08:00:00.000Z', finished: true }, window), false);
		assert.equal(isArchivable({ kind: 'task', id: 'x', lastChange: '2026-11-09T07:59:59.999Z', finished: true }, window), true);
	});

	test('open, waiting and ask items are never archivable, whatever their age; no activity means no window', () => {
		const window = latestActiveWindow(at('2026-12-09T08:00:00.000Z'));
		const old = '2020-01-01T00:00:00.000Z';
		assert.equal(isArchivable({ kind: 'task', id: 'x', lastChange: old, finished: false }, window), false);
		assert.equal(isArchivable({ kind: 'task', id: 'x', lastChange: old, finished: true, waiting: true }, window), false);
		assert.equal(isArchivable({ kind: 'card', id: 'x', lastChange: old, finished: true, cardKind: 'ask' }, window), false);
		assert.equal(isArchivable({ kind: 'card', id: 'x', lastChange: old, finished: true, cardKind: 'review' }, window), true);
		assert.equal(latestActiveWindow(null), null);
		assert.deepEqual(archiveMoves([{ kind: 'task', id: 'x', lastChange: old, finished: true }], null), []);
	});
});

describe('the archive of a plan: no count, the latest active month stays live', () => {
	const NOW = new Date('2027-05-01T00:00:00.000Z');

	test('everything in the latest active month stays live, however many items it holds; older done tasks go to the month of their own change', () => {
		const rows = [task('1-1', '2026-09-10T10:00:00.000Z'), task('1-2', '2026-10-20T10:00:00.000Z')];
		for (let index = 0; index < 40; index += 1) rows.push(task(`2-${index}`, `2026-12-${String(10 + (index % 15)).padStart(2, '0')}T10:00:00.000Z`));
		const { folder, group } = plan(rows);
		const report = archiveGroup(group, { now: NOW });
		assert.deepEqual(report.moves.filter((move) => move.kind === 'task').map((move) => [move.id, move.month]), [['1-1', '2026-09'], ['1-2', '2026-10']]);
		assert.deepEqual(boardMonths(folder), ['2026-09.json', '2026-10.json']);
		assert.equal(board(folder).filter((row) => row.archived === undefined).length, 40, 'all 40 of the last month stay live');
	});

	test('a project idle for three months keeps its last month of work live, not an empty view', () => {
		const { folder, group } = plan([task('1-1', '2026-06-01T10:00:00.000Z'), task('1-2', '2026-08-20T10:00:00.000Z'), task('1-3', '2026-08-28T10:00:00.000Z')]);
		const report = archiveGroup(group, { now: new Date('2026-12-09T00:00:00.000Z') });
		assert.deepEqual(report.moves.map((move) => move.id), ['1-1'], "'now' is four months after the last work and the last month still stays live");
		assert.deepEqual(board(folder).filter((row) => row.archived === undefined).map((row) => row.id), ['1-2', '1-3']);
	});

	test('a month with no activity moves nothing new, and the month before the latest one is archived only once the project works again', () => {
		const { folder, group } = plan([task('1-1', '2026-08-10T10:00:00.000Z'), task('1-2', '2026-10-05T10:00:00.000Z')]);
		const idle = archiveGroup(group, { now: new Date('2027-03-01T00:00:00.000Z') });
		assert.deepEqual(idle.moves, [{ kind: 'task', scope: group.scopes[0]?.id, id: '1-1', month: '2026-08', from: '', title: 'Task 1-1' }], 'only what is older than the last month of work');
		assert.deepEqual(archiveGroup(group, { now: new Date('2027-04-01T00:00:00.000Z') }).moves, [], 'a month later with nothing done: nothing new moves');
		assert.deepEqual(boardMonths(folder), ['2026-08.json']);
		// Work in December: the October task is now older than the window.
		const manifest = JSON.parse(readFileSync(path.join(folder, 'plan.json'), 'utf8')) as { tasks: ManifestTask[] };
		manifest.tasks.push(task('2-1', '2026-12-15T10:00:00.000Z'));
		writeFileSync(path.join(folder, 'plan.json'), JSON.stringify(manifest));
		assert.deepEqual(archiveGroup(group, { now: new Date('2027-04-02T00:00:00.000Z') }).moves.map((move) => [move.id, move.month]), [['1-2', '2026-10']]);
	});

	test('a task done, sent back, then done again in a later month ends in one month file', () => {
		const { folder, group } = plan([task('1-1', '2026-09-10T10:00:00.000Z', 'done', 'first'), task('9-9', '2026-12-20T10:00:00.000Z')]);
		archiveGroup(group, { now: NOW });
		assert.deepEqual(boardMonths(folder), ['2026-09.json']);
		// Sent back (full row on the board again, running), done again on Nov 12, and the project worked on until Dec 20.
		const manifest = JSON.parse(readFileSync(path.join(folder, 'plan.json'), 'utf8')) as { tasks: ManifestTask[] };
		manifest.tasks = manifest.tasks.map((row) => (row.id === '1-1' ? task('1-1', '2026-11-12T10:00:00.000Z', 'done', 'second') : row));
		writeFileSync(path.join(folder, 'plan.json'), JSON.stringify(manifest));
		archiveGroup(group, { now: NOW });
		assert.deepEqual(boardMonths(folder), ['2026-11.json'], 'the September file held only that task and is gone');
		assert.deepEqual([...archivedTaskIds(folder)], [['1-1', '2026-11']]);
		assert.equal(readArchivedTask(folder, '1-1', '2026-11')?.plan.outcome, 'second');
	});

	test('a second run is a no-op: same files, same bytes', () => {
		const { folder, group } = plan([task('1-1', '2026-09-10T10:00:00.000Z'), task('1-2', '2026-12-20T10:00:00.000Z')]);
		card(folder, 'c-old', '2026-09', '2026-09-12T10:00:00.000Z');
		const first = archiveGroup(group, { now: NOW });
		assert.ok(first.moves.length >= 1);
		const snapshot = (): string => [readFileSync(path.join(folder, 'plan.json'), 'utf8'), readFileSync(path.join(folder, 'state.json'), 'utf8'), ...boardMonths(folder).map((name) => readFileSync(path.join(folder, 'board-archive', name), 'utf8')), readFileSync(path.join(folder, 'done', 'index.jsonl'), 'utf8')].join('\n--\n');
		const before = snapshot();
		const second = archiveGroup(group, { now: new Date('2027-05-02T00:00:00.000Z') });
		assert.deepEqual(second.moves, []);
		assert.equal(snapshot(), before);
	});

	test('a crash mid-run, then a rerun, is lossless: the full rows are written first, the board second', () => {
		const rows = [task('1-1', '2026-09-10T10:00:00.000Z'), task('1-2', '2026-10-10T10:00:00.000Z'), task('1-3', '2026-12-20T10:00:00.000Z')];
		const { folder, group } = plan(rows);
		// The stop: the archive month files were written, plan.json and state.json were not.
		writeBoardArchive(folder, [{ id: '1-1', month: '2026-09', task: rows[0] as ManifestTask, state: null }], NOW);
		assert.equal(board(folder).find((row) => row.id === '1-1')?.outcome, 'outcome of 1-1', 'the board still has the full row');
		const report = archiveGroup(group, { now: NOW });
		assert.deepEqual(report.moves.map((move) => move.id), ['1-1', '1-2']);
		assert.equal(readArchivedTask(folder, '1-1', '2026-09')?.plan.outcome, 'outcome of 1-1');
		assert.equal(readArchivedTask(folder, '1-2', '2026-10')?.plan.outcome, 'outcome of 1-2');
		assert.equal(board(folder).find((row) => row.id === '1-3')?.outcome, 'outcome of 1-3');

		// The stop between plan.json and state.json: the board row is short, the state row is full.
		const second = plan([task('2-1', '2026-09-10T10:00:00.000Z'), task('2-2', '2026-12-20T10:00:00.000Z')]);
		archiveGroup(second.group, { now: NOW });
		const state = JSON.parse(readFileSync(path.join(second.folder, 'state.json'), 'utf8')) as { tasks: { id: string; note?: string; archived?: string }[] };
		state.tasks = state.tasks.map((row) => (row.id === '2-1' ? { id: '2-1', title: 'Task 2-1', status: 'done', note: 'outcome of 2-1', updatedAt: '2026-09-10T10:00:00.000Z' } : row)) as typeof state.tasks;
		writeFileSync(path.join(second.folder, 'state.json'), JSON.stringify(state));
		archiveGroup(second.group, { now: NOW });
		const healed = (JSON.parse(readFileSync(path.join(second.folder, 'state.json'), 'utf8')) as typeof state).tasks.find((row) => row.id === '2-1');
		assert.equal(healed?.archived, '2026-09');
		assert.equal(healed?.note, undefined);
		assert.equal(readArchivedTask(second.folder, '2-1', '2026-09')?.state?.note, 'outcome of 2-1', 'nothing was lost');
	});

	test('restore after archive gives the full rows back to the board and empties the archive entry', () => {
		const data = path.join(tmp, `data-${(counter += 1)}`);
		const folder = path.join(data, 'plans', 'alpha');
		mkdirSync(path.join(folder, 'done'), { recursive: true });
		const rows = [task('1-1', '2026-09-10T10:00:00.000Z', 'done', 'keep me'), task('1-2', '2026-12-20T10:00:00.000Z')];
		writeFileSync(path.join(folder, 'plan.json'), JSON.stringify({ tasks: rows }, null, 2));
		writeFileSync(path.join(folder, 'state.json'), JSON.stringify({ meta: {}, tasks: rows.map((row) => ({ id: row.id, title: row.title, status: row.status, note: row.outcome, updatedAt: row.updatedAt })), findings: [], log: [] }));
		archiveGroup({ name: 'plan alpha', scopes: [{ kind: 'plan', id: 'alpha', folder }] }, { now: NOW });
		assert.equal(board(folder).find((row) => row.id === '1-1')?.outcome, undefined);
		assert.deepEqual(listArchived(data).map((row) => [row.kind, row.id, row.month]), [['task', '1-1', '2026-09']]);
		assert.deepEqual(listArchived(data, '2026-10'), []);
		const restored = restoreArchived(data, '1-1');
		assert.equal(restored.ok, true);
		const back = board(folder).find((row) => row.id === '1-1');
		assert.equal(back?.outcome, 'keep me');
		assert.deepEqual(back?.acceptance_gates, ['g']);
		assert.equal(back?.archived, undefined);
		const stateRow = (JSON.parse(readFileSync(path.join(folder, 'state.json'), 'utf8')) as { tasks: { id: string; note?: string; archived?: string }[] }).tasks.find((row) => row.id === '1-1');
		assert.equal(stateRow?.note, 'keep me');
		assert.equal(stateRow?.archived, undefined);
		assert.deepEqual(boardMonths(folder), [], 'the month file is gone with its last entry');
		assert.deepEqual(listArchived(data), []);
		assert.equal(restoreArchived(data, '1-1').ok, false, 'nothing left to restore');
	});
});

describe('archived cards: each in the folder of its own last change', () => {
	test('a card in the wrong month folder is moved to the month of its archive time, once, with one index entry; a card in the latest month is left alone', () => {
		const { folder, group } = plan([task('1-1', '2026-12-20T10:00:00.000Z')]);
		card(folder, 'c-wrong', '2026-12', '2026-09-12T10:00:00.000Z');
		card(folder, 'c-fine', '2026-10', '2026-10-12T10:00:00.000Z');
		card(folder, 'c-live', '2026-12', '2026-12-18T10:00:00.000Z');
		const report = archiveGroup(group, { now: new Date('2027-05-01T00:00:00.000Z') });
		assert.deepEqual(report.moves.map((move) => [move.id, move.from, move.month]), [['c-wrong', '2026-12', '2026-09']]);
		assert.ok(existsSync(path.join(folder, 'done', '2026-09', 'c-wrong.md')));
		assert.ok(!existsSync(path.join(folder, 'done', '2026-12', 'c-wrong.md')));
		assert.ok(existsSync(path.join(folder, 'done', '2026-12', 'c-live.md')));
		const index = readArchiveIndex(path.join(folder, 'done'));
		assert.equal(index.filter((entry) => entry.id === 'c-wrong').length, 1);
		assert.equal(index.find((entry) => entry.id === 'c-wrong')?.month, '2026-09');
		assert.deepEqual(archiveGroup(group, { now: new Date('2027-05-02T00:00:00.000Z') }).moves, []);
	});

	test('an ask card is never archived by the policy, and the archive deletes nothing', () => {
		const { folder, group } = plan([task('1-1', '2026-12-20T10:00:00.000Z')]);
		card(folder, 'c-ask', '2026-12', '2026-01-12T10:00:00.000Z', 'ask');
		assert.deepEqual(archiveGroup(group, { now: new Date('2027-05-01T00:00:00.000Z') }).moves, []);
		assert.ok(existsSync(path.join(folder, 'done', '2026-12', 'c-ask.md')));
	});

	test('a crash between the link and the unlink leaves the card in both places; the rerun removes the extra copy and writes the index line', () => {
		const { folder, group } = plan([task('1-1', '2026-12-20T10:00:00.000Z')]);
		card(folder, 'c-half', '2026-12', '2026-09-12T10:00:00.000Z');
		mkdirSync(path.join(folder, 'done', '2026-09'), { recursive: true });
		linkSync(path.join(folder, 'done', '2026-12', 'c-half.md'), path.join(folder, 'done', '2026-09', 'c-half.md'));
		const bytes = readFileSync(path.join(folder, 'done', '2026-09', 'c-half.md'), 'utf8');
		archiveGroup(group, { now: new Date('2027-05-01T00:00:00.000Z') });
		assert.ok(!existsSync(path.join(folder, 'done', '2026-12', 'c-half.md')));
		assert.equal(readFileSync(path.join(folder, 'done', '2026-09', 'c-half.md'), 'utf8'), bytes);
		assert.equal(readArchiveIndex(path.join(folder, 'done')).find((entry) => entry.id === 'c-half')?.month, '2026-09');
	});

	test('a crash between the unlink and the index line: the card is found by its folder and the rerun writes the line', () => {
		const { folder, group } = plan([task('1-1', '2026-12-20T10:00:00.000Z')]);
		card(folder, 'c-late', '2026-12', '2026-09-12T10:00:00.000Z');
		mkdirSync(path.join(folder, 'done', '2026-09'), { recursive: true });
		writeFileSync(path.join(folder, 'done', '2026-09', 'c-late.md'), readFileSync(path.join(folder, 'done', '2026-12', 'c-late.md')));
		rmSync(path.join(folder, 'done', '2026-12', 'c-late.md'));
		const report = archiveGroup(group, { now: new Date('2027-05-01T00:00:00.000Z') });
		assert.equal(report.indexFixed, 1);
		assert.equal(readArchiveIndex(path.join(folder, 'done')).find((entry) => entry.id === 'c-late')?.month, '2026-09');
		assert.equal(archiveGroup(group, { now: new Date('2027-05-02T00:00:00.000Z') }).indexFixed, 0);
	});
});

describe('time zones change nothing', () => {
	const zones = ['UTC', 'Asia/Ho_Chi_Minh', 'America/Los_Angeles'];
	// 23:30 UTC on Oct 31 is already Nov 1 in Ho Chi Minh and still Oct 31 in Los Angeles: the month is the UTC one in all three.
	const scenario = (): string => {
		const { folder, group } = plan([task('1-1', '2026-10-31T23:30:00.000Z'), task('1-2', '2026-09-30T17:30:00.000Z'), task('1-3', '2026-12-31T23:59:00.000Z')]);
		card(folder, 'c-edge', '2026-12', '2026-09-30T23:30:00.000Z');
		const report = archiveGroup(group, { now: new Date('2027-01-05T00:00:00.000Z') });
		return JSON.stringify({ moves: report.moves.map((move) => [move.kind, move.id, move.month]), files: boardMonths(folder), window: report.windowStart });
	};
	test('the same moves, months and window under UTC, Asia/Ho_Chi_Minh and America/Los_Angeles', () => {
		const saved = process.env.TZ;
		try {
			const results = zones.map((zone) => {
				process.env.TZ = zone;
				return scenario();
			});
			assert.equal(new Set(results).size, 1, results.join('\n'));
			const parsed = JSON.parse(results[0] ?? '{}') as { moves: string[][]; files: string[] };
			assert.deepEqual(parsed.moves, [['task', '1-2', '2026-09'], ['task', '1-1', '2026-10'], ['card', 'c-edge', '2026-09']]);
			assert.deepEqual(parsed.files, ['2026-09.json', '2026-10.json']);
		} finally {
			if (saved === undefined) delete process.env.TZ;
			else process.env.TZ = saved;
		}
	});
});
