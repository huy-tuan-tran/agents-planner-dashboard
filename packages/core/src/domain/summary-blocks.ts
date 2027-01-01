// The data blocks of a session summary card (specs/addons/autopilot.md, "The session summary"): a fenced block whose first word is one of FENCES, with one
// record per line and the fields cut by ` | `. The writer (session-summary.ts) builds them here and the page parses and checks them here, so the two cannot
// drift. A card that is not drawn shows the lines as plain text, which read as a small table. Every parser is total: a line that does not fit is dropped,
// every text is cut and stripped of control characters, a link target must be one of summary-links.ts's own, and the page draws the result as text. Pure.

import { internalHref } from './summary-links.ts';

export const FENCES = ['summary-timeline', 'summary-stats', 'summary-progress', 'summary-changes', 'summary-chips'] as const;
export type SummaryFence = (typeof FENCES)[number];

export const isSummaryFence = (lang: string): lang is SummaryFence => (FENCES as readonly string[]).includes(lang.trim().toLowerCase());

export const TIMELINE_KINDS = ['decision', 'choice', 'merge', 'wait'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];
export const CHIP_STATUSES = ['done', 'running', 'pending', 'waiting-user', 'blocked', 'needs-rerun', 'draft', 'other'] as const;
export type ChipStatus = (typeof CHIP_STATUSES)[number];

export const LIMITS = { lines: 300, label: 200, stat: 24, count: 1_000_000 } as const;

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** One line of a block's text: whitespace folded, no control or bidi character, no `|` (it cuts fields), no backtick, at most `max` characters. */
export function fieldText(text: string, max: number = LIMITS.label): string {
	const clean = text.replace(CONTROL, ' ').replace(/\s+/g, ' ').replace(/\|/g, '/').replace(/`/g, "'").trim();
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const rows = (text: string): string[][] =>
	text
		.split('\n')
		.slice(0, LIMITS.lines)
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => line.split(' | ').map((field) => field.trim()));

const count = (field: string | undefined): number | null => (field !== undefined && /^\d{1,7}$/.test(field) ? Number(field) : null);

const block = (fence: SummaryFence, lines: readonly string[]): string[] => (lines.length === 0 ? [] : ['```' + fence, ...lines, '```']);

// --- timeline ---------------------------------------------------------------------

export interface TimelineEvent {
	/** `YYYY-MM-DDTHH:MM` (UTC). */
	at: string;
	kind: TimelineKind;
	label: string;
	/** A summary-links.ts target (`#review/<id>`, `#commit/...`, `#code-...`) or '' for none. */
	href: string;
}

const AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;

/** An ISO time cut to the minute, or '' when it is not a real time. */
export function minuteOf(iso: string): string {
	const match = AT_RE.exec(iso);
	if (!match || !Number.isFinite(Date.parse(`${match[0]}:00Z`))) return '';
	return match[0];
}

export function timelineBlock(events: readonly TimelineEvent[]): string[] {
	const lines = events
		.map((event) => ({ ...event, at: minuteOf(event.at) }))
		.filter((event) => event.at !== '')
		.sort((a, b) => a.at.localeCompare(b.at))
		.slice(-100)
		.map((event) => `${event.at} | ${event.kind} | ${fieldText(event.label) || '-'} | ${internalHref(event.href) ?? '-'}`);
	return block('summary-timeline', lines);
}

/** The events of a timeline block, checked, oldest first (a stable sort: equal times keep their order). */
export function parseTimeline(text: string): TimelineEvent[] {
	const events: TimelineEvent[] = [];
	for (const [at = '', kind = '', label = '', href = ''] of rows(text)) {
		const minute = AT_RE.test(at) && at.length === 16 ? minuteOf(at) : '';
		if (!minute || !(TIMELINE_KINDS as readonly string[]).includes(kind) || !label) continue;
		events.push({ at: minute, kind: kind as TimelineKind, label: fieldText(label), href: href === '-' ? '' : (internalHref(href) ?? '') });
	}
	return events.map((event, index) => ({ event, index })).sort((a, b) => a.event.at.localeCompare(b.event.at) || a.index - b.index).map(({ event }) => event);
}

// --- stat tiles -------------------------------------------------------------------

export interface Stat {
	label: string;
	value: string;
}

export const statsBlock = (stats: readonly Stat[]): string[] => block('summary-stats', stats.slice(0, 8).map((stat) => `${fieldText(stat.label, 40)} | ${fieldText(stat.value, LIMITS.stat)}`));

export function parseStats(text: string): Stat[] {
	return rows(text)
		.flatMap(([label = '', value = '']) => (label && value ? [{ label: fieldText(label, 40), value: fieldText(value, LIMITS.stat) }] : []))
		.slice(0, 8);
}

// --- progress bars ----------------------------------------------------------------

export interface Progress {
	label: string;
	done: number;
	total: number;
}

export const progressBlock = (entries: readonly Progress[]): string[] => block('summary-progress', entries.slice(0, 20).map((entry) => `${fieldText(entry.label, 80)} | ${entry.done} | ${entry.total}`));

export function parseProgress(text: string): Progress[] {
	return rows(text)
		.flatMap(([label = '', done, total]) => {
			const d = count(done);
			const t = count(total);
			return label && d !== null && t !== null && t <= LIMITS.count ? [{ label: fieldText(label, 80), done: Math.min(d, t), total: t }] : [];
		})
		.slice(0, 20);
}

// --- code change bars -------------------------------------------------------------

export interface ChangeBar {
	label: string;
	added: number;
	removed: number;
	/** A summary-links.ts target or ''. */
	href: string;
}

export const changesBlock = (entries: readonly ChangeBar[]): string[] => block('summary-changes', entries.slice(0, 20).map((entry) => `${fieldText(entry.label, 80)} | ${entry.added} | ${entry.removed} | ${internalHref(entry.href) ?? '-'}`));

export function parseChanges(text: string): ChangeBar[] {
	return rows(text)
		.flatMap(([label = '', added, removed, href = '']) => {
			const a = count(added);
			const r = count(removed);
			return label && a !== null && r !== null ? [{ label: fieldText(label, 80), added: a, removed: r, href: href === '-' ? '' : (internalHref(href) ?? '') }] : [];
		})
		.slice(0, 20);
}

// --- status chips -----------------------------------------------------------------

export interface Chip {
	label: string;
	status: ChipStatus;
}

export const chipStatusOf = (status: string): ChipStatus => ((CHIP_STATUSES as readonly string[]).includes(status) ? (status as ChipStatus) : 'other');

export const chipsBlock = (chips: readonly Chip[]): string[] => block('summary-chips', chips.slice(0, 40).map((chip) => `${fieldText(chip.label, 80)} | ${chip.status}`));

export function parseChips(text: string): Chip[] {
	return rows(text)
		.flatMap(([label = '', status = '']) => (label ? [{ label: fieldText(label, 80), status: chipStatusOf(status) }] : []))
		.slice(0, 40);
}
