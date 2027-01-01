// An independent tester's attacks on the end-month trace roll, the autopilot proof across a roll, the board archive and the log-roll month reader.
// Each test states the rule it holds the code to (the user's words in specs/core/data-lifecycle.md). A red test here is a bug in the code.
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { autopilotState, autopilotSwitchPath } from '@agent-planner/core/storage/autopilot-switch.ts';
import { dedupeBoardArchive, readArchivedTask, writeBoardArchive, archivedTaskIds } from '@agent-planner/core/storage/board-archive.ts';
import { logMonthOf, migrateLogMonths, rolledLogFiles } from '@agent-planner/core/storage/log-roll.ts';
import { FIXED_TRACE_IDS, countTraceLines, rebalanceTraceLog } from '@agent-planner/core/storage/trace-roll.ts';

const made: string[] = [];
const scratch = (): string => {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'dl-attack-'));
	made.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ev = (trace: string, at: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ at, trace, plan: 'p', actor: 'agent', session: 's', action: 'x', target: 't', ...extra });
const put = (file: string, lines: string[], eol = '\n'): void => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, lines.length ? `${lines.join(eol)}${eol}` : '');
};
const lines = (file: string): string[] => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()) : []);
const monthFile = (live: string, month: string): string => path.join(path.dirname(live), 'trace', `${month}.jsonl`);
const allLines = (live: string): string[] => [...lines(live), ...lines(`${live}.migrating`), ...rolledLogFiles(live).flatMap((e) => lines(e.file))];
const NOW = new Date('2026-12-09T10:00:00.000Z');

describe('trace roll: end-month rule', () => {
	test('empty live file and missing trace folder are no-ops', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		expect(rebalanceTraceLog(live, NOW).changed).toBe(false); // missing file
		put(live, []);
		expect(rebalanceTraceLog(live, NOW).changed).toBe(false); // empty file
		expect(readTraceEvents(dir)).toEqual([]);
		expect(existsSync(path.join(dir, 'trace'))).toBe(false);
	});

	test('a trace spanning Nov 30 and Dec 1 lives whole in the month of its LAST event once December ended', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(live, [ev('tr_span00001', '2026-11-30T23:00:00.000Z'), ev('tr_span00001', '2026-12-01T00:30:00.000Z'), ev('tr_nov000001', '2026-11-10T00:00:00.000Z')]);
		rebalanceTraceLog(live, new Date('2027-01-05T00:00:00Z'));
		expect(lines(monthFile(live, '2026-12')).map((l) => JSON.parse(l).trace)).toEqual(['tr_span00001', 'tr_span00001']);
		expect(lines(monthFile(live, '2026-11')).map((l) => JSON.parse(l).trace)).toEqual(['tr_nov000001']);
		expect(lines(live)).toEqual([]);
	});

	test('a trace active this month stays in live with its older events; a finished one moves out; running again changes nothing', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(live, [ev('tr_active001', '2026-11-20T00:00:00.000Z'), ev('tr_active001', '2026-12-02T00:00:00.000Z'), ev('tr_done00001', '2026-10-02T00:00:00.000Z')]);
		const first = rebalanceTraceLog(live, NOW);
		expect(first.moved).toBe(1);
		expect(lines(live).length).toBe(2);
		const snapshot = allLines(live).join('|');
		const second = rebalanceTraceLog(live, NOW);
		expect(second.changed).toBe(false);
		expect(allLines(live).join('|')).toBe(snapshot);
	});

	test('the real incident: one month file holds 161 Nov and 1898 Dec lines; one repair puts each trace in one place, loses nothing, and is idempotent', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		const bad: string[] = [];
		for (let i = 0; i < 161; i += 1) bad.push(ev(`tr_nov${String(i % 20).padStart(6, '0')}`, `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T01:00:00.000Z`, { n: i }));
		for (let i = 0; i < 1898; i += 1) bad.push(ev(`tr_dec${String(i % 40).padStart(6, '0')}`, `2026-12-${String(1 + (i % 8)).padStart(2, '0')}T02:00:00.000Z`, { n: i }));
		put(monthFile(live, '2026-11'), bad);
		put(live, [ev('tr_autopilot', '2026-12-08T00:00:00.000Z', { n: 'a' })]);
		const before = countTraceLines(live);
		rebalanceTraceLog(live, NOW);
		expect(countTraceLines(live)).toBe(before);
		expect(lines(monthFile(live, '2026-11')).length).toBe(161);
		expect(lines(live).length).toBe(1898 + 1);
		// whole-trace: no trace id appears in two files
		const home = new Map<string, Set<string>>();
		for (const [file, ls] of [['live', lines(live)], ['nov', lines(monthFile(live, '2026-11'))]] as const) for (const l of ls) (home.get(JSON.parse(l).trace) ?? home.set(JSON.parse(l).trace, new Set()).get(JSON.parse(l).trace))?.add(file);
		expect([...home].filter(([id, files]) => !FIXED_TRACE_IDS.has(id) && files.size > 1)).toEqual([]);
		expect(rebalanceTraceLog(live, NOW).changed).toBe(false);
	});

	test('the same trace in two month files merges into the month of its last event', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(monthFile(live, '2026-10'), [ev('tr_twofiles01', '2026-10-30T00:00:00.000Z')]);
		put(monthFile(live, '2026-11'), [ev('tr_twofiles01', '2026-11-02T00:00:00.000Z')]);
		rebalanceTraceLog(live, NOW);
		expect(existsSync(monthFile(live, '2026-10'))).toBe(false);
		expect(lines(monthFile(live, '2026-11')).length).toBe(2);
	});

	test('constant system ids are split per line by their own month', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(live, [ev('tr_chat', '2026-10-31T23:59:59.999Z'), ev('tr_chat', '2026-11-01T00:00:00.000Z'), ev('tr_chat', '2026-12-03T00:00:00.000Z')]);
		rebalanceTraceLog(live, NOW);
		expect(lines(monthFile(live, '2026-10')).length).toBe(1);
		expect(lines(monthFile(live, '2026-11')).length).toBe(1);
		expect(lines(live).length).toBe(1);
	});

	test('UTC boundary with an offset time (+07): 2026-12-01T06:30+07:00 is Nov 30 UTC', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(live, [ev('tr_offset0001', '2026-12-01T06:30:00.000+07:00')]);
		rebalanceTraceLog(live, new Date('2027-02-01T00:00:00Z'));
		expect(lines(monthFile(live, '2026-11')).length).toBe(1);
	});

	test('a trace in a future month (clock skew) stays live, also when it sits in a month file, and is not lost', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(live, [ev('tr_future0001', '2027-03-01T00:00:00.000Z')]);
		put(monthFile(live, '2027-03'), [ev('tr_future0002', '2027-03-02T00:00:00.000Z')]);
		rebalanceTraceLog(live, NOW);
		expect(allLines(live).length).toBe(2);
		expect(rebalanceTraceLog(live, NOW).changed).toBe(false);
	});

	test('a trailing partial line, CRLF lines and non-JSON lines are kept (count preserved)', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		writeFileSync(live, `${ev('tr_crlf000001', '2026-10-01T00:00:00.000Z')}\r\n${ev('tr_crlf000002', '2026-12-02T00:00:00.000Z')}\r\nnot json\n{"trace":"tr_partial01","at":"2026-1`);
		const before = countTraceLines(live);
		rebalanceTraceLog(live, NOW);
		expect(countTraceLines(live)).toBe(before);
		expect(lines(monthFile(live, '2026-10')).length).toBe(1);
	});

	test('identical lines inside one file are all kept', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		const same = ev('tr_same000001', '2026-10-01T00:00:00.000Z');
		put(live, [same, same, same]);
		rebalanceTraceLog(live, NOW);
		expect(lines(monthFile(live, '2026-10')).length).toBe(3);
	});

	test('a stale .migrating (stop after step 1) is finished by a rerun with nothing lost', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(`${live}.migrating`, [ev('tr_stale00001', '2026-10-01T00:00:00.000Z'), ev('tr_stale00002', '2026-12-04T00:00:00.000Z')]);
		put(live, [ev('tr_fresh00001', '2026-12-05T00:00:00.000Z')]);
		rebalanceTraceLog(live, NOW);
		expect(existsSync(`${live}.migrating`)).toBe(false);
		expect(allLines(live).length).toBe(3);
	});

	test('dry run changes nothing on disk', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(live, [ev('tr_dry0000001', '2026-10-01T00:00:00.000Z')]);
		const report = rebalanceTraceLog(live, NOW, { apply: false });
		expect(report.changed).toBe(true);
		expect(lines(live).length).toBe(1);
		expect(existsSync(path.join(dir, 'trace'))).toBe(false);
	});

	test('apply with a backup keeps every original file, and refuses to reuse a backup folder', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		put(live, [ev('tr_bak00000001', '2026-10-01T00:00:00.000Z'), ev('tr_bak00000002', '2026-12-01T00:00:00.000Z')]);
		put(monthFile(live, '2026-09'), [ev('tr_bak00000003', '2026-09-01T00:00:00.000Z')]);
		const backup = path.join(dir, 'trace.bak-x');
		rebalanceTraceLog(live, NOW, { backupDir: backup });
		expect(lines(path.join(backup, 'trace.jsonl')).length).toBe(2);
		expect(lines(path.join(backup, 'trace', '2026-09.jsonl')).length).toBe(1);
		put(live, [ev('tr_bak00000004', '2026-08-01T00:00:00.000Z')]);
		expect(() => rebalanceTraceLog(live, NOW, { backupDir: backup })).toThrow();
		expect(lines(live).length).toBe(1); // nothing touched when it refused
	});

	test('a crash AFTER the set-aside, before the live file is rebuilt: readers still see every event (pending read), and no event is duplicated', () => {
		const dir = scratch();
		const live = path.join(dir, 'trace.jsonl');
		const a = ev('tr_mid00000001', '2026-12-02T00:00:00.000Z');
		const b = ev('tr_mid00000002', '2026-12-03T00:00:00.000Z');
		put(live, [a, b]);
		// Mid-roll state after step 2: the same lines in .migrating AND in the rebuilt live file.
		renameSync(live, `${live}.migrating`);
		put(live, [a, b]);
		const events = readTraceEvents(dir);
		expect(events.length).toBe(2); // each event once
	});
});

describe('autopilot proof across a roll', () => {
	const click = (action: string, at: string, nonce: string, plan = ''): string => JSON.stringify({ at, trace: 'tr_autopilot', plan: 'project:demo', actor: 'user', session: null, action, target: 'autopilot', detail: action === 'autopilot.off' ? '' : `nonce ${nonce}${plan ? ` plan ${plan}` : ''}` });
	const NONCE = 'a'.repeat(32);
	const setup = (): { data: string; state: string; trace: string; project: string } => {
		const data = scratch();
		const state = scratch();
		const project = path.join(data, 'projects', 'demo');
		mkdirSync(project, { recursive: true });
		return { data, state, trace: path.join(project, 'trace.jsonl'), project };
	};
	const writeSwitch = (state: string, sinceIso: string, nonce = NONCE): void => {
		const file = autopilotSwitchPath(state, 'demo');
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify({ v: 1, on: true, since: sinceIso, nonce, plan: '', takes: [] }));
	};
	const stateAt = (ctx: { data: string; state: string }, iso: string) => autopilotState({ stateDir: ctx.state, dataDir: ctx.data, projectId: 'demo', now: new Date(iso) });

	test('on late in November, rolled in December, still on within 24 h; off after 24 h', () => {
		const ctx = setup();
		put(ctx.trace, [click('autopilot.on', '2026-11-30T23:00:00.000Z', NONCE)]);
		writeSwitch(ctx.state, '2026-11-30T23:00:00.000Z');
		expect(stateAt(ctx, '2026-12-01T01:00:00.000Z').on).toBe(true);
		rebalanceTraceLog(ctx.trace, new Date('2026-12-01T01:00:00.000Z'));
		expect(existsSync(monthFile(ctx.trace, '2026-11'))).toBe(true);
		expect(stateAt(ctx, '2026-12-01T01:00:00.000Z').on).toBe(true);
		expect(stateAt(ctx, '2026-12-01T23:00:01.000Z').on).toBe(false);
	});

	test('on, then extend in the next month: still on after the roll, at every step', () => {
		const ctx = setup();
		put(ctx.trace, [click('autopilot.on', '2026-11-30T23:00:00.000Z', NONCE), click('autopilot.extend', '2026-12-01T20:00:00.000Z', 'b'.repeat(32))]);
		writeSwitch(ctx.state, '2026-11-30T23:00:00.000Z', 'b'.repeat(32));
		const at = '2026-12-02T10:00:00.000Z';
		expect(stateAt(ctx, at).on).toBe(true);
		rebalanceTraceLog(ctx.trace, new Date(at));
		expect(stateAt(ctx, at).on).toBe(true);
		// mid roll: live set aside
		renameSync(ctx.trace, `${ctx.trace}.migrating`);
		expect(stateAt(ctx, at).on).toBe(true);
	});

	test('a continuous run: on in Nov, extend in Dec, roll in January: the turn-on is two months back and must still prove the switch', () => {
		const ctx = setup();
		put(ctx.trace, [click('autopilot.on', '2026-11-20T10:00:00.000Z', NONCE), click('autopilot.extend', '2026-12-15T10:00:00.000Z', 'c'.repeat(32)), click('autopilot.extend', '2026-12-31T20:00:00.000Z', 'd'.repeat(32))]);
		writeSwitch(ctx.state, '2026-11-20T10:00:00.000Z', 'd'.repeat(32));
		const at = '2027-01-01T08:00:00.000Z';
		expect(stateAt(ctx, at).on).toBe(true);
		rebalanceTraceLog(ctx.trace, new Date(at));
		expect(stateAt(ctx, at).on).toBe(true);
	});

	test('the proof is read while the roll is in the middle of every step (pending + rolled + live all present)', () => {
		const ctx = setup();
		const lines0 = [click('autopilot.on', '2026-11-30T23:00:00.000Z', NONCE), ev('tr_other00001', '2026-10-01T00:00:00.000Z')];
		put(ctx.trace, lines0);
		writeSwitch(ctx.state, '2026-11-30T23:00:00.000Z');
		const at = new Date('2026-12-01T02:00:00.000Z');
		// step 1 only: set aside, no live file
		renameSync(ctx.trace, `${ctx.trace}.migrating`);
		expect(stateAt(ctx, at.toISOString()).on).toBe(true);
		renameSync(`${ctx.trace}.migrating`, ctx.trace);
		rebalanceTraceLog(ctx.trace, at);
		expect(stateAt(ctx, at.toISOString()).on).toBe(true);
	});

	test('an autopilot.off after an on in an older month closes it', () => {
		const ctx = setup();
		put(monthFile(ctx.trace, '2026-11'), [click('autopilot.on', '2026-11-30T23:00:00.000Z', NONCE)]);
		put(ctx.trace, [click('autopilot.off', '2026-12-01T00:30:00.000Z', '')]);
		writeSwitch(ctx.state, '2026-11-30T23:00:00.000Z');
		expect(stateAt(ctx, '2026-12-01T01:00:00.000Z').on).toBe(false);
	});
});

describe('log-roll months (history.jsonl)', () => {
	test('an offset time is placed by its UTC month', () => {
		expect(logMonthOf('2026-12-01T06:30:00.000+07:00')).toBe('2026-11');
	});
	test('migrateLogMonths files an offset time under its UTC month', () => {
		const dir = scratch();
		const file = path.join(dir, 'history.jsonl');
		put(file, [JSON.stringify({ at: '2026-12-01T06:30:00.000+07:00', x: 1 })]);
		migrateLogMonths(file, new Date('2027-02-01T00:00:00Z'));
		expect(readdirSync(path.join(dir, 'history'))).toEqual(['2026-11.jsonl']);
	});
});

describe('board archive: one month per task', () => {
	const task = (id: string, updatedAt: string) => ({ id, title: id, status: 'done', updatedAt, outcome: `o-${updatedAt}` }) as never;
	const cand = (id: string, at: string) => ({ id, month: at.slice(0, 7), task: task(id, at), state: null });

	test('re-archived across a year boundary leaves exactly one month file holding it', () => {
		const dir = scratch();
		writeBoardArchive(dir, [cand('t1', '2026-12-30T00:00:00.000Z')], new Date('2027-02-01T00:00:00Z'));
		writeBoardArchive(dir, [cand('t1', '2027-01-02T00:00:00.000Z')], new Date('2027-03-01T00:00:00Z'));
		expect([...archivedTaskIds(dir)]).toEqual([['t1', '2027-01']]);
		expect(readdirSync(path.join(dir, 'board-archive'))).toEqual(['2027-01.json']);
		expect((readArchivedTask(dir, 't1', '2027-01')?.plan as { outcome?: string }).outcome).toBe('o-2027-01-02T00:00:00.000Z');
	});

	test('a task in the same month archived twice: second row replaces the first', () => {
		const dir = scratch();
		writeBoardArchive(dir, [cand('t1', '2026-12-01T00:00:00.000Z')]);
		writeBoardArchive(dir, [cand('t1', '2026-12-05T00:00:00.000Z')]);
		expect((readArchivedTask(dir, 't1', '2026-12')?.plan as { outcome?: string }).outcome).toBe('o-2026-12-05T00:00:00.000Z');
	});

	test('offset updatedAt is filed by UTC month', () => {
		const dir = scratch();
		const at = '2026-12-01T06:00:00.000+07:00'; // Nov 30 23:00Z
		writeBoardArchive(dir, [{ id: 't1', month: new Date(at).toISOString().slice(0, 7), task: task('t1', at), state: null }]);
		expect([...archivedTaskIds(dir)]).toEqual([['t1', '2026-11']]);
	});

	test('a task id of __proto__ or constructor does not corrupt a month file', () => {
		const dir = scratch();
		writeBoardArchive(dir, [cand('constructor', '2026-12-01T00:00:00.000Z')]);
		expect([...archivedTaskIds(dir)]).toEqual([['constructor', '2026-12']]);
	});
});
