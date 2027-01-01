// The rules of `improve.ts propose`, pure: what a ticket file must hold, which cause counts as the same, how many a repo may leave waiting and
// which task ids a proposal takes. The command (apps/cli/improve.ts) reads the files and holds the lock; every decision is made here.
// The ticket file and every flag come from a session in any repo, so each input is checked here and none is trusted.

import type { ManifestTask } from '../types/plans.ts';
import type { LocatedItem } from '../types/review-items.ts';
import { improvementState, isImprovementTask } from './improvement-state.ts';
import type { ImprovementState } from './improvement-state.ts';

export const MAX_PROPOSED_TASKS = 5;
/** Tickets from one repo that may wait on the user at once; a sixth is refused until one is decided. */
export const MAX_WAITING_PER_REPO = 5;
export const IMPROVEMENT_PHASE = 'Improvements';
const MAX_CAUSE = 200;
const MAX_TASK_TITLE = 160;
const MAX_NEW_EVIDENCE = 1000;
const MAX_TITLE_CAUSE = 80;

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };
const refuse = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

// Control characters other than tab and line breaks, and the bidi overrides and isolates that can make a line read differently from how it is
// stored: none belongs in text the user reads to decide.
const FORBIDDEN_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/u;

/** One line of at most `max` characters: whitespace collapsed, refused when empty, too long or holding a forbidden character. */
export function oneLineFlag(value: string, label: string, max: number): Checked<string> {
	if (FORBIDDEN_TEXT.test(value)) return refuse(`${label} holds a control or direction-override character`);
	const line = value.replace(/\s+/gu, ' ').trim();
	if (!line) return refuse(`${label} is empty`);
	if (line.length > max) return refuse(`${label} is ${line.length} characters; keep it to ${max}`);
	return { ok: true, value: line };
}

export const checkCause = (value: string): Checked<string> => oneLineFlag(value, '--cause', MAX_CAUSE);
export const checkTaskTitle = (value: string): Checked<string> => oneLineFlag(value, '--task', MAX_TASK_TITLE);
export const checkNewEvidence = (value: string): Checked<string> => oneLineFlag(value, '--new-evidence', MAX_NEW_EVIDENCE);

const SOURCE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const RULE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
export const checkSource = (value: string): Checked<string> => (SOURCE_RE.test(value) ? { ok: true, value } : refuse('--source is a plan id, an eval run id or <plan>:<card> (letters, digits and . _ : -, at most 80 characters)'));
export const checkRule = (value: string): Checked<string> => (RULE_RE.test(value) ? { ok: true, value } : refuse('--rule is a rule tag (letters, digits and . _ : -, at most 64 characters)'));

/** 1 to MAX_PROPOSED_TASKS titles, each a clean line. */
export function checkTaskTitles(values: readonly string[]): Checked<string[]> {
	if (values.length < 1 || values.length > MAX_PROPOSED_TASKS) return refuse(`give 1 to ${MAX_PROPOSED_TASKS} --task titles (got ${values.length})`);
	const titles: string[] = [];
	for (const value of values) {
		const checked = checkTaskTitle(value);
		if (!checked.ok) return checked;
		titles.push(checked.value);
	}
	return { ok: true, value: titles };
}

/** The cause as compared: case-folded, whitespace collapsed. */
export const normalizeCause = (cause: string): string => cause.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

// --- the ticket file -----------------------------------------------------------------------------------------------------

export const TICKET_HEADINGS = ['What', 'Why', 'How'] as const;

const FENCE = /^ {0,3}(```+|~~~+)/;
const TOP_HEADING = /^ {0,3}#{1,2}(?:[ \t]|$)/;
const WANTED_HEADING = /^ {0,3}##[ \t]+(what|why|how)[ \t]*#*[ \t]*$/i;

/**
 * The ticket text, checked: no forbidden characters, no larger than `maxBytes`, and one `## What`, `## Why` and `## How` heading each (a line
 * inside a code fence is not a heading) with text under it. Returns the text with line endings normalized, or the reason in a line the proposer
 * can act on (the first missing heading is named).
 */
export function checkTicketText(raw: string, maxBytes: number): Checked<string> {
	if (Buffer.byteLength(raw) > maxBytes) return refuse(`the ticket file is larger than ${Math.floor(maxBytes / 1024)} KB`);
	if (FORBIDDEN_TEXT.test(raw)) return refuse('the ticket file holds a control or direction-override character');
	const text = raw.replace(/\r\n?/gu, '\n').trim();
	const found = new Map<string, string[]>();
	let fence = '';
	let current: string[] | null = null;
	for (const line of text.split('\n')) {
		const fenceMark = FENCE.exec(line)?.[1];
		if (fenceMark) {
			if (!fence) fence = fenceMark[0] ?? '';
			else if (fenceMark[0] === fence) fence = '';
			current?.push(line);
			continue;
		}
		if (!fence && TOP_HEADING.test(line)) {
			const name = WANTED_HEADING.exec(line)?.[1]?.toLowerCase();
			if (name) {
				if (found.has(name)) return refuse(`the ticket file has the heading "## ${name[0]?.toUpperCase()}${name.slice(1)}" twice`);
				current = [];
				found.set(name, current);
			} else current = null;
			continue;
		}
		current?.push(line);
	}
	for (const heading of TICKET_HEADINGS) {
		const body = found.get(heading.toLowerCase());
		if (body === undefined) return refuse(`the ticket file has no "## ${heading}" heading: it needs ## What, ## Why and ## How, each with text`);
		if (body.join('\n').trim() === '') return refuse(`"## ${heading}" in the ticket file has no text under it`);
	}
	return { ok: true, value: text };
}

// --- what the project already holds --------------------------------------------------------------------------------------

/** An improvement task of a project as the propose rules see it. */
export interface ImprovementRow {
	task: string;
	status: ManifestTask['status'];
	ticket: string;
	cause: string;
	source: string;
	repo: string;
	state: ImprovementState;
}

type TicketLookup = (id: string) => Pick<LocatedItem, 'kind' | 'status' | 'outcome'> | null;

export function improvementRows(tasks: readonly ManifestTask[], ticketOf: TicketLookup): ImprovementRow[] {
	return tasks.flatMap((task) => {
		if (!isImprovementTask(task) || !task.improvement) return [];
		const { ticket, cause, source, proposedBy } = task.improvement;
		return [{ task: task.id, status: task.status, ticket, cause, source, repo: proposedBy.repo, state: improvementState(ticketOf(ticket)) }];
	});
}

/** Waiting or approved and not done: still to be decided or carried out. A task whose ticket is missing counts as open until someone deals with it. */
export const isOpen = (row: ImprovementRow): boolean => row.status !== 'done' && (row.state === 'waiting' || row.state === 'approved' || row.state === 'missing');

/** The listing `propose` prints first: every open and every rejected improvement, so a proposer sees what is there before it adds one. */
export function holdingLines(rows: readonly ImprovementRow[]): string[] {
	const open = rows.filter(isOpen);
	const rejected = rows.filter((row) => row.state === 'rejected');
	const line = (row: ImprovementRow) => `  ${row.task}  ${row.state === 'missing' ? 'no ticket' : row.state}, ${row.status}  ticket ${row.ticket}: ${row.cause}`;
	return [`Open improvements (${open.length}):`, ...open.map(line), `Rejected improvements (${rejected.length}):`, ...rejected.map(line)];
}

/** The open or rejected improvement that already names this cause, or null. */
export function sameCause(cause: string, rows: readonly ImprovementRow[]): ImprovementRow | null {
	const wanted = normalizeCause(cause);
	return rows.find((row) => (isOpen(row) || row.state === 'rejected') && normalizeCause(row.cause) === wanted) ?? null;
}

/** The tickets from `repo` still waiting on the user (one per ticket, whatever the number of its tasks). */
export const waitingTicketsOfRepo = (repo: string, rows: readonly ImprovementRow[]): string[] => [...new Set(rows.filter((row) => row.repo === repo && row.state === 'waiting' && row.status !== 'done').map((row) => row.ticket))];

/** The next `count` task ids `imp-<n>`, above every number already used (a removed task's number is not reused while a later one stands). */
export function nextTaskIds(existing: readonly string[], count: number): string[] {
	const used = existing.flatMap((id) => {
		const match = /^imp-(\d+)$/.exec(id);
		return match ? [Number(match[1])] : [];
	});
	const first = (used.length ? Math.max(...used) : 0) + 1;
	return Array.from({ length: count }, (_, index) => `imp-${first + index}`);
}

// --- the ticket item -----------------------------------------------------------------------------------------------------

/** `Improvement: <cause>`, the cause cut at a word to keep the title short. */
export function ticketTitle(cause: string): string {
	if (cause.length <= MAX_TITLE_CAUSE) return `Improvement: ${cause}`;
	const cut = cause.slice(0, MAX_TITLE_CAUSE - 1);
	const space = cut.lastIndexOf(' ');
	return `Improvement: ${(space > MAX_TITLE_CAUSE / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export interface TicketBodyInput {
	text: string;
	taskIds: readonly string[];
	newEvidence?: string | undefined;
	session: string;
	repo: string;
	source: string;
}

/** The ticket file, a "What is new" section when the proposal repeats a cause with new evidence, and a footer that says how the user decides. */
export function ticketBody({ text, taskIds, newEvidence, session, repo, source }: TicketBodyInput): string {
	const first = taskIds[0] ?? 'imp-1';
	const names = taskIds.join(', ');
	const footer = [
		'---',
		'',
		`Tasks this ticket asks about: ${names}. Nothing starts until you decide.`,
		`Approve or Reject on this ticket decides all of them, or tell the project's main session in chat: "approve ${first}" or "reject ${first}".`,
		`Proposed by session ${session} in ${repo}, from ${source}.`,
	];
	return [text, ...(newEvidence ? ['', '## What is new', '', newEvidence] : []), '', ...footer].join('\n');
}
