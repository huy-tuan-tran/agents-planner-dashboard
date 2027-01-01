// The append-only logs (trace.jsonl, history.jsonl) are kept by month: the file in its place holds the current month (and any line whose time cannot be
// read), and the months before it are in <log name>/YYYY-MM.jsonl (trace/2026-11.jsonl). A reader that needs history reads the months it asks for
// (`logFiles`, `readLogText`). specs/core/data-lifecycle.md, "Logs".
//
// - Only ONE writer rolls: `migrateLogMonths`, which the dashboard server runs at its start. A CLI append (`appendLogLine`) never rolls, so no command
//   moves lines of the log mid-run (a merge, a hook): it only appends.
// - A line goes to the month of its own `at` (UTC), and only a line whose month is strictly before `now`'s month moves. The current month's lines never leave the file.
// - Nothing here deletes a line: the month files are written before the log is rewritten, and the original stays as `<log>.migrating` until the end.

import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { errorCode, writeFileAtomic } from './fs-safe.ts';

const MONTH_FILE_RE = /^(\d{4}-(?:0[1-9]|1[0-2]))\.jsonl$/;
const INVALID_MONTH = 'invalid log month';

/** The YYYY-MM (UTC) of an ISO time, or '' when it is not a time. */
export const logMonthOf = (iso: unknown): string => {
	if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return '';
	return new Date(iso).toISOString().slice(0, 7);
};

/** <folder of the log>/<log name without .jsonl>/YYYY-MM.jsonl: where the month `month` of `file` is kept once it rolled. */
export function rolledLogPath(file: string, month: string): string {
	if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError(INVALID_MONTH);
	return path.join(path.dirname(file), path.basename(file, '.jsonl'), `${month}.jsonl`);
}

const rolledDir = (file: string): string => path.join(path.dirname(file), path.basename(file, '.jsonl'));

/** Appends one line (with its newline) to the log. It never rolls: only the server's migration moves lines out of the file. */
export function appendLogLine(file: string, line: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	appendFileSync(file, line.endsWith('\n') ? line : `${line}\n`, 'utf8');
}

/** The rolled month files of a log, oldest first. */
export function rolledLogFiles(file: string): { month: string; file: string }[] {
	try {
		return readdirSync(rolledDir(file))
			.flatMap((name) => {
				const month = MONTH_FILE_RE.exec(name)?.[1];
				return month ? [{ month, file: path.join(rolledDir(file), name) }] : [];
			})
			.sort((a, b) => (a.month < b.month ? -1 : 1));
	} catch {
		return [];
	}
}

/** The files that hold a log, oldest first: its rolled months (only the newest `recentMonths` of them when given), the `.migrating` original while a split is unfinished, then the current file when it exists. */
export function logFiles(file: string, { recentMonths }: { recentMonths?: number } = {}): string[] {
	const rolled = rolledLogFiles(file).map((entry) => entry.file);
	const kept = recentMonths === undefined ? rolled : recentMonths <= 0 ? [] : rolled.slice(-recentMonths);
	const pending = `${file}.migrating`;
	return [...kept, ...(existsSync(pending) ? [pending] : []), ...(existsSync(file) ? [file] : [])];
}

/** The text of a log across its months (oldest first, each file ending in a newline); '' when nothing exists. */
export function readLogText(file: string, options: { recentMonths?: number } = {}): string {
	let text = '';
	for (const part of logFiles(file, options)) {
		try {
			const piece = readFileSync(part, 'utf8');
			text += piece.endsWith('\n') || !piece ? piece : `${piece}\n`;
		} catch {
			// a file that went away between the listing and the read
		}
	}
	return text;
}

export interface LogMigrationReport {
	/** The months written to their own files (the current month stays in the log's place). */
	months: string[];
	/** Lines moved out of the current file. */
	moved: number;
}

export const splitLines = (text: string): string[] => text.split('\n').filter((line) => line.trim());

/**
 * Splits a log that holds lines of several months: every line of a month before `now`'s goes to that month's file (merged with what the file
 * holds, without repeating a line) and the rest stays in the log's place. A line with no readable `at` stays. Idempotent and lossless: the log is
 * first renamed to `<log>.migrating` (an append meanwhile starts a fresh file, never lost), the month files are written, the lines that stay are
 * appended to the current file unless it already has them, and only then is the renamed file removed. A stop at any point leaves the lines in at
 * least one place, and a rerun finishes the job from the `.migrating` file.
 */
export function migrateLogMonths(file: string, now: Date = new Date()): LogMigrationReport {
	const report: LogMigrationReport = { months: [], moved: 0 };
	const pending = `${file}.migrating`;
	const current = logMonthOf(now.toISOString());
	const monthOfLine = (line: string): string => {
		try {
			return logMonthOf((JSON.parse(line) as { at?: unknown } | null)?.at);
		} catch {
			return '';
		}
	};
	if (!existsSync(pending)) {
		if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return report;
		if (!splitLines(readFileSync(file, 'utf8')).some((line) => { const month = monthOfLine(line); return month !== '' && month < current; })) return report;
		renameSync(file, pending);
	}
	const byMonth = new Map<string, string[]>();
	const keep: string[] = [];
	for (const line of splitLines(readFileSync(pending, 'utf8'))) {
		const month = monthOfLine(line);
		if (!month || month >= current) {
			keep.push(line);
			continue;
		}
		byMonth.set(month, [...(byMonth.get(month) ?? []), line]);
	}
	for (const [month, lines] of [...byMonth].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
		const target = rolledLogPath(file, month);
		mkdirSync(path.dirname(target), { recursive: true });
		const existing = existsSync(target) ? splitLines(readFileSync(target, 'utf8')) : [];
		const have = new Set(existing);
		writeFileAtomic(target, `${[...existing, ...lines.filter((line) => !have.has(line))].join('\n')}\n`);
		report.months.push(month);
		report.moved += lines.length;
	}
	if (keep.length) {
		if (existsSync(file)) {
			// An append (or a rerun) already made the file: the lines that stay are added unless it has them.
			const present = new Set(splitLines(readFileSync(file, 'utf8')));
			const missing = keep.filter((line) => !present.has(line));
			if (missing.length) appendFileSync(file, `${missing.join('\n')}\n`, 'utf8');
		} else {
			// The usual case: the lines that stay become the log again in their time order, by a hard link that never replaces a file made meanwhile.
			const staging = `${file}.keep`;
			writeFileSync(staging, `${keep.join('\n')}\n`, 'utf8');
			try {
				linkSync(staging, file);
			} catch (err) {
				if (errorCode(err) !== 'EEXIST') throw err;
				appendFileSync(file, `${keep.join('\n')}\n`, 'utf8');
			} finally {
				unlinkSync(staging);
			}
		}
	}
	unlinkSync(pending);
	return report;
}

export interface LogRepairReport {
	/** Lines of the current month (or later) found in a rolled month file (what a roll by the first line's month put there). */
	found: number;
	/** The months of the rolled files that held them. */
	files: string[];
	/** Lines that were (or would be) written back into the log: found, minus those it already has. */
	restored: number;
}

/**
 * One-off repair of a log whose roll filed lines of the current month (or later) in a rolled month file: they are merged back into the log in time order
 * (a line the log already has is not repeated) and removed from the rolled file (which is removed when it ends up empty). Lossless and crash-safe: the
 * merged log is written first (atomically), the rolled files are rewritten after, so a stop leaves a line in both places and a rerun removes the copy.
 * `apply: false` only counts. Run it while nothing appends to the log: an append between its read and its write would be lost.
 */
export function repairRolledLog(file: string, now: Date = new Date(), apply = false): LogRepairReport {
	const current = logMonthOf(now.toISOString());
	const report: LogRepairReport = { found: 0, files: [], restored: 0 };
	const moving: string[] = [];
	const rewrites: { file: string; keep: string[] }[] = [];
	for (const rolled of rolledLogFiles(file)) {
		const keep: string[] = [];
		let hit = 0;
		for (const text of splitLines(readFileSync(rolled.file, 'utf8'))) {
			let month = '';
			try {
				month = logMonthOf((JSON.parse(text) as { at?: unknown } | null)?.at);
			} catch {
				month = '';
			}
			if (month !== '' && month >= current) {
				moving.push(text);
				hit += 1;
			} else keep.push(text);
		}
		if (hit) {
			report.files.push(rolled.month);
			report.found += hit;
			rewrites.push({ file: rolled.file, keep });
		}
	}
	const existing = existsSync(file) ? splitLines(readFileSync(file, 'utf8')) : [];
	const have = new Set(existing);
	const added = [...new Set(moving)].filter((text) => !have.has(text));
	report.restored = added.length;
	if (!apply || report.found === 0) return report;
	// Time order: a stable sort by `at`; a line with no readable time keeps its place after the line before it.
	let last = 0;
	const keyed = [...existing, ...added].map((text, index) => {
		let at = Number.NaN;
		try {
			at = Date.parse(String((JSON.parse(text) as { at?: unknown } | null)?.at));
		} catch {
			at = Number.NaN;
		}
		if (Number.isFinite(at)) last = at;
		return { text, key: last, index };
	});
	keyed.sort((a, b) => a.key - b.key || a.index - b.index);
	if (added.length) writeFileAtomic(file, `${keyed.map((entry) => entry.text).join('\n')}\n`);
	for (const rewrite of rewrites) {
		if (rewrite.keep.length) writeFileAtomic(rewrite.file, `${rewrite.keep.join('\n')}\n`);
		else unlinkSync(rewrite.file);
	}
	return report;
}
