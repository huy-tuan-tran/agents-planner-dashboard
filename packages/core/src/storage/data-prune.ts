// What a prune of one plan or project folder removes, and the removal itself. A prune is the one place the dashboard deletes history, so it only ever runs on
// the user's click (POST /api/data/prune) or words (`data.ts prune`, the gate in domain/prune-gate.ts): this file holds the work, never the permission.
// specs/core/data-lifecycle.md, "Prune".
//
// What is older than N months (by the time a card was archived, and by the month of a rolled log):
//   - archived review cards (done/YYYY-MM/<id>.md, their index lines) and the attachment folders of those cards (attachments/<id>/)
//   - rolled log months (trace/YYYY-MM.jsonl, history/YYYY-MM.jsonl)
// `picturesOnly` removes only the attachment folders of those cards: their text stays. Never touched: live cards, the current logs, board-archive/, docs/,
// comments.jsonl, plan.json, state.json. A path is built only from a validated card id or month, never from text.

import { existsSync, lstatSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { appendArchiveEntry, findArchivedCard, readArchiveIndex } from './archive-index.ts';
import { rolledLogFiles } from './log-roll.ts';

export interface PruneOptions {
	/** A plan's or a project's folder. */
	root: string;
	/** Remove what is older than this many months. */
	months: number;
	picturesOnly?: boolean;
	dryRun?: boolean;
	now?: Date;
}

export interface PruneCount {
	count: number;
	bytes: number;
}

export interface PruneReport {
	/** Everything archived before this time is removed. */
	cutoff: string;
	dryRun: boolean;
	picturesOnly: boolean;
	cards: PruneCount;
	attachments: PruneCount;
	logs: PruneCount;
	totalBytes: number;
	/** The ids of the cards (or, picturesOnly, of the attachment folders) removed, for the trace line. */
	ids: string[];
}

export const PRUNE_MONTHS_MAX = 120;

/** The time `months` calendar months before `now` (UTC), as an ISO string. */
export function pruneCutoff(now: Date, months: number): string {
	const cut = new Date(now.getTime());
	cut.setUTCMonth(cut.getUTCMonth() - months);
	return cut.toISOString();
}

function treeBytes(file: string): number {
	let info: ReturnType<typeof lstatSync>;
	try {
		info = lstatSync(file);
	} catch {
		return 0;
	}
	if (!info.isDirectory()) return info.size;
	let total = 0;
	for (const name of readdirSync(file)) total += treeBytes(path.join(file, name));
	return total;
}

/** The attachment folder of a card when it is a real folder (never a link, whatever it points at). */
function attachmentFolder(root: string, id: string): string | null {
	const folder = path.join(root, 'attachments', id);
	try {
		return lstatSync(folder).isDirectory() ? folder : null;
	} catch {
		return null;
	}
}

const formatBytes = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`);

/** The lines `data.ts prune` and the page's preview show: what is (or would be) removed, with counts and sizes. */
export function pruneLines(report: PruneReport): string[] {
	const verb = report.dryRun ? 'would remove' : 'removed';
	const lines = [`${verb}, older than ${report.cutoff.slice(0, 10)}:`];
	if (!report.picturesOnly) lines.push(`  ${report.cards.count} archived card(s) (${formatBytes(report.cards.bytes)})`);
	lines.push(`  ${report.attachments.count} attachment folder(s) of archived cards (${formatBytes(report.attachments.bytes)})`);
	if (!report.picturesOnly) lines.push(`  ${report.logs.count} rolled log month file(s) (${formatBytes(report.logs.bytes)})`);
	lines.push(`  total ${formatBytes(report.totalBytes)}`);
	return lines;
}

/** Works out what a prune removes and, unless `dryRun`, removes it. */
const STRICT_ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export function pruneFolder({ root, months, picturesOnly = false, dryRun = true, now = new Date() }: PruneOptions): PruneReport {
	if (!Number.isInteger(months) || months < 1 || months > PRUNE_MONTHS_MAX) throw new RangeError('months out of range');
	const cutoff = pruneCutoff(now, months);
	const cutoffMs = Date.parse(cutoff);
	const doneDir = path.join(root, 'done');
	const report: PruneReport = { cutoff, dryRun, picturesOnly, cards: { count: 0, bytes: 0 }, attachments: { count: 0, bytes: 0 }, logs: { count: 0, bytes: 0 }, totalBytes: 0, ids: [] };
	for (const entry of readArchiveIndex(doneDir)) {
		// Numeric and fail closed: a time that does not parse (garbage, hand-edited) or is not before the cutoff (any offset, a future date) is never pruned.
		// Date.parse accepts loose strings ("1", "2020", "Jan 5"): only a full ISO time with a zone counts.
		if (!STRICT_ISO_TIME.test(entry.archivedAt)) continue;
		const archivedMs = Date.parse(entry.archivedAt);
		if (!Number.isFinite(archivedMs) || !(archivedMs < cutoffMs)) continue;
		// A stale index line must never reach a live card's files: the card has to be archived and not back in pending/ or pickup/.
		if (findArchivedCard(doneDir, entry.id) === null || existsSync(path.join(root, 'pending', `${entry.id}.md`)) || existsSync(path.join(root, 'pickup', `${entry.id}.md`))) continue;
		const attachments = attachmentFolder(root, entry.id);
		const card = picturesOnly ? null : findArchivedCard(doneDir, entry.id);
		if (!attachments && !card) continue;
		if (attachments) {
			report.attachments.count += 1;
			report.attachments.bytes += treeBytes(attachments);
		}
		if (card) {
			report.cards.count += 1;
			report.cards.bytes += lstatSync(card).size;
		}
		report.ids.push(entry.id);
		if (dryRun) continue;
		if (attachments) rmSync(attachments, { recursive: true, force: true });
		if (card) {
			unlinkSync(card);
			appendArchiveEntry(doneDir, { id: entry.id, removed: true });
		}
	}
	if (!picturesOnly) {
		// Rolled months are validated YYYY-MM names; a month is compared as the time its last day ends, numerically.
		for (const name of ['trace.jsonl', 'history.jsonl']) {
			for (const rolled of rolledLogFiles(path.join(root, name))) {
				// A whole month is removed only when it ended before the cutoff: the month that holds the cutoff stays.
				const [year, month] = rolled.month.split('-').map(Number);
				const monthEnd = Date.UTC(year ?? 0, month ?? 0, 1);
				if (!Number.isFinite(monthEnd) || !(monthEnd <= cutoffMs)) continue;
				report.logs.count += 1;
				report.logs.bytes += treeBytes(rolled.file);
				if (!dryRun) unlinkSync(rolled.file);
			}
		}
	}
	report.totalBytes = report.cards.bytes + report.attachments.bytes + report.logs.bytes;
	return report;
}
