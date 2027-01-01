// The end-month rule for trace.jsonl (specs/core/data-lifecycle.md, "Logs"): a whole trace lives in ONE file, the month of its last event; the constant system
// traces are split per line by month; only `rebalanceTraceLog` moves lines. A fake clock throughout; every case checks that each line is in exactly one place
// and that the totals are unchanged.
import assert from 'node:assert/strict';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { autopilotState } from '@agent-planner/core/storage/autopilot-switch.ts';
import { appendLogLine, rolledLogFiles, rolledLogPath } from '@agent-planner/core/storage/log-roll.ts';
import { countTraceLines, rebalanceTraceLog } from '@agent-planner/core/storage/trace-roll.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-traceroll-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let counter = 0;
const folder = (): string => {
	counter += 1;
	const dir = path.join(tmp, `case-${counter}`);
	mkdirSync(dir, { recursive: true });
	return dir;
};
let serial = 0;
/** One trace line; `n` makes each line unique even when two share a time. */
const ev = (trace: string, at: string, extra: Record<string, unknown> = {}): string => {
	serial += 1;
	return JSON.stringify({ at, trace, plan: 'p', actor: 'agent', session: 's', action: 'x', target: `t${serial}`, ...extra });
};
const linesOf = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const live = (dir: string): string => path.join(dir, 'trace.jsonl');
const month = (dir: string, name: string): string[] => linesOf(rolledLogPath(live(dir), name));
const everyLine = (dir: string): string[] => [...linesOf(live(dir)), ...linesOf(`${live(dir)}.migrating`), ...rolledLogFiles(live(dir)).flatMap((entry) => linesOf(entry.file))];
const traceOf = (text: string): string => (JSON.parse(text) as { trace: string }).trace;
const tracesIn = (lines: string[]): string[] => [...new Set(lines.map(traceOf))].sort();
const write = (dir: string, lines: string[]): void => writeFileSync(live(dir), `${lines.join('\n')}\n`);
/** Each of the original lines is in exactly one place now, and nothing else appeared. */
function assertEachOnce(dir: string, original: readonly string[]): void {
	assert.deepEqual([...everyLine(dir)].sort(), [...original].sort());
}
const at = (iso: string): Date => new Date(iso);

describe('the month of a line is UTC, whatever the time zone', () => {
	for (const zone of ['Asia/Ho_Chi_Minh', 'America/Los_Angeles', 'UTC']) {
		test(`23:59:59.999 on the 31st stays in its month and 00:00:00.000 on the 1st starts the next (TZ ${zone})`, () => {
			const saved = process.env.TZ;
			process.env.TZ = zone;
			try {
				const dir = folder();
				const lines = [ev('tr_endofnov1', '2026-11-30T23:59:59.999Z'), ev('tr_startofdec', '2026-12-01T00:00:00.000Z'), ev('tr_startofdec', '2026-12-01T00:00:00.001Z')];
				write(dir, lines);
				rebalanceTraceLog(live(dir), at('2026-12-01T00:00:00.000Z'));
				assert.deepEqual(tracesIn(month(dir, '2026-11')), ['tr_endofnov1']);
				assert.deepEqual(tracesIn(linesOf(live(dir))), ['tr_startofdec']);
				assertEachOnce(dir, lines);
				assert.equal(countTraceLines(live(dir)), 3);
			} finally {
				if (saved === undefined) delete process.env.TZ;
				else process.env.TZ = saved;
			}
		});
	}
});

describe('the year boundary', () => {
	test('December 2026 files as 2026-12, January 2027 is live, and the names sort in order across the year', () => {
		const dir = folder();
		const lines = [ev('tr_dec31trace', '2026-12-31T23:59:59.999Z'), ev('tr_jan1trace', '2027-01-01T00:00:00.000Z'), ev('tr_nov1trace', '2026-11-01T00:00:00.000Z')];
		write(dir, lines);
		rebalanceTraceLog(live(dir), at('2027-01-01T00:00:00.000Z'));
		assert.deepEqual(rolledLogFiles(live(dir)).map((entry) => entry.month), ['2026-11', '2026-12']);
		assert.deepEqual(tracesIn(linesOf(live(dir))), ['tr_jan1trace']);
		rebalanceTraceLog(live(dir), at('2027-02-01T00:00:00.000Z'));
		assert.deepEqual(rolledLogFiles(live(dir)).map((entry) => entry.month), ['2026-11', '2026-12', '2027-01'], '2026-12 sorts before 2027-01');
		assert.deepEqual(linesOf(live(dir)), []);
		assertEachOnce(dir, lines);
	});
});

describe('a trace is whole in the file of its last month', () => {
	const oct = '2026-10-05T10:00:00.000Z';
	const nov = '2026-11-12T10:00:00.000Z';
	const dec = '2026-12-03T10:00:00.000Z';
	test('started in November with events in December: whole in the live file; only in November: whole in trace/2026-11.jsonl', () => {
		const dir = folder();
		const spanning = [ev('tr_spanning01', '2026-11-20T10:00:00.000Z'), ev('tr_spanning01', dec)];
		const novOnly = [ev('tr_novonly001', '2026-11-02T10:00:00.000Z'), ev('tr_novonly001', '2026-11-03T10:00:00.000Z')];
		write(dir, [spanning[0] ?? '', novOnly[0] ?? '', novOnly[1] ?? '', spanning[1] ?? '']);
		rebalanceTraceLog(live(dir), at('2026-12-09T00:00:00.000Z'));
		assert.deepEqual(linesOf(live(dir)), spanning, 'the whole spanning trace, its November event too');
		assert.deepEqual(month(dir, '2026-11'), novOnly);
		assertEachOnce(dir, [...spanning, ...novOnly]);
	});

	test('a trace over October, November and December sits whole in its last month; a wake-up in January moves it whole to the live file; quiet again, it rolls whole into January', () => {
		const dir = folder();
		const trace = [ev('tr_longtrace01', oct), ev('tr_longtrace01', nov), ev('tr_longtrace01', dec)];
		write(dir, trace);
		rebalanceTraceLog(live(dir), at('2026-12-15T00:00:00.000Z'));
		assert.deepEqual(linesOf(live(dir)), trace, 'December is the current month: whole in the live file');
		rebalanceTraceLog(live(dir), at('2027-01-05T00:00:00.000Z'));
		assert.deepEqual(month(dir, '2026-12'), trace, 'quiet through January: all three events in the December file');
		assert.deepEqual(linesOf(live(dir)), []);
		// A new event in January is appended to the live file by the writer; the reader merges both until the next roll.
		const wake = ev('tr_longtrace01', '2027-01-10T10:00:00.000Z');
		appendLogLine(live(dir), wake);
		assert.deepEqual(readTraceEvents(dir).map((event) => event.target), [...trace, wake].map((text) => (JSON.parse(text) as { target: string }).target), 'merged and in time order before the roll');
		const report = rebalanceTraceLog(live(dir), at('2027-01-12T00:00:00.000Z'));
		assert.equal(report.woken, 3, 'the three old events came back');
		assert.deepEqual(new Set(linesOf(live(dir))), new Set([...trace, wake]), 'the whole trace is in the live file');
		assert.deepEqual(tracesIn(linesOf(live(dir))), ['tr_longtrace01']);
		assert.equal(linesOf(live(dir)).length, 4);
		assert.deepEqual(rolledLogFiles(live(dir)), [], 'the December file held only this trace and is gone');
		rebalanceTraceLog(live(dir), at('2027-02-03T00:00:00.000Z'));
		assert.equal(month(dir, '2027-01').length, 4, 'quiet again: the whole trace rolls into January');
		assert.deepEqual(linesOf(live(dir)), []);
		assertEachOnce(dir, [...trace, wake]);
	});
});

describe('several rolls in a row', () => {
	test('three restarts in one month and then two more across a month change change nothing the second time', () => {
		const dir = folder();
		const lines = [ev('tr_finishedsep', '2026-09-10T10:00:00.000Z'), ev('tr_finishedoct', '2026-10-10T10:00:00.000Z'), ev('tr_activedec01', '2026-11-30T10:00:00.000Z'), ev('tr_activedec01', '2026-12-02T10:00:00.000Z')];
		write(dir, lines);
		const first = rebalanceTraceLog(live(dir), at('2026-12-05T00:00:00.000Z'));
		assert.equal(first.changed, true);
		const snapshot = (): string => JSON.stringify([linesOf(live(dir)), rolledLogFiles(live(dir)).map((entry) => [entry.month, linesOf(entry.file)])]);
		const settled = snapshot();
		for (const day of ['06', '07', '08']) {
			const again = rebalanceTraceLog(live(dir), at(`2026-12-${day}T00:00:00.000Z`));
			assert.deepEqual([again.changed, again.moved], [false, 0]);
			assert.equal(snapshot(), settled);
		}
		rebalanceTraceLog(live(dir), at('2027-01-02T00:00:00.000Z'));
		assert.equal(rebalanceTraceLog(live(dir), at('2027-01-03T00:00:00.000Z')).changed, false);
		assertEachOnce(dir, lines);
		assert.equal(month(dir, '2026-12').length, 2);
	});

	test('a server down for three months files each finished trace into its own last month, not all into one', () => {
		const dir = folder();
		const lines = [ev('tr_ended_sept', '2026-09-03T10:00:00.000Z'), ev('tr_ended_sept', '2026-09-20T10:00:00.000Z'), ev('tr_ended_octo', '2026-10-03T10:00:00.000Z'), ev('tr_ended_nove', '2026-11-03T10:00:00.000Z'), ev('tr_ended_nove', '2026-11-30T23:59:59.999Z')];
		write(dir, lines);
		const report = rebalanceTraceLog(live(dir), at('2026-12-09T00:00:00.000Z'));
		assert.deepEqual(report.months, ['2026-09', '2026-10', '2026-11']);
		assert.deepEqual(tracesIn(month(dir, '2026-09')), ['tr_ended_sept']);
		assert.deepEqual(tracesIn(month(dir, '2026-10')), ['tr_ended_octo']);
		assert.deepEqual(tracesIn(month(dir, '2026-11')), ['tr_ended_nove']);
		assert.deepEqual(linesOf(live(dir)), []);
		assertEachOnce(dir, lines);
	});
});

describe('lines out of order, with the same time, with no time and with no trace', () => {
	test('an older event after a newer one does not change the trace\'s last month, and two events with the same time stay together', () => {
		const dir = folder();
		const a1 = ev('tr_outoforder1', '2026-12-04T10:00:00.000Z');
		const a2 = ev('tr_outoforder1', '2026-11-04T10:00:00.000Z');
		const b1 = ev('tr_sametime001', '2026-11-04T10:00:00.000Z');
		const b2 = ev('tr_sametime001', '2026-11-04T10:00:00.000Z');
		write(dir, [a1, a2, b1, b2]);
		rebalanceTraceLog(live(dir), at('2026-12-09T00:00:00.000Z'));
		assert.deepEqual(linesOf(live(dir)), [a1, a2], 'the newest event is December, so the whole trace is live, in file order');
		assert.deepEqual(month(dir, '2026-11'), [b1, b2]);
		assertEachOnce(dir, [a1, a2, b1, b2]);
	});

	test('a line with an unreadable or missing time goes with its trace; a trace with no readable time and a line with no trace or no JSON stay where they were', () => {
		const dir = folder();
		const old1 = ev('tr_hasoldtime1', '2026-10-01T10:00:00.000Z');
		const noTime = JSON.stringify({ trace: 'tr_hasoldtime1', actor: 'agent', action: 'no-at' });
		const badTime = JSON.stringify({ at: 'tomorrow-ish', trace: 'tr_hasoldtime1', action: 'bad-at' });
		const neverTimed = JSON.stringify({ at: 'nope', trace: 'tr_nevertimed1', action: 'x' });
		const noTrace = JSON.stringify({ at: '2026-10-02T10:00:00.000Z', action: 'no trace id' });
		const junk = 'this is not json';
		write(dir, [old1, noTime, badTime, neverTimed, noTrace, junk]);
		// The same lines placed in a month file stay there too.
		mkdirSync(path.join(dir, 'trace'), { recursive: true });
		const inMonth = [JSON.stringify({ trace: '', action: 'traceless in a month file' }), 'junk in a month file'];
		writeFileSync(rolledLogPath(live(dir), '2026-09'), `${inMonth.join('\n')}\n`);
		rebalanceTraceLog(live(dir), at('2026-12-09T00:00:00.000Z'));
		assert.deepEqual(month(dir, '2026-10'), [old1, noTime, badTime], 'the trace with one readable time carries its other lines');
		assert.deepEqual(linesOf(live(dir)), [neverTimed, noTrace, junk], 'no readable time, no trace id, no JSON: they stay in the live file');
		assert.deepEqual(month(dir, '2026-09'), inMonth, 'and in a month file they stay there');
		assertEachOnce(dir, [old1, noTime, badTime, neverTimed, noTrace, junk, ...inMonth]);
	});
});

describe('the constant system traces are split per line by month', () => {
	test('tr_chat across three months is filed month by month while a normal trace stays whole', () => {
		const dir = folder();
		const chat = [ev('tr_chat', '2026-10-05T10:00:00.000Z'), ev('tr_chat', '2026-11-05T10:00:00.000Z'), ev('tr_chat', '2026-12-05T10:00:00.000Z')];
		const normal = [ev('tr_normalone01', '2026-10-06T10:00:00.000Z'), ev('tr_normalone01', '2026-12-06T10:00:00.000Z')];
		write(dir, [...chat, ...normal]);
		rebalanceTraceLog(live(dir), at('2026-12-09T00:00:00.000Z'));
		assert.deepEqual(month(dir, '2026-10'), [chat[0]]);
		assert.deepEqual(month(dir, '2026-11'), [chat[1]]);
		assert.deepEqual(linesOf(live(dir)), [chat[2], ...normal]);
		assertEachOnce(dir, [...chat, ...normal]);
		// A later chat line never wakes a month's line back: the constants are not whole-trace.
		rebalanceTraceLog(live(dir), at('2027-01-09T00:00:00.000Z'));
		assert.deepEqual(month(dir, '2026-12').sort(), [chat[2], ...normal].sort());
	});

	const click = (traceAt: string, action: string, hex: string): string => ev('tr_autopilot', traceAt, { actor: 'user', session: null, action, target: 'apd', detail: `nonce ${hex}` });
	const setup = (lines: string[], switchNonce: string, since: string): { data: string; stateDir: string } => {
		const data = folder();
		mkdirSync(path.join(data, 'projects', 'apd'), { recursive: true });
		const stateDir = path.join(data, 'state');
		mkdirSync(path.join(stateDir, 'autopilot'), { recursive: true });
		writeFileSync(path.join(stateDir, 'autopilot', 'apd.json'), JSON.stringify({ v: 1, on: true, nonce: switchNonce, since, plan: '', takes: [] }));
		writeFileSync(path.join(data, 'projects', 'apd', 'trace.jsonl'), `${lines.join('\n')}\n`);
		return { data, stateDir };
	};

	test('an on in month 1 and an extend in month 2 keep the gate on across the roll, read at month 2; with only month 1 proving it, it is off after 24 hours', () => {
		const onAt = '2026-10-31T20:00:00.000Z';
		const nonceOn = 'a'.repeat(32);
		const nonceExtend = 'b'.repeat(32);
		const lines = [click(onAt, 'autopilot.on', nonceOn), click('2026-11-01T01:00:00.000Z', 'autopilot.extend', nonceExtend)];
		const { data, stateDir } = setup(lines, nonceExtend, onAt);
		const traceFile = path.join(data, 'projects', 'apd', 'trace.jsonl');
		rebalanceTraceLog(traceFile, at('2026-11-01T02:00:00.000Z'));
		assert.equal(linesOf(traceFile).length, 1, 'the extend is live, the on is in October');
		assert.equal(linesOf(rolledLogPath(traceFile, '2026-10')).length, 1);
		assert.equal(autopilotState({ stateDir, dataDir: data, projectId: 'apd', now: at('2026-11-01T02:00:00.000Z') }).on, true, 'on at month 2');
		assert.equal(autopilotState({ stateDir, dataDir: data, projectId: 'apd', now: at('2026-11-02T02:00:01.000Z') }).on, false, 'expired 24 h after the extend');

		const only = setup([click(onAt, 'autopilot.on', nonceOn)], nonceOn, onAt);
		const onlyFile = path.join(only.data, 'projects', 'apd', 'trace.jsonl');
		rebalanceTraceLog(onlyFile, at('2026-11-01T02:00:00.000Z'));
		assert.equal(autopilotState({ stateDir: only.stateDir, dataDir: only.data, projectId: 'apd', now: at('2026-11-01T02:00:00.000Z') }).on, true, 'six hours after the on: still on, proof read from October\'s file');
		const later = autopilotState({ stateDir: only.stateDir, dataDir: only.data, projectId: 'apd', now: at('2026-11-01T20:00:01.000Z') });
		assert.equal(later.on, false, 'more than 24 h after the on in month 1: off');
	});
});

describe('a crash at each step of a roll, then a rerun', () => {
	const original = (): string[] => [ev('tr_crashold001', '2026-10-02T10:00:00.000Z'), ev('tr_crashold001', '2026-10-09T10:00:00.000Z'), ev('tr_crashkeep001', '2026-12-02T10:00:00.000Z'), ev('tr_crashnov0001', '2026-11-12T10:00:00.000Z')];
	const finish = (dir: string, lines: string[]): void => {
		rebalanceTraceLog(live(dir), at('2026-12-09T00:00:00.000Z'));
		assertEachOnce(dir, lines);
		assert.deepEqual(tracesIn(month(dir, '2026-10')), ['tr_crashold001']);
		assert.deepEqual(tracesIn(month(dir, '2026-11')), ['tr_crashnov0001']);
		assert.deepEqual(tracesIn(linesOf(live(dir))), ['tr_crashkeep001']);
		assert.ok(!existsSync(`${live(dir)}.migrating`));
		assert.equal(rebalanceTraceLog(live(dir), at('2026-12-09T00:00:00.000Z')).changed, false, 'a second rerun finds nothing to do');
	};

	test('after the live file was set aside (nothing else written yet)', () => {
		const dir = folder();
		const lines = original();
		write(dir, lines);
		renameSync(live(dir), `${live(dir)}.migrating`);
		finish(dir, lines);
	});

	test('after the live file was set aside and an append made a fresh one', () => {
		const dir = folder();
		const lines = original();
		write(dir, lines);
		renameSync(live(dir), `${live(dir)}.migrating`);
		const fresh = ev('tr_crashkeep001', '2026-12-08T10:00:00.000Z');
		writeFileSync(live(dir), `${fresh}\n`);
		finish(dir, [...lines, fresh]);
	});

	test('in the middle of the writes (the new live file and one month file written, the other not, the original still set aside)', () => {
		const dir = folder();
		const lines = original();
		renameSync(writeAndReturn(dir, lines), `${live(dir)}.migrating`);
		write(dir, [lines[2] ?? '']);
		mkdirSync(path.join(dir, 'trace'), { recursive: true });
		writeFileSync(rolledLogPath(live(dir), '2026-10'), `${[lines[0], lines[1]].join('\n')}\n`);
		finish(dir, lines);
	});

	test('before the last unlink (everything written, the set-aside file still there)', () => {
		const dir = folder();
		const lines = original();
		write(dir, lines);
		rebalanceTraceLog(live(dir), at('2026-12-09T00:00:00.000Z'));
		writeFileSync(`${live(dir)}.migrating`, `${lines.join('\n')}\n`);
		finish(dir, lines);
	});

	function writeAndReturn(dir: string, lines: string[]): string {
		write(dir, lines);
		return live(dir);
	}
});

describe('the repair of the incident shape: 161 November and 1898 December lines all filed under 2026-11, plus one live line', () => {
	function incident(dir: string): { all: string[]; dec: string[]; nov: string[]; wake: string[] } {
		const nov: string[] = [];
		const dec: string[] = [];
		for (let n = 0; n < 160; n += 1) nov.push(ev(`tr_novtrace${String(n % 20).padStart(2, '0')}`, `2026-11-${String(1 + (n % 28)).padStart(2, '0')}T10:00:00.000Z`));
		for (let n = 0; n < 1890; n += 1) dec.push(ev(`tr_dectrace${String(n % 90).padStart(2, '0')}`, `2026-12-${String(1 + (n % 8)).padStart(2, '0')}T10:${String(n % 60).padStart(2, '0')}:00.000Z`));
		// One trace that started in November and went on in December, and the system trace on both sides.
		const wake = [ev('tr_wokeinnov001', '2026-11-27T10:00:00.000Z'), ev('tr_wokeinnov001', '2026-12-04T10:00:00.000Z')];
		const chat = [ev('tr_chat', '2026-11-15T10:00:00.000Z'), ev('tr_chat', '2026-12-06T10:00:00.000Z')];
		const filed = [...nov, ...dec, ...wake, ...chat];
		assert.equal(filed.length, 2054);
		mkdirSync(path.join(dir, 'trace'), { recursive: true });
		writeFileSync(rolledLogPath(live(dir), '2026-11'), `${filed.join('\n')}\n`);
		const only = ev('tr_justnewline', '2026-12-08T12:00:00.000Z');
		write(dir, [only]);
		return { all: [...filed, only], dec, nov, wake: [...wake, ...chat] };
	}

	test('the dry run counts correctly and changes nothing; apply keeps a backup, ends with the right files, and a rerun is a no-op with the same total', () => {
		const dir = folder();
		const { all, nov } = incident(dir);
		const now = at('2026-12-09T00:00:00.000Z');
		const before = countTraceLines(live(dir));
		assert.equal(before, 2055);
		const dry = rebalanceTraceLog(live(dir), now, { apply: false });
		assert.deepEqual([dry.before, dry.after, dry.changed], [2055, 2055, true]);
		assert.equal(dry.perFile['2026-11'], nov.length + 1, '160 November lines and the system trace\'s November line stay in the November file');
		assert.equal(dry.perFile.live, 2055 - 161);
		assert.equal(readFileSync(rolledLogPath(live(dir), '2026-11'), 'utf8').split('\n').filter(Boolean).length, 2054, 'a dry run changes nothing');
		assert.ok(!existsSync(`${live(dir)}.migrating`));

		const backup = path.join(dir, 'trace.bak-test');
		const done = rebalanceTraceLog(live(dir), now, { apply: true, backupDir: backup });
		assert.equal(countTraceLines(live(dir)), before, 'the same number of lines before and after');
		assert.equal(done.moved, 2055 - 161 - 1, 'the December lines (and the trace that woke) go back to the live file');
		assert.equal(month(dir, '2026-11').length, 161);
		assert.equal(linesOf(live(dir)).length, 1894);
		assertEachOnce(dir, all);
		assert.equal(linesOf(path.join(backup, 'trace', '2026-11.jsonl')).length, 2054, 'the original month file is kept');
		assert.equal(linesOf(path.join(backup, 'trace.jsonl')).length, 1);
		assert.equal(rebalanceTraceLog(live(dir), now, { apply: true, backupDir: backup }).changed, false, 'nothing left to do: no second backup is made');
		const again = rebalanceTraceLog(live(dir), now);
		assert.deepEqual([again.changed, again.moved], [false, 0]);
		assert.equal(countTraceLines(live(dir)), before);
		assert.ok(tracesIn(month(dir, '2026-11')).every((trace) => trace.startsWith('tr_novtrace') || trace === 'tr_chat'));
		assert.ok(tracesIn(linesOf(live(dir))).includes('tr_wokeinnov001'), 'the trace that started in November is whole in the live file');
	});
});

describe('a writer that opened the log before the roll and writes after it returned', () => {
	const now = at('2026-12-09T00:00:00.000Z');
	const keptOf = (plan: string): string[] => {
		const dir = path.join(plan, '..', '..', '.runtime', 'trace-roll', 'plans-alpha');
		return existsSync(dir) ? readdirSync(dir).map((name) => path.join(dir, name)) : [];
	};
	// The layout of a data folder, so the kept file lands in its .runtime/ and not beside the log.
	const planFolder = (): string => {
		const dir = path.join(folder(), 'plans', 'alpha');
		mkdirSync(dir, { recursive: true });
		return dir;
	};
	const setUp = () => {
		const dir = planFolder();
		const lines = [ev('tr_longgone001', '2026-10-02T10:00:00.000Z'), ev('tr_stillhere01', '2026-12-02T10:00:00.000Z')];
		write(dir, lines);
		const writer = openSync(live(dir), 'a');
		rebalanceTraceLog(live(dir), now);
		return { dir, lines, writer };
	};
	const everywhere = (dir: string): string[] => [...linesOf(live(dir)), ...rolledLogFiles(live(dir)).flatMap((entry) => linesOf(entry.file))];
	const append = (writer: number, line: string): void => {
		writeSync(writer, `${line}\n`);
		closeSync(writer);
	};

	test('its line is in the log exactly once after the next roll, a roll that changes nothing else, and the kept file is gone', () => {
		const { dir, lines, writer } = setUp();
		const late = ev('tr_stillhere01', '2026-12-08T10:00:00.000Z');
		append(writer, late);
		assert.ok(!everywhere(dir).includes(late), 'no reader has it yet');
		assert.equal(keptOf(dir).length, 1);
		assert.ok(!readdirSync(dir).some((name) => name.includes('migrating') || name.includes('kept')), 'nothing new beside the log, which git carries');
		const dry = rebalanceTraceLog(live(dir), now, { apply: false });
		assert.deepEqual([dry.before, dry.after, dry.duplicates, dry.changed], [3, 3, 0, true]);
		assert.equal(keptOf(dir).length, 1, 'a dry run collects nothing');
		rebalanceTraceLog(live(dir), now);
		assert.deepEqual([...everywhere(dir)].sort(), [...lines, late].sort());
		assert.deepEqual(keptOf(dir), []);
		assert.equal(rebalanceTraceLog(live(dir), now).changed, false);
	});

	test('a late line of the current month alone counts as a change, in the dry run and the apply, and the backup holds the files as they were', () => {
		const { dir, lines, writer } = setUp();
		const late = ev('tr_stillhere01', '2026-12-08T10:00:00.000Z');
		append(writer, late);
		const original = readFileSync(live(dir));
		const backup = path.join(dir, 'trace.bak-test');
		assert.equal(rebalanceTraceLog(live(dir), now, { apply: false }).changed, true);
		assert.equal(rebalanceTraceLog(live(dir), now, { apply: true, backupDir: backup }).changed, true);
		assert.deepEqual(readFileSync(path.join(backup, 'trace.jsonl')), original);
		assert.deepEqual([...everywhere(dir)].sort(), [...lines, late].sort());
		assert.deepEqual(keptOf(dir), []);
	});

	test('a late line of an old trace goes on to its month, while that roll sets the log aside again', () => {
		const { dir, lines, writer } = setUp();
		const late = ev('tr_longgone001', '2026-10-03T10:00:00.000Z');
		append(writer, late);
		const woken = ev('tr_longgone001', '2026-11-03T10:00:00.000Z');
		appendFileSync(live(dir), `${woken}\n`);
		rebalanceTraceLog(live(dir), now);
		assert.deepEqual([...everywhere(dir)].sort(), [...lines, late, woken].sort());
		assert.ok(month(dir, '2026-11').includes(late));
		assert.equal(keptOf(dir).length, 1, 'only this roll\'s own set-aside file is kept');
		rebalanceTraceLog(live(dir), now);
		assert.deepEqual(keptOf(dir), []);
		assert.equal(everywhere(dir).length, 4);
	});

	test('a line removed from the log since the roll (a prune) is not brought back from the kept file', () => {
		const { dir, writer } = setUp();
		closeSync(writer);
		rmSync(rolledLogPath(live(dir), '2026-10'));
		rebalanceTraceLog(live(dir), now);
		assert.equal(everywhere(dir).length, 1);
		assert.deepEqual(keptOf(dir), []);
	});
});

describe('appending never rolls', () => {
	test('an append in a new month adds one line to the live file and moves nothing', () => {
		const dir = folder();
		write(dir, [ev('tr_oldoldold01', '2026-10-01T10:00:00.000Z')]);
		appendFileSync(live(dir), '');
		appendLogLine(live(dir), ev('tr_newnewnew01', '2026-12-01T00:00:01.000Z'));
		assert.equal(linesOf(live(dir)).length, 2);
		assert.deepEqual(rolledLogFiles(live(dir)), []);
	});
});
