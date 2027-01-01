// Auto-saved resume docs (docs/archive/<stamp>-resume-auto-<owner>.md, left there by the PreCompact hook once a newer one exists) older than 30 days are
// folded into one doc per month, docs/archive/resume-auto-YYYY-MM.md: each becomes a section that holds the original file's text byte for byte, and the
// original goes only after the month file holds it. Nothing but resume-auto docs is touched (a decision doc, a report, a note never is), and nothing
// is lost. specs/core/data-lifecycle.md, "Docs".

import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './fs-safe.ts';

export const RESUME_FOLD_DAYS = 30;
const AUTO_RESUME_RE = /^(\d{4})(\d{2})(\d{2})-\d{6}-resume-auto-[a-z0-9-]+\.md$/;
const DAY_MS = 24 * 3600 * 1000;
/** A folded file is never read back by a doc list (it sits in archive/); this marks each section so a rerun does not add it twice. */
const marker = (name: string): string => `<!-- folded-resume-doc: ${name} -->`;

export interface ResumeFoldReport {
	/** The resume docs now inside a month file (the originals removed). */
	folded: string[];
	/** The month files written. */
	months: string[];
}

/** Folds the old auto resume docs of an archive folder (`docs/archive/`) into its monthly docs. Idempotent; a stop between the write and the removal leaves a copy that the rerun removes. */
export function foldResumeDocs(archiveDir: string, now: Date = new Date(), days: number = RESUME_FOLD_DAYS): ResumeFoldReport {
	const report: ResumeFoldReport = { folded: [], months: [] };
	let names: string[];
	try {
		names = readdirSync(archiveDir).sort();
	} catch {
		return report;
	}
	const cutoff = now.getTime() - days * DAY_MS;
	const byMonth = new Map<string, string[]>();
	for (const name of names) {
		const match = AUTO_RESUME_RE.exec(name);
		if (!match) continue;
		const day = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
		if (!(day < cutoff) || !lstatSync(path.join(archiveDir, name)).isFile()) continue;
		const month = `${match[1]}-${match[2]}`;
		byMonth.set(month, [...(byMonth.get(month) ?? []), name]);
	}
	for (const [month, files] of byMonth) {
		const target = path.join(archiveDir, `resume-auto-${month}.md`);
		const current = existsSync(target) ? readFileSync(target, 'utf8') : `# Auto-saved resume docs of ${month}\n\nFolded from docs/archive/: each section is one resume doc, its text unchanged.\n`;
		let text = current;
		for (const name of files) {
			if (text.includes(marker(name))) continue;
			text = `${text.replace(/\n*$/, '\n')}\n${marker(name)}\n\n## ${name}\n\n\`\`\`\`markdown\n${readFileSync(path.join(archiveDir, name), 'utf8').replace(/\n*$/, '')}\n\`\`\`\`\n`;
		}
		if (text !== current) writeFileAtomic(target, text);
		// Only now, with the month file written and holding every section, do the originals go.
		const written = readFileSync(target, 'utf8');
		for (const name of files) {
			if (!written.includes(marker(name))) continue;
			unlinkSync(path.join(archiveDir, name));
			report.folded.push(name);
		}
		report.months.push(month);
	}
	return report;
}
