// The logs are kept by month (specs/core/data-lifecycle.md, "Logs"): the file in its place is the current month's, earlier months are in <log>/YYYY-MM.jsonl,
// only the server's migration moves lines (an append never does), readers read the months they need, and a file with several months is split safely.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { appendTraceEvent, readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { appendLogLine, migrateLogMonths, readLogText, repairRolledLog, rolledLogFiles, rolledLogPath } from '@agent-planner/core/storage/log-roll.ts';
import { readProjectHistory } from '@agent-planner/core/storage/projects.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-logroll-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const folder = (): string => {
	counter += 1;
	const dir = path.join(tmp, `case-${counter}`);
	mkdirSync(dir, { recursive: true });
	return dir;
};
const line = (at: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ at, trace: 'tr_logroll0001', plan: 'alpha', actor: 'agent', session: 's', action: 'x', target: 't', ...extra });
const linesOf = (file: string): string[] => readFileSync(file, 'utf8').split('\n').filter(Boolean);

describe('appends never roll; only the migration moves lines', () => {
	test('an append in a new month adds to the file and moves nothing, however old its lines are', () => {
		const dir = folder();
		const file = path.join(dir, 'history.jsonl');
		appendLogLine(file, line('2026-11-29T10:00:00.000Z'));
		appendLogLine(file, line('2026-12-01T00:00:01.000Z'));
		assert.equal(linesOf(file).length, 2);
		assert.deepEqual(rolledLogFiles(file), []);
	});

	test('a mixed November and December history.jsonl (split per line: history lines are single events, not traces) keeps every December line in place and every November line in history/2026-11.jsonl', () => {
		const dir = folder();
		const file = path.join(dir, 'history.jsonl');
		const nov = Array.from({ length: 5 }, (_, n) => line(`2026-11-0${n + 1}T10:00:00.000Z`, { action: `nov-${n}` }));
		const dec = Array.from({ length: 7 }, (_, n) => line(`2026-12-0${n + 1}T10:00:00.000Z`, { action: `dec-${n}` }));
		writeFileSync(file, `${[...nov, ...dec].join('\n')}\n`);
		const report = migrateLogMonths(file, new Date('2026-12-09T00:00:00Z'));
		assert.deepEqual([report.months, report.moved], [['2026-11'], 5]);
		assert.deepEqual(linesOf(file), dec, 'December stays in place, in time order');
		assert.deepEqual(linesOf(rolledLogPath(file, '2026-11')), nov);
		assert.ok(!existsSync(`${file}.migrating`) && !existsSync(`${file}.keep`));
		assert.equal(rolledLogFiles(file).length, 1, 'no December file');
	});

	test('a December-only file is never touched, whatever its first line', () => {
		const dir = folder();
		const file = path.join(dir, 'trace.jsonl');
		const before = `${[line('2026-12-01T00:00:00.000Z'), line('2026-12-08T00:00:00.000Z')].join('\n')}\n`;
		writeFileSync(file, before);
		migrateLogMonths(file, new Date('2026-12-09T00:00:00Z'));
		assert.equal(readFileSync(file, 'utf8'), before);
		assert.deepEqual(rolledLogFiles(file), []);
	});

	test('a crash after the original was set aside still reads every line (the .migrating file is a reader\'s source)', () => {
		const dir = folder();
		const file = path.join(dir, 'history.jsonl');
		writeFileSync(`${file}.migrating`, `${line('2026-11-01T00:00:00.000Z')}\n${line('2026-12-01T00:00:00.000Z')}\n`);
		assert.equal(readLogText(file).split('\n').filter(Boolean).length, 2);
	});

	test('readTraceEvents reads across months, newest first with a small limit, and a project history reads back across months', () => {
		const dir = folder();
		const file = path.join(dir, 'trace.jsonl');
		mkdirSync(path.join(dir, 'trace'), { recursive: true });
		writeFileSync(rolledLogPath(file, '2025-10'), `${line('2025-10-15T10:00:00Z', { action: 'a-oct' })}\n`);
		writeFileSync(rolledLogPath(file, '2025-11'), `${line('2025-11-15T10:00:00Z', { action: 'b-nov' })}\n`);
		writeFileSync(file, `${line('2025-12-09T10:00:00Z', { action: 'c-dec' })}\n`);
		assert.deepEqual(readTraceEvents(dir).map((event) => event.action), ['a-oct', 'b-nov', 'c-dec']);
		assert.deepEqual(readTraceEvents(dir, { limit: 1 }).map((event) => event.action), ['c-dec']);
		assert.equal(appendTraceEvent(dir, { trace: 'tr_logroll0002', plan: 'alpha', actor: 'user', session: null, action: 'now', target: 't' }), true);
		assert.equal(readTraceEvents(dir).at(-1)?.action, 'now');
		assert.equal(rolledLogFiles(file).length, 2, 'appending rolled nothing');
		const history = folder();
		mkdirSync(path.join(history, 'history'), { recursive: true });
		writeFileSync(rolledLogPath(path.join(history, 'history.jsonl'), '2026-10'), `${JSON.stringify({ at: '2026-10-01T00:00:00.000Z', project: 'p', change: 'create' })}\n`);
		writeFileSync(path.join(history, 'history.jsonl'), `${JSON.stringify({ at: '2026-11-01T00:00:00.000Z', project: 'p', change: 'add' })}\n`);
		assert.deepEqual(readProjectHistory(history).map((record) => record.change), ['create', 'add']);
	});

	test('a mixed history.jsonl rolls the same way', () => {
		const dir = folder();
		const file = path.join(dir, 'history.jsonl');
		const nov = line('2026-11-20T00:00:00.000Z', { action: 'n' });
		const dec = line('2026-12-02T00:00:00.000Z', { action: 'd' });
		writeFileSync(file, `${nov}\n${dec}\n`);
		migrateLogMonths(file, new Date('2026-12-09T00:00:00Z'));
		assert.deepEqual(linesOf(file), [dec]);
		assert.deepEqual(linesOf(rolledLogPath(file, '2026-11')), [nov]);
	});
});

describe('repairing the roll of the incident (a mixed file filed whole under November)', () => {
	test('lines of the current month go back into the log in time order, November stays, a dry run changes nothing, and a rerun is a no-op', () => {
		const dir = folder();
		const file = path.join(dir, 'trace.jsonl');
		const nov = [line('2026-11-02T00:00:00.000Z', { action: 'n1' }), line('2026-11-20T00:00:00.000Z', { action: 'n2' })];
		const dec = [line('2026-12-01T00:00:00.000Z', { action: 'd1' }), line('2026-12-05T00:00:00.000Z', { action: 'd2' }), 'not json', line('2026-12-07T00:00:00.000Z', { action: 'd3' })];
		mkdirSync(path.join(dir, 'trace'), { recursive: true });
		writeFileSync(rolledLogPath(file, '2026-11'), `${[...nov, ...dec].join('\n')}\n`);
		writeFileSync(file, `${line('2026-12-08T00:00:00.000Z', { action: 'new' })}\n`);
		const now = new Date('2026-12-09T00:00:00Z');
		const before = readFileSync(rolledLogPath(file, '2026-11'), 'utf8');
		const dry = repairRolledLog(file, now);
		assert.deepEqual([dry.found, dry.restored, dry.files], [3, 3, ['2026-11']]);
		assert.equal(readFileSync(rolledLogPath(file, '2026-11'), 'utf8'), before, 'a dry run changes nothing');
		const done = repairRolledLog(file, now, true);
		assert.equal(done.restored, 3);
		assert.deepEqual(linesOf(rolledLogPath(file, '2026-11')), [...nov, 'not json'], 'a line with no readable time stays where it was');
		assert.deepEqual(linesOf(file).map((text) => { try { return (JSON.parse(text) as { action?: string }).action; } catch { return 'junk'; } }), ['d1', 'd2', 'd3', 'new']);
		assert.equal(repairRolledLog(file, now, true).found, 0, 'a rerun finds nothing');
	});

	test('a stop after the log was written but before the rolled file was cut leaves a copy that a rerun removes, without a duplicate', () => {
		const dir = folder();
		const file = path.join(dir, 'history.jsonl');
		const dec = line('2026-12-01T00:00:00.000Z', { action: 'd1' });
		mkdirSync(path.join(dir, 'history'), { recursive: true });
		writeFileSync(rolledLogPath(file, '2026-11'), `${dec}\n`);
		writeFileSync(file, `${dec}\n`);
		const report = repairRolledLog(file, new Date('2026-12-09T00:00:00Z'), true);
		assert.deepEqual([report.found, report.restored], [1, 0]);
		assert.deepEqual(linesOf(file), [dec]);
		assert.ok(!existsSync(rolledLogPath(file, '2026-11')), 'an emptied month file is removed');
	});
});

describe('splitting an old log that holds several months', () => {
	const mixed = (): string[] => [line('2026-10-02T00:00:00.000Z', { action: 'oct-1' }), line('2026-10-20T00:00:00.000Z', { action: 'oct-2' }), line('2026-11-05T00:00:00.000Z', { action: 'nov-1' }), 'not json at all', line('2026-12-03T00:00:00.000Z', { action: 'dec-1' })];

	test('earlier months go to their files, the current month and the lines with no time stay, and nothing is lost', () => {
		const dir = folder();
		const file = path.join(dir, 'trace.jsonl');
		writeFileSync(file, `${mixed().join('\n')}\n`);
		const report = migrateLogMonths(file, new Date('2026-12-09T00:00:00Z'));
		assert.deepEqual([report.months, report.moved], [['2026-10', '2026-11'], 3]);
		assert.equal(linesOf(rolledLogPath(file, '2026-10')).length, 2);
		assert.equal(linesOf(rolledLogPath(file, '2026-11')).length, 1);
		assert.deepEqual(linesOf(file), ['not json at all', mixed()[4]], 'the damaged line and December stay');
		assert.ok(!existsSync(`${file}.migrating`));
		const again = migrateLogMonths(file, new Date('2026-12-09T00:00:00Z'));
		assert.equal(again.moved, 0, 'a second run finds nothing to move');
		assert.equal(readLogText(file).split('\n').filter(Boolean).length, 5, 'every line is still readable');
	});

	test('a crash after the file was set aside is finished by the rerun, without a duplicate and without losing an append made meanwhile', () => {
		const dir = folder();
		const file = path.join(dir, 'history.jsonl');
		// The state of a stop: the log was renamed to .migrating, an append already started a new file, one month file is half done.
		writeFileSync(`${file}.migrating`, `${mixed().join('\n')}\n`);
		writeFileSync(file, `${line('2026-12-08T00:00:00.000Z', { action: 'appended-meanwhile' })}\n`);
		mkdirSync(path.join(dir, 'history'), { recursive: true });
		writeFileSync(rolledLogPath(file, '2026-10'), `${mixed()[0]}\n`);
		migrateLogMonths(file, new Date('2026-12-09T00:00:00Z'));
		migrateLogMonths(file, new Date('2026-12-09T00:00:00Z'));
		assert.equal(linesOf(rolledLogPath(file, '2026-10')).length, 2, 'October has each line once');
		assert.deepEqual(linesOf(file).map((text) => { try { return (JSON.parse(text) as { action?: string }).action; } catch { return 'junk'; } }).sort(), ['appended-meanwhile', 'dec-1', 'junk']);
		assert.ok(!existsSync(`${file}.migrating`));
	});

	test('a missing or an all-current log is left alone', () => {
		const dir = folder();
		assert.deepEqual(migrateLogMonths(path.join(dir, 'trace.jsonl'), new Date('2026-12-09T00:00:00Z')), { months: [], moved: 0 });
		writeFileSync(path.join(dir, 'trace.jsonl'), `${line('2026-12-01T00:00:00.000Z')}\n`);
		assert.equal(migrateLogMonths(path.join(dir, 'trace.jsonl'), new Date('2026-12-09T00:00:00Z')).moved, 0);
		assert.ok(!existsSync(path.join(dir, 'trace')));
	});

	test('a month in a path must be a real month', () => {
		assert.throws(() => rolledLogPath(path.join(tmp, 'trace.jsonl'), '../../etc'), RangeError);
		assert.throws(() => rolledLogPath(path.join(tmp, 'trace.jsonl'), '2026-13'), RangeError);
	});
});
