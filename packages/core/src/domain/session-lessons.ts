// The "Lessons learned" section of a session summary card (specs/addons/autopilot.md, "The session summary"): what went wrong in the window, why, and the fix,
// so a cause behind more than one incident is seen and a cause in the dashboard's own tooling becomes an improvement. Everything comes from records: the plans'
// `lesson` log lines (`plan.ts log lesson "<what went wrong> | <root cause> | <fix> | origin: work|repo-harness|dashboard-harness"`), what `plan.ts rework` reads (tasks
// sent back, failed verify rounds, withdrawn cards, the user's comments), a choice or merge the user reopened, and a merge that was reverted. A cause or an origin is
// never invented: with none on record the line says "root cause: not recorded" and the incident is listed under "Origin not recorded". The section only suggests:
// filing a ticket (`improve.ts propose`) needs the user's approval, so the writer files nothing, and it suggests one only for a dashboard harness issue (the
// dashboard's own tooling), never for a work issue or a repo harness issue. Pure.

import { cliCommand } from './commands.ts';
import { commitHref, parseInternalHref, reviewHref } from './summary-links.ts';

/** `bug`: something in the work went wrong; `autopilot`: autopilot's own choice, merge or wait went wrong (the sub-tag of a dashboard harness issue). */
export type IncidentKind = 'bug' | 'autopilot';

/**
 * Where the cause lies, as the record says (never guessed; '' is "not recorded"):
 * `work`: the task's own code, its brief or the plan; `repo-harness`: the repo's setup and conventions the work runs under (AGENTS.md and guides, specs layout, the
 * decisions log, tests and runner config, build, lint, its own skills, repo-local files such as eval cases kept out of source control); `dashboard-harness`: the
 * agent-planner dashboard itself (its CLIs, hooks, skill, gates, merge.ts, the eval runner, autopilot's taking and gating). In this repo the product is the
 * dashboard: a bug in the code a task writes is work, a fault in the repo's conventions is repo-harness, a fault in the tooling that ran the session is dashboard-harness.
 */
export type Origin = 'work' | 'repo-harness' | 'dashboard-harness' | '';
const ORIGINS: readonly string[] = ['work', 'repo-harness', 'dashboard-harness'];

export interface Incident {
	kind: IncidentKind;
	/** What happened, one line. */
	what: string;
	/** The card or commit it is about: an item id ('' when none) and a full commit sha ('' when none). */
	item: string;
	commit: string;
	/** The root cause as recorded ('' when none is). */
	cause: string;
	/** The fix as recorded ('' when open) and the verified commits it names. */
	fix: string;
	fixCommits: readonly string[];
	origin: Origin;
	/** What to change next, as recorded: the plan's or brief's "next time" for work, where the repo's fix goes for repo harness ('' when not recorded). */
	next: string;
	/** The plan or project the record is in: the `--source` of a suggested ticket. */
	source: string;
}

/** An improvement ticket the project already has: its task, its ticket card, the cause it was filed with and where it stands. */
export interface KnownImprovement {
	task: string;
	ticket: string;
	cause: string;
	state: string;
}

const AUTOPILOT_WORDS_RE = /\bautopilot\b|\bmerge\.ts\b|\bmerge gate\b/i;

/**
 * A `lesson` log line "<what went wrong> | <root cause> | <fix> | origin: work|repo-harness|dashboard-harness [| next: <text>]" as an incident's fields; a missing part is ''.
 * The origin is only what the line says; without `origin:` it is "not recorded".
 */
export function incidentFromLesson(text: string, source: string): Omit<Incident, 'item' | 'commit' | 'fixCommits'> {
	let origin: Origin = '';
	let next = '';
	const plain: string[] = [];
	for (const part of text.split('|').map((entry) => entry.trim())) {
		const tagged = /^(origin|next)\s*:\s*(.*)$/i.exec(part);
		const name = tagged?.[1]?.toLowerCase();
		const value = tagged?.[2]?.trim() ?? '';
		if (name === 'origin' && ORIGINS.includes(value.toLowerCase())) origin = value.toLowerCase() as Origin;
		else if (name === 'next') next = value;
		else plain.push(part);
	}
	const [what = '', cause = '', ...fix] = plain;
	return { kind: origin === 'dashboard-harness' && AUTOPILOT_WORDS_RE.test(text) ? 'autopilot' : 'bug', what, cause, fix: fix.join(' | '), origin, next, source };
}

const oneLine = (text: string, max: number): string => {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

// Markdown text from a record, made safe for one line: no character that starts a tag, code, link or emphasis (the same rule as the rest of the card).
const safe = (text: string, max: number): string => oneLine(text, max).replace(/[\\|<>`[\]!*_]/g, (char) => `\\${char}`);

/** The cause as a key for grouping and matching: lower case words only, of any alphabet. '' (no letter or digit) matches nothing: every caller checks it. */
export const causeKey = (cause: string): string => (cause.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? []).join(' ');

/** The improvement whose cause is this cause (the same words, or one contains the other), or undefined. */
export function improvementFor(cause: string, known: readonly KnownImprovement[]): KnownImprovement | undefined {
	const key = causeKey(cause);
	if (!key) return undefined;
	return known.find((entry) => {
		const other = causeKey(entry.cause);
		return other !== '' && (other === key || other.includes(key) || key.includes(other));
	});
}

/** A value for a double-quoted shell argument in a suggested command: no quote, backtick, dollar sign, backslash or newline. */
const shellSafe = (text: string, max: number): string => oneLine(text, max).replace(/["`$\\]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The command the main session runs to propose the improvement (the user approves its ticket). It names no `--project`: improve.ts resolves the dashboard's own
 * improvements project, the home data folder, whichever repo's project the summary is for.
 */
export const proposeCommand = (cause: string, source: string, title: string): string => `${cliCommand('improve')} propose --ticket-file <md> --cause "${shellSafe(cause, 160)}" --source ${source.replace(/[^A-Za-z0-9._-]/g, '')} --task "${shellSafe(title, 100)}" --trace new`;

function commitLinks(shas: readonly string[]): string {
	return shas
		.slice(0, 3)
		.map((sha) => {
			const hex = sha.replace(/[^0-9a-f]/g, '');
			return hex.length >= 7 && parseInternalHref(commitHref(hex)) ? `[\`${hex.slice(0, 8)}\`](${commitHref(hex)})` : '';
		})
		.filter(Boolean)
		.join(', ');
}

/** A labeled sub-line of an incident (the list the page draws is flat, so it is an indented bullet that starts with its bold label). */
const sub = (label: string, text: string): string => `  - **${label}:** ${text}`;

/** The fix as recorded; once the origin is recorded the origin heading says whether it is a harness issue, so a trailing "harness issue: ..." is dropped. */
const fixOf = (incident: Incident): string => (incident.origin ? incident.fix.replace(/;?\s*harness issue\b.*$/i, '').trim() : incident.fix);

function incidentLines(incident: Incident, repeated: number, suggestion: readonly string[]): string[] {
	const about = [incident.item && parseInternalHref(reviewHref(incident.item)) ? `[\`${incident.item.replace(/[^A-Za-z0-9-]/g, '')}\`](${reviewHref(incident.item)})` : '', incident.commit ? commitLinks([incident.commit]) : ''].filter(Boolean).join(', ');
	const fixLinks = commitLinks(incident.fixCommits);
	const fix = fixOf(incident);
	const lines = [
		`- ${incident.kind === 'autopilot' ? '**autopilot** ' : ''}${safe(incident.what, 160) || 'an incident'}${about ? ` (${about})` : ''}${repeated >= 2 ? ` **repeated** (${repeated} times)` : ''}`,
		sub('Root cause', incident.cause ? safe(incident.cause, 200) : 'not recorded'),
		sub('Fix', fix ? `${safe(fix, 200)}${fixLinks ? ` (${fixLinks})` : ''}` : 'open'),
	];
	if (incident.origin === 'work') lines.push(sub('Next time', incident.next ? safe(incident.next, 160) : 'not recorded'));
	if (incident.origin === 'repo-harness') lines.push(sub('Fix in the repo', incident.next ? safe(incident.next, 160) : 'not recorded'));
	return [...lines, ...suggestion];
}

const LIST_MAX = 12;

const GROUPS: readonly { origin: Origin; heading: string }[] = [
	{ origin: 'work', heading: 'Work issues (repo, plan, task)' },
	{ origin: 'repo-harness', heading: "Repo harness issues (this repo's setup and conventions)" },
	{ origin: 'dashboard-harness', heading: 'Dashboard harness issues (dashboard, autopilot)' },
	{ origin: '', heading: 'Origin not recorded' },
];

/**
 * The section's lines, in lists by origin (work, repo harness, dashboard harness, origin not recorded; an empty list is left out): each incident is a bullet
 * with what happened, then labeled sub-lines: Root cause, Fix, and Next time (work), Fix in the repo (repo harness) or Suggested / Ticket (dashboard harness);
 * repeats flagged. Only a dashboard harness issue with a recorded cause gets `improve.ts propose` (or the link to its ticket), once per cause.
 */
export function lessonLines(allIncidents: readonly Incident[], known: readonly KnownImprovement[]): string[] {
	// An incident logged twice with identical text (same what, cause, fix, origin and next) is one incident: it is listed once and counts once toward "repeated".
	const seen = new Set<string>();
	const incidents = allIncidents.filter((incident) => {
		const key = JSON.stringify([incident.kind, incident.what, incident.cause, incident.fix, incident.origin, incident.next, incident.item, incident.commit]);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	if (incidents.length === 0) return [];
	const counts = new Map<string, number>();
	for (const incident of incidents) {
		const key = causeKey(incident.cause);
		if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const repeatedOf = (incident: Incident): number => counts.get(causeKey(incident.cause)) ?? 0;
	const lines: string[] = [];
	for (const group of GROUPS) {
		const mine = incidents.filter((incident) => incident.origin === group.origin);
		if (mine.length === 0) continue;
		lines.push(`#### ${group.heading}`);
		const suggested = new Set<string>();
		for (const incident of mine.slice(0, LIST_MAX)) {
			const suggestion: string[] = [];
			if (group.origin === 'dashboard-harness' && incident.cause) {
				const key = causeKey(incident.cause);
				const existing = improvementFor(incident.cause, known);
				if (key && suggested.has(key)) suggestion.push(sub('Suggested', 'the same cause as above: one improvement covers both'));
				else if (existing) {
					const name = existing.task.replace(/[^A-Za-z0-9._-]/g, '');
					suggestion.push(sub('Ticket', `${parseInternalHref(reviewHref(existing.ticket)) ? `[\`${name}\`](${reviewHref(existing.ticket)})` : `\`${name}\``}, ${safe(existing.state, 30)} (already filed for this cause)`));
				} else suggestion.push(sub('Suggested', `\`${proposeCommand(incident.cause, incident.source, `Fix: ${incident.cause}`)}\` (the user approves the ticket)`));
				suggested.add(key);
			}
			lines.push(...incidentLines(incident, repeatedOf(incident), suggestion));
		}
		if (mine.length > LIST_MAX) lines.push(`- and ${mine.length - LIST_MAX} more incidents`);
		if (group.origin === '') lines.push(`- Log the origin with \`${cliCommand('plan')} log lesson "<what went wrong> | <root cause> | <fix> | origin: work|repo-harness|dashboard-harness"\`; it is not guessed.`);
	}
	return lines;
}
