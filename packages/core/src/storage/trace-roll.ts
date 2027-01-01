// trace.jsonl is kept by month, and a trace is never split (the user, 2026-12-09: "to simple a full trace don't allow belong to 2 months, only count the
// start months", then "end month"): a whole trace lives in ONE file, the month of its LAST event.
//
// - The live trace.jsonl holds every trace with an event in the current UTC month, whole, with its earlier events too.
// - A trace whose last event is in an earlier month lives whole in trace/<that month>.jsonl; a past month's file holds finished traces only.
// - A trace that wakes up after a quiet month (new events appended to trace.jsonl for a trace a month file holds) moves back whole into the live file at the
//   next roll; until then a reader merges both files.
// - The constant system ids (`FIXED_TRACE_IDS`: tr_chat, tr_autopilot, ...) never end, so they are split per line by each line's own month instead.
// - A line with no trace id, a line that does not parse and a line whose trace has no readable time stay in the file they are in.
// - Only ONE writer rolls: `rebalanceTraceLog`, run by the dashboard server's start (and by `data.ts repair-roll`). Every other writer only appends to
//   trace.jsonl. Months are UTC, so no time zone moves a line.
// - Lossless and crash-safe: the live file is set aside as `<log>.migrating` (an append meanwhile starts a fresh file), the new live content and the month
//   files are written, and the set-aside file goes last; a stop leaves every line in at least one place and a rerun finishes the job.
// - A writer that opened the log before it was set aside can write into it after the roll returned, so the set-aside file is not deleted: it is kept in
//   `.runtime/` (never committed) until the next roll, which reads what was written into it since, and then deletes it. No reader reads a kept file.
//
// specs/core/data-lifecycle.md, "Logs".

import { appendFileSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { errorCode, writeFileAtomic } from './fs-safe.ts';
import { logMonthOf, rolledLogFiles, rolledLogPath, splitLines } from './log-roll.ts';

/** Trace ids written under a constant name: they never end, so a whole-trace rule cannot apply and they are split by month per line. */
export const FIXED_TRACE_IDS: ReadonlySet<string> = new Set(['tr_chat', 'tr_autopilot', 'tr_ask', 'tr_legacy', 'tr_network', 'tr_mainhealth', 'tr_library']);

const LINES_LOST = 'a trace roll would lose lines';
const SETTLE_ROUNDS = 5;
const BACKUP_EXISTS = 'the backup folder already exists';

export interface TraceRebalanceReport {
	/** The month files that receive lines (or lose them), oldest first. */
	months: string[];
	/** Lines that change file. */
	moved: number;
	/** Of those, lines that move from a month file back into the live file (a trace that woke up). */
	woken: number;
	/** Lines in each file after the rule is applied ("live" is trace.jsonl), and in all before and after (equal unless a copy in two files was merged). */
	perFile: Record<string, number>;
	before: number;
	after: number;
	/** The same line found in two files (a stop left a copy): kept once. */
	duplicates: number;
	changed: boolean;
}

interface Row {
	text: string;
	trace: string;
	ms: number;
	origin: string;
}

const LIVE = 'live';

interface Plan {
	report: TraceRebalanceReport;
	output: Map<string, string[]>;
	changedKeys: string[];
}

function parseRow(text: string, origin: string): Row {
	try {
		const record = JSON.parse(text) as { trace?: unknown; at?: unknown } | null;
		const trace = typeof record?.trace === 'string' ? record.trace : '';
		const ms = typeof record?.at === 'string' ? Date.parse(record.at) : Number.NaN;
		return { text, trace, ms, origin };
	} catch {
		return { text, trace: '', ms: Number.NaN, origin };
	}
}

const monthOfMs = (ms: number): string => logMonthOf(new Date(ms).toISOString());

function readLines(file: string): string[] {
	try {
		return splitLines(readFileSync(file, 'utf8'));
	} catch {
		return [];
	}
}

// `<the bytes the last roll read>.<unique>`: only what comes after them is new, so a line a later prune removed is never brought back.
const KEPT_NAME_RE = /^(\d+)\.[0-9-]+$/;

/** `<data folder>/.runtime/trace-roll/<scope>/`: on the log's file system, so a writer's open file still points at the renamed one. */
function keptDir(file: string): string {
	const folder = path.dirname(path.resolve(file));
	const group = path.basename(path.dirname(folder));
	const name = path.basename(folder);
	if (group === 'plans' || group === 'projects') return path.join(path.dirname(path.dirname(folder)), '.runtime', 'trace-roll', `${group}-${name}`);
	return path.join(name === 'global' ? path.dirname(folder) : folder, '.runtime', 'trace-roll', name === 'global' ? name : 'log');
}

/** The kept files and the lines written into them since the last roll that no other file of the log holds. */
function readKept(file: string): { files: string[]; late: string[] } {
	const dir = keptDir(file);
	const files: string[] = [];
	const added: string[] = [];
	let names: string[] = [];
	try {
		names = readdirSync(dir).sort();
	} catch {
		// nothing was ever kept
	}
	for (const name of names) {
		const read = KEPT_NAME_RE.exec(name)?.[1];
		if (read === undefined) continue;
		const kept = path.join(dir, name);
		files.push(kept);
		added.push(...splitLines(readFileSync(kept).subarray(Number(read)).toString('utf8')));
	}
	if (!added.length) return { files, late: added };
	const held = new Set([file, `${file}.migrating`, ...rolledLogFiles(file).map((entry) => entry.file)].flatMap(readLines));
	return { files, late: added.filter((text) => !held.has(text)) };
}

/** The set-aside file is renamed, not deleted: the next roll reads what a writer still adds to it. */
function keepSetAside(file: string, pending: string, bytesRead: number): void {
	const dir = keptDir(file);
	mkdirSync(dir, { recursive: true });
	try {
		renameSync(pending, path.join(dir, `${bytesRead}.${Date.now()}-${process.pid}`));
	} catch (err) {
		// A `.runtime/` on another file system cannot take the file: it goes now, as its lines were just read.
		if (errorCode(err) !== 'EXDEV') throw err;
		unlinkSync(pending);
	}
}

/**
 * Applies the end-month rule to trace.jsonl and its month files at `now`. `apply: false` only reports what would happen. `backupDir` (given with `apply`)
 * receives a copy of every file first and is kept. Idempotent: a second run finds everything in place.
 */
export function rebalanceTraceLog(file: string, now: Date = new Date(), { apply = true, backupDir = '' }: { apply?: boolean; backupDir?: string } = {}): TraceRebalanceReport {
	const current = logMonthOf(now.toISOString());
	const pending = `${file}.migrating`;
	const kept = readKept(file);
	// What the last roll's kept file received since comes into the live file, so the rule places it like any line.
	const collectKept = (): void => {
		if (kept.late.length) appendFileSync(file, `${kept.late.join('\n')}\n`, 'utf8');
		for (const used of kept.files) unlinkSync(used);
	};
	// One pass of the rule over what the files hold right now, and `late`: kept lines not collected into them yet.
	const plan = (late: string[] = []): Plan => {
		const liveBefore = [...readLines(pending)];
		const havePending = new Set(liveBefore);
		for (const text of readLines(file)) if (!havePending.has(text)) liveBefore.push(text);
		liveBefore.push(...late);
		const sources: { key: string; lines: string[] }[] = [{ key: LIVE, lines: liveBefore }, ...rolledLogFiles(file).map((entry) => ({ key: entry.month, lines: readLines(entry.file) }))];

		// A line found in an earlier file as well is a copy a stop left: it is kept once, in the first file that holds it.
		const rows: Row[] = [];
		const seen = new Set<string>();
		let duplicates = 0;
		let before = 0;
		for (const source of sources) {
			const own = new Set<string>();
			for (const text of source.lines) {
				before += 1;
				if (seen.has(text) && !own.has(text)) {
					duplicates += 1;
					continue;
				}
				own.add(text);
				rows.push(parseRow(text, source.key));
			}
			for (const text of own) seen.add(text);
		}

		const lastMs = new Map<string, number>();
		for (const row of rows) {
			if (row.trace && !FIXED_TRACE_IDS.has(row.trace) && Number.isFinite(row.ms)) lastMs.set(row.trace, Math.max(lastMs.get(row.trace) ?? Number.NEGATIVE_INFINITY, row.ms));
		}
		const targetOf = (row: Row): string => {
			if (!row.trace) return row.origin;
			const ms = FIXED_TRACE_IDS.has(row.trace) ? row.ms : lastMs.get(row.trace);
			if (ms === undefined || !Number.isFinite(ms)) return row.origin;
			const month = monthOfMs(ms);
			return month < current ? month : LIVE;
		};

		// Output files: the lines that stay keep their order, the incoming ones follow in the order they were read.
		const output = new Map<string, string[]>();
		for (const source of sources) output.set(source.key, []);
		let moved = 0;
		let woken = 0;
		for (const row of rows) {
			const target = targetOf(row);
			if (!output.has(target)) output.set(target, []);
			output.get(target)?.push(row.text);
			if (target !== row.origin) {
				moved += 1;
				if (target === LIVE) woken += 1;
			}
		}
		const sameAs = (key: string): boolean => {
			const original = sources.find((source) => source.key === key)?.lines ?? [];
			const next = output.get(key) ?? [];
			return original.length === next.length && original.every((text, index) => text === next[index]);
		};
		const changedKeys = [...output.keys()].filter((key) => !sameAs(key));
		const perFile: Record<string, number> = {};
		let after = 0;
		for (const [key, lines] of [...output].sort((a, b) => (a[0] === LIVE ? 1 : b[0] === LIVE ? -1 : a[0] < b[0] ? -1 : 1))) {
			if (lines.length) perFile[key] = lines.length;
			after += lines.length;
		}
		const months = changedKeys.filter((key) => key !== LIVE).sort();
		const report: TraceRebalanceReport = { months, moved, woken, perFile, before, after, duplicates, changed: changedKeys.length > 0 || late.length > 0 || existsSync(pending) };
		return { report, output, changedKeys };
	};
	const first = plan(kept.late);
	const { report } = first;
	if (!apply) return report;
	if (!report.changed) {
		collectKept();
		return report;
	}
	const checked = (made: Plan): void => {
		if (made.report.after + made.report.duplicates !== made.report.before) throw new RangeError(LINES_LOST);
	};
	checked(first);

	if (backupDir) {
		if (existsSync(backupDir)) throw new RangeError(BACKUP_EXISTS);
		mkdirSync(path.join(backupDir, path.basename(file, '.jsonl')), { recursive: true });
		for (const source of [file, pending]) if (existsSync(source)) copyFileSync(source, path.join(backupDir, path.basename(source)));
		for (const entry of rolledLogFiles(file)) copyFileSync(entry.file, path.join(backupDir, path.basename(file, '.jsonl'), path.basename(entry.file)));
	}
	// After the backup, which holds the files as they were.
	collectKept();

	// 1. The live file is set aside FIRST (an append meanwhile starts a fresh file); the plan below reads the set-aside file, so nothing appended before the
	// rename is missed. A pending file already there is the same set-aside of a stopped run.
	if ((first.changedKeys.includes(LIVE) || existsSync(pending)) && !existsSync(pending) && existsSync(file)) renameSync(file, pending);
	const settingAside = existsSync(pending);

	const write = (made: Plan): void => {
		// 2. The live content that stays or comes back: a hard link that never replaces a file an append made meanwhile.
		const liveLines = made.output.get(LIVE) ?? [];
		if ((made.changedKeys.includes(LIVE) || settingAside) && liveLines.length) {
			if (existsSync(file)) {
				const present = new Set(readLines(file));
				const missing = liveLines.filter((text) => !present.has(text));
				if (missing.length) appendFileSync(file, `${missing.join('\n')}\n`, 'utf8');
			} else {
				const staging = `${file}.keep`;
				writeFileSync(staging, `${liveLines.join('\n')}\n`, 'utf8');
				try {
					linkSync(staging, file);
				} catch (err) {
					if (errorCode(err) !== 'EEXIST') throw err;
					appendFileSync(file, `${liveLines.join('\n')}\n`, 'utf8');
				} finally {
					unlinkSync(staging);
				}
			}
		}
		// 3. The month files, each atomic; one left with nothing is removed.
		for (const key of made.changedKeys) {
			if (key === LIVE) continue;
			const lines = made.output.get(key) ?? [];
			const target = rolledLogPath(file, key);
			if (lines.length) {
				mkdirSync(path.dirname(target), { recursive: true });
				writeFileAtomic(target, `${lines.join('\n')}\n`);
			} else if (existsSync(target)) unlinkSync(target);
		}
	};

	// An appender that opened the old file before the rename can still write into the set-aside file: plan again from what it holds now, until a pass finds
	// no line that no earlier pass placed.
	let made = settingAside ? plan() : first;
	if (settingAside) checked(made);
	for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
		write(made);
		if (!settingAside) break;
		const placed = new Set<string>();
		for (const lines of made.output.values()) for (const text of lines) placed.add(text);
		if (readLines(pending).every((text) => placed.has(text))) break;
		made = plan();
		checked(made);
	}
	// 4. The set-aside file leaves last: a line that landed since the last pass goes to the live file, and the file is kept for one more read.
	if (existsSync(pending)) {
		const bytes = readFileSync(pending);
		const placed = new Set<string>();
		for (const lines of made.output.values()) for (const text of lines) placed.add(text);
		const late = splitLines(bytes.toString('utf8')).filter((text) => !placed.has(text));
		if (late.length) appendFileSync(file, `${late.join('\n')}\n`, 'utf8');
		// Counted to the last whole line, so a line still being written is read whole next time.
		keepSetAside(file, pending, bytes.lastIndexOf('\n') + 1);
	}
	return report;
}

/** Every line of the live file and the month files (a count for the checks of the repair and the tests). */
export function countTraceLines(file: string): number {
	return readLines(file).length + rolledLogFiles(file).reduce((sum, entry) => sum + readLines(entry.file).length, 0);
}
