// The session summary ticket (imp-32): the one `summary` item the session leaves in the user's inbox when autopilot work stops (a plan is done, the
// user asks to pause, the switch is turned off, every task is done). Built as plain Markdown, pure: what git, the board, the peers and the cards say comes in
// through `SessionSummaryInput`, read by integrations/session-summary-write.ts. The layout (sections and their order) is session-summary-template.ts; the links
// the card holds (commits, files, items) are built by summary-links.ts, which is also what the page checks them with.

import { codeAnchor, commitHref, parseInternalHref, reviewHref } from './summary-links.ts';
import { handedLines, safeId } from './autopilot-wait.ts';
import type { HandedEntry } from './autopilot-wait.ts';
import { lessonLines } from './session-lessons.ts';
import type { Incident, KnownImprovement } from './session-lessons.ts';
import { renderTemplate } from './session-summary-template.ts';
import { chipStatusOf, chipsBlock, changesBlock, minuteOf, progressBlock, statsBlock, timelineBlock } from './summary-blocks.ts';
import type { TimelineEvent } from './summary-blocks.ts';

export type SummaryReason = 'done' | 'paused' | 'switch off' | 'all done' | 'status';

export interface SummaryCommit {
	sha: string;
	subject: string;
}

/** One choice autopilot took: the card, the option and why (the card's Recommendation, copied; '' when the card cannot be read). */
export interface SummaryTake {
	item: string;
	kind: string;
	option: string;
	task: string;
	why: string;
	reopened: boolean;
	/** The merge commit of a `merge` take ('' for any other). */
	commit: string;
	/** When autopilot took it (ISO time; '' when not recorded). */
	at: string;
	/** What the card holds, read from it by the writer; every field is absent or '' when the card cannot be read (the card then shows "not recorded"). */
	detail?: TakeDetail;
}

/** What a take's card says: a question's `## Question`; a merge record's title, `## Summary` first line, `## Checks` (stop kinds apart). */
export interface TakeDetail {
	cardTitle: string;
	question: string;
	brought: string;
	checks: readonly { name: string; value: string }[];
	stopKinds: string;
}

/** A question card of the window that autopilot did not take, so it waited for the user: why (only what the card shows, '' when nothing is recorded) and what became of it. */
export interface SummaryWaited {
	item: string;
	task: string;
	title: string;
	/** '' when no reason is on record. */
	reason: string;
	/** How the card was answered, in words ("you picked the recommended option: X", "you answered: ...", "you commented: ...", "withdrawn: ..."); '' while it still waits or when none is on record. */
	answer: string;
	/** True while the card is still in Pending review. */
	open: boolean;
	/** When the card was created (ISO time; '' when not recorded). */
	at: string;
	/** The rule that handed the card to the user, its verdict and the improvement ticket of a harness-fail ('' when not recorded). */
	rule?: string;
	verdict?: string;
	ticket?: string;
}

/** One changed file of a merged task, as `git diff --numstat` counts it. */
export interface FileChange {
	file: string;
	added: number;
	removed: number;
}

/**
 * A merged task's code changes: the files that are not tests with their line counts, how many test files changed (named nowhere), at most one short
 * meaningful excerpt, the commit's subject (what the excerpt is for) and the item whose Changes view holds the full diff ('' when none).
 */
export interface TaskChanges {
	commit: string;
	subject: string;
	files: readonly FileChange[];
	testFiles: number;
	hunk: { file: string; lines: readonly string[] } | null;
	item: string;
}

/** What is on record about what made a task change: the request or decision that started it, and the merge record's summary. Never made up: '' when absent. */
export interface SummaryWhy {
	asked: string;
	/** Where `asked` came from: 'decision' (the decision log) or the id of the ticket or question card; '' when `asked` is. */
	askedFrom: string;
	summary: string;
}

export interface SummaryTask {
	id: string;
	title: string;
	status: string;
	/** The member repo its commits are in ('' for the home repo). */
	repo: string;
	/** The branch or worktree its work lives on ('' when it has none of its own). */
	where: string;
	/** Commits of the task that are in main. */
	merged: readonly SummaryCommit[];
	/** Commits on the task's branch that are not in main; null when git could not say. */
	unmerged: readonly SummaryCommit[] | null;
	/** The exact next step for a task that is not done ('' for a done one). */
	nextStep: string;
	why: SummaryWhy;
	/** The screenshots on the review cards linked to the task, as files of the summary's own attachments folder (the writer copies them there): at most two. */
	proof: readonly { caption: string; file: string }[];
	/** Absent when no commit of the task is in main; null when its diff cannot be read. */
	changes?: TaskChanges | null;
}

export interface SummaryPlan {
	id: string;
	title: string;
	/** The decisions logged on the plan (`plan.ts note decision`). */
	logged: readonly { at: string; text: string }[];
	takes: readonly SummaryTake[];
	tasks: readonly SummaryTask[];
	/** Cards that waited for the user while autopilot was on (absent: none read). */
	waited?: readonly SummaryWaited[];
}

/** A peer or dispatch still running: what it works on and where. */
export interface SummaryRunning {
	plan: string;
	label: string;
	where: string;
	state: string;
	dispatches: number;
}

export interface SummaryWaiting {
	plan: string;
	item: string;
	kind: string;
	title: string;
}

export interface SessionSummaryInput {
	reason: SummaryReason;
	/** The user's words for a pause ('' otherwise). */
	why: string;
	plans: readonly SummaryPlan[];
	running: readonly SummaryRunning[];
	waiting: readonly SummaryWaiting[];
	/** The branch the commits are measured against. */
	base: string;
	/** The first-parent merges into `base` in the window, over the project's repos; null when git cannot say. */
	merges: number | null;
	/** The command that lists a plan's board, for the resume paragraph. */
	boardCommand: string;
	/** What went wrong in the window (bugs and autopilot incidents) and the improvement tickets the project already has: the Lessons learned section. */
	incidents?: readonly Incident[];
	improvements?: readonly KnownImprovement[];
	/** The reasons of a card that took over earlier ones of the same autopilot session, oldest first, ending with `reason`; absent for a card of one reason. */
	reasons?: readonly SummaryReason[];
	/** The window the card covers: from (ISO time, '' for the whole board) to (ISO time, '' leaves it out). */
	from?: string;
	to?: string;
}

const TEXT_MAX = 240;
const DECISION_MAX = 200;
const LIST_MAX = 10;
export const FILES_SHOWN = 3;
export const HUNK_LINES_MAX = 7;
const HUNK_LINE_WIDTH = 140;
const WHY_QUOTE = 200;

const TEST_FILE_RE = /(^|\/)(test|tests|e2e|__tests__)\//;
const TEST_NAME_RE = /\.(test|spec)\.[a-z]+$/;

/** A test: a file under `test/`, `tests/`, `e2e/` or `__tests__/` (at any depth, so `packages/core/test/`), or named `*.test.*` or `*.spec.*`. */
export const isTestFile = (file: string): boolean => TEST_FILE_RE.test(file) || TEST_NAME_RE.test(file);

/** Specs, docs and lockfiles are left out of the excerpts (their line counts still show in the file list); tests are left out of the card altogether. */
export const isKeyCodeFile = (file: string): boolean => !isTestFile(file) && !/(^|\/)specs\//.test(file) && !/\.md$/.test(file) && !/(^|\/)(bun\.lockb?|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock)$/.test(file);

/** The files to look for an excerpt in: the key code files with the most changed lines first, at most four. */
export const hunkFiles = (files: readonly FileChange[]): string[] =>
	files
		.filter((entry) => isKeyCodeFile(entry.file) && entry.added + entry.removed > 0)
		.sort((a, b) => b.added + b.removed - (a.added + a.removed))
		.slice(0, 4)
		.map((entry) => entry.file);

// A changed line that says nothing about behaviour: blank, an import or export-from, a type or interface declaration, a comment, a closing bracket, a bare list member.
const TRIVIAL_LINE_RE = /^\s*($|import\b|export\s+(type|interface)\b|export\s*(\{|\*)|type\s+\w+\s*(<[^>]*>)?\s*=|interface\s+\w+|\/\/|\/\*|\*|#|[)\]}]+[;,]?(\s+from\b.*)?$|[\w$]+,$)/;

/**
 * The most meaningful hunk of one file's diff, as raw diff lines from its `@@` line, or null: a new file has none (its header and imports tell nothing), nor has
 * a file whose hunks only change imports, type declarations, comments or brackets. A hunk counts when two or more of its changed lines are behaviour; the one
 * with the most is chosen.
 */
export function meaningfulHunk(diff: string): string[] | null {
	if (/^(new|deleted) file mode/m.test(diff) || /^--- \/dev\/null/m.test(diff) || /^\+\+\+ \/dev\/null/m.test(diff)) return null;
	const hunks: string[][] = [];
	for (const line of diff.split('\n')) {
		if (line.startsWith('@@')) hunks.push([line]);
		else if (hunks.length && (line.startsWith('+') || line.startsWith('-') || line.startsWith(' '))) hunks[hunks.length - 1]?.push(line);
	}
	const score = (hunk: readonly string[]): number => hunk.filter((line) => (line.startsWith('+') || line.startsWith('-')) && !TRIVIAL_LINE_RE.test(line.slice(1))).length;
	const best = hunks.sort((a, b) => score(b) - score(a))[0];
	return best && score(best) >= 2 ? startAtBehaviour(best) : null;
}

/** The hunk from one context line before its first changed line that is behaviour (leading comment and import lines are dropped), with its `@@` line's numbers moved to match. */
function startAtBehaviour(hunk: readonly string[]): string[] {
	const [header = '', ...body] = hunk;
	const first = body.findIndex((line) => (line.startsWith('+') || line.startsWith('-')) && !TRIVIAL_LINE_RE.test(line.slice(1)));
	const from = Math.max(0, first - 1);
	const kept = body.slice(from);
	const dropped = body.slice(0, from);
	const numbers = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(header);
	if (from === 0 || !numbers) return [header, ...kept];
	const oldStart = Number(numbers[1]) + dropped.filter((line) => !line.startsWith('+')).length;
	const newStart = Number(numbers[2]) + dropped.filter((line) => !line.startsWith('-')).length;
	const oldCount = kept.filter((line) => !line.startsWith('+')).length;
	const newCount = kept.filter((line) => !line.startsWith('-')).length;
	return [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${numbers[3] ?? ''}`, ...kept];
}

/** A hunk as safe diff lines: at most nine lines, each cut and free of control characters; a diff line never starts a code fence. */
export function hunkLines(lines: readonly string[]): string[] {
	const clean = lines.map((line) => line.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, HUNK_LINE_WIDTH));
	return clean.length > HUNK_LINES_MAX ? [...clean.slice(0, HUNK_LINES_MAX - 1), '@@ cut: more lines in the full diff @@'] : clean;
}

/** Text from a session or the user, made safe for one line of Markdown: one line, cut, no character that starts a tag, code, link or emphasis. */
export function safeText(text: string, max: number = TEXT_MAX): string {
	const oneLine = text.replace(/\s+/g, ' ').trim();
	const cut = oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
	return cut.replace(/[\\|<>`[\]!*_]/g, (char) => `\\${char}`);
}

const cell = (text: string, max: number = 100): string => safeText(text, max) || '-';
const more = (shown: number, total: number): string[] => (total > shown ? [`- and ${total - shown} more`] : []);

/** A quote of at most `max` characters, cut at a word and not in the middle of one. */
function briefly(text: string, max: number): string {
	const oneLine = text.replace(/\s+/g, ' ').trim();
	if (oneLine.length <= max) return oneLine;
	const cut = oneLine.slice(0, max - 1);
	const space = cut.lastIndexOf(' ');
	return `${space > max / 2 ? cut.slice(0, space) : cut}…`;
}

/** The first sentence of a text, cut to `max`. */
const firstSentence = (text: string, max: number): string => briefly(text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] ?? '', max);

const hexOf = (sha: string): string => sha.replace(/[^0-9a-f]/g, '');

/** A commit as a link into the git viewer (a sha too short to open is plain code). */
function commitLink(sha: string, repo: string): string {
	const hex = hexOf(sha);
	return hex.length < 7 ? `\`${hex || '?'}\`` : `[\`${hex.slice(0, 8)}\`](${commitHref(hex, repo)})`;
}

/** A card or item as a link to its detail page; an id that is not a valid item id is plain code. */
function itemLink(id: string): string {
	const label = id.replace(/[^A-Za-z0-9._-]/g, '');
	return parseInternalHref(reviewHref(label)) ? `[\`${label}\`](${reviewHref(label)})` : `\`${label || '?'}\``;
}

/** A changed file as a link into the git viewer, on that file in that commit's diff; its label is the path, cut at the front when long. */
function fileLink(file: string, sha: string, repo: string): string {
	const label = file.replace(/[`\u0000-\u001f\u007f]/g, '');
	const shown = label.length > 90 ? `…${label.slice(-89)}` : label;
	const hex = hexOf(sha);
	return hex.length >= 7 && parseInternalHref(commitHref(hex, repo, file)) ? `[\`${shown}\`](${commitHref(hex, repo, file)})` : `\`${shown}\``;
}

export const REASONS_IN_TITLE = 3;

/** The reasons of a card in the order they happened: `paused`, or `paused, then all done`; past three, `..., then …`. */
export function reasonsText(reasons: SummaryReason | readonly SummaryReason[]): string {
	const list = typeof reasons === 'string' ? [reasons] : reasons;
	return `${list.slice(0, REASONS_IN_TITLE).join(', then ')}${list.length > REASONS_IN_TITLE ? ', then …' : ''}`;
}

/** The card's reasons from its title (`Session summary: a, b (paused, then all done)`), in order; a trailing `…` is dropped (those reasons are not named). */
export function reasonsOfTitle(title: string): SummaryReason[] {
	const inside = /\(([^()]+)\)$/.exec(title)?.[1] ?? '';
	return inside.split(', then ').flatMap((part) => (part === 'done' || part === 'paused' || part === 'switch off' || part === 'all done' || part === 'status' ? [part] : []));
}

export const summaryTitle = (plans: readonly string[], reason: SummaryReason | readonly SummaryReason[]): string => `Session summary: ${plans.map((plan) => safeText(plan, 40)).join(', ')} (${reasonsText(reason)})`;

const minutes = (iso: string): string => iso.slice(0, 16).replace('T', ' ');
const plural = (count: number, one: string, many: string = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

function glanceLines(input: SessionSummaryInput): string[] {
	const reasonOf = (reason: SummaryReason, why: string): string => (reason === 'done' ? 'a plan is done' : reason === 'all done' ? 'every task of the project is done' : reason === 'paused' ? `you asked to pause${why ? `: ${safeText(why, 200)}` : ''}` : reason === 'status' ? 'you asked for a status update' : 'you turned the autopilot switch off');
	const many = input.reasons ?? [];
	const reasonText = many.length > 1 ? many.map((reason, at) => reasonOf(reason, at === many.length - 1 ? input.why : '')).join(', then ') : reasonOf(input.reason, input.why);
	const done = input.plans.reduce((sum, plan) => sum + plan.tasks.filter((task) => task.status === 'done').length, 0);
	const decisions = input.plans.reduce((sum, plan) => sum + plan.logged.length, 0);
	const choices = input.plans.reduce((sum, plan) => sum + plan.takes.length, 0);
	const window = `${input.from ? `from ${minutes(input.from)}` : 'the whole board'}${input.to ? ` to ${minutes(input.to)}` : ''}`;
	return [
		`Written because ${reasonText}. Window: ${window}.`,
		'',
		...statsBlock([
			{ label: 'Tasks done', value: String(done) },
			{ label: `Merges into ${cell(input.base, 20)}`, value: input.merges === null ? NOT_RECORDED : String(input.merges) },
			{ label: 'Your decisions', value: String(decisions) },
			{ label: 'Autopilot choices', value: String(choices) },
			{ label: 'Waiting for you', value: String(input.waiting.length) },
		]),
	];
}

const NOT_RECORDED = 'not recorded';
const firstLine = (text: string): string => text.split('\n').map((line) => line.trim()).find(Boolean) ?? '';

/** The checks of a merge record in one cell: names that share a value are grouped (`typecheck, tests, build: pass; eval: not needed`). */
export function checksText(checks: readonly { name: string; value: string }[]): string {
	if (checks.length === 0) return NOT_RECORDED;
	const groups: { value: string; names: string[] }[] = [];
	for (const { name, value } of checks) {
		const group = groups.find((entry) => entry.value === value);
		if (group) group.names.push(name);
		else groups.push({ value, names: [name] });
	}
	return groups.map((group) => `${group.names.join(', ')}: ${group.value}`).join('; ');
}

const STOP_FIRST: Record<string, string> = { security: 'fresh security review first' };

function stopCell(stopKinds: string): string {
	const text = stopKinds.trim();
	if (!text) return NOT_RECORDED;
	if (text.toLowerCase() === 'none') return 'none';
	const notes = text.split(',').map((kind) => kind.trim().toLowerCase()).filter((kind) => STOP_FIRST[kind]).map((kind) => STOP_FIRST[kind]);
	return notes.length ? `${text} (${notes.join('; ')})` : text;
}

/** A merge's checks and stop kinds, only when something is unusual (a check that is not a pass or "not needed", a stop kind other than none); '' otherwise. */
function unusualChecks(take: SummaryTake): string {
	const odd = (take.detail?.checks ?? []).filter((check) => !/^(pass|passed|ok|not needed)$/i.test(check.value.trim()));
	const stop = (take.detail?.stopKinds ?? '').trim();
	const notes = [...(odd.length ? [`checks: ${checksText(odd)}`] : []), ...(stop && stop.toLowerCase() !== 'none' ? [`stop kinds: ${stopCell(stop)}`] : [])];
	return notes.length ? ` (${notes.join('; ')})` : '';
}

const cardHref = (id: string): string => (parseInternalHref(reviewHref(safeId(id))) ? reviewHref(safeId(id)) : '');

/** Everything that happened in the window, as events: your decisions, the choices autopilot took, the merges it kept and the cards that waited for you. */
export function timelineEvents(plans: readonly SummaryPlan[]): TimelineEvent[] {
	const events: TimelineEvent[] = [];
	const push = (at: string, kind: TimelineEvent['kind'], label: string, href: string): void => {
		const minute = minuteOf(at);
		if (minute) events.push({ at: minute, kind, label, href });
	};
	for (const plan of plans) {
		for (const entry of plan.logged) push(entry.at, 'decision', `You decided: ${briefly(entry.text, DECISION_MAX)}`, '');
		for (const take of plan.takes) {
			const reopened = take.reopened ? ' (you reopened it)' : '';
			if (take.kind === 'merge') {
				const task = plan.tasks.find((entry) => entry.id === take.task);
				const brought = take.detail?.brought || take.detail?.cardTitle || task?.title || '';
				push(take.at, 'merge', `Merged ${take.task ? `${take.task}: ` : ''}${briefly(brought || NOT_RECORDED, 110)}${unusualChecks(take)}${reopened}`, cardHref(take.item));
			} else {
				const question = take.detail?.question ? firstLine(take.detail.question) : take.detail?.cardTitle || take.item;
				push(take.at, 'choice', `Autopilot took "${briefly(take.option, 50)}" on: ${briefly(question, 100)}${reopened}`, cardHref(take.item));
			}
		}
		for (const entry of plan.waited ?? []) {
			const answer = entry.open ? 'still waiting for you' : entry.answer || `answered, ${NOT_RECORDED}`;
			push(entry.at, 'wait', `Waited for you: ${briefly(entry.title, 80)} (${entry.reason ? briefly(entry.reason, 60) : NOT_RECORDED}${entry.rule ? `; rule ${entry.rule}, ${entry.verdict || NOT_RECORDED}` : ''}); ${briefly(answer, 100)}`, cardHref(entry.item));
		}
	}
	return events;
}

const timelineLines = (plans: readonly SummaryPlan[]): string[] => timelineBlock(timelineEvents(plans));

/** The cards of every plan that autopilot handed to the user with a recorded rule or verdict: the section's rows and counts. */
export const handedEntries = (plans: readonly SummaryPlan[]): HandedEntry[] => plans.flatMap((plan) => (plan.waited ?? []).filter((entry) => entry.rule || entry.verdict).map((entry) => ({ item: entry.item, title: entry.title, rule: entry.rule ?? '', verdict: entry.verdict ?? '', ticket: entry.ticket ?? '' })));

/** What is done and what is not: a progress bar per plan, the open tasks as status chips (a branch with commits not merged is said), and the screenshots that prove a task. Done tasks are a count only. */
function doneLines(plans: readonly SummaryPlan[], projectId: string): string[] {
	const withTasks = plans.filter((entry) => entry.tasks.length > 0);
	if (withTasks.length === 0) return [];
	const nameOf = (plan: SummaryPlan): string => (plan.id === projectId ? 'Project tasks' : `${plan.id}${plan.title ? `: ${plan.title}` : ''}`);
	const lines = progressBlock(withTasks.map((plan) => ({ label: nameOf(plan), done: plan.tasks.filter((task) => task.status === 'done').length, total: plan.tasks.length })));
	const open = withTasks.flatMap((plan) => plan.tasks.filter((task) => task.status !== 'done').map((task) => ({ plan, task })));
	if (open.length > 0) {
		const chips = open.slice(0, LIST_MAX).map(({ plan, task }) => ({ label: `${withTasks.length > 1 ? `${plan.id} ` : ''}${task.id} ${task.title}${task.unmerged && task.unmerged.length > 0 ? ` (${plural(task.unmerged.length, 'commit')} not merged)` : ''}`, status: chipStatusOf(task.status) }));
		lines.push('', '### Not done', '', ...chipsBlock(chips));
		if (open.length > LIST_MAX) lines.push('', `- and ${open.length - LIST_MAX} more tasks (the board lists them)`);
	}
	const shown = withTasks.flatMap((plan) => plan.tasks.filter((task) => task.proof.length > 0));
	if (shown.length > 0) {
		lines.push('', '### Proof', '');
		for (const task of shown) lines.push(`**${task.id.replace(/[^A-Za-z0-9._:-]/g, '')}** ${cell(task.title, 60)}`, '', ...task.proof.map((shot) => `![${shot.caption.replace(/[\][\\`<>|*_!\s]+/g, ' ').trim().slice(0, 120) || 'screenshot'}](attachments/${shot.file.replace(/[^A-Za-z0-9._-]/g, '')})`), '');
		lines.pop();
	}
	return lines;
}

/** What made a task change, from what is on record: the request or decision, else the task's title; plus the merge record's summary. `(not recorded)` when none exists. */
export function whyLine(task: SummaryTask): string {
	// Quoted text loses its backticks (a code span cut by the quote would show as a stray mark).
	const quote = (text: string): string => safeText(briefly(text.replace(/`/g, "'"), WHY_QUOTE), WHY_QUOTE + 20);
	const asked = task.why.asked ? `${quote(task.why.asked)}${task.why.askedFrom === 'decision' ? ' (decision log)' : task.why.askedFrom ? ` (${itemLink(task.why.askedFrom)})` : ''}` : '';
	const fallback = asked || task.why.summary ? '' : task.title ? `${safeText(task.title, 120)} (the task's title)` : '';
	const result = task.why.summary ? `${asked ? ' ' : ''}Merge record: ${quote(task.why.summary)}` : '';
	const text = `${asked}${fallback}${result}`;
	return `Why: ${text || '(not recorded)'}`;
}

/** The tasks whose excerpt shows: a card shows at most one, the task whose merged change is the largest. */
export const EXCERPTS_PER_CARD = 1;

function changeLines(plans: readonly SummaryPlan[]): string[] {
	const withChanges = plans.flatMap((plan) => plan.tasks.filter((task) => task.changes !== undefined).map((task) => ({ plan: plan.id, task })));
	if (withChanges.length === 0) return [];
	const size = (task: SummaryTask): number => (task.changes?.files ?? []).reduce((sum, entry) => sum + entry.added + entry.removed, 0);
	const excerpted = new Set(withChanges.filter(({ task }) => task.changes?.hunk).sort((a, b) => size(b.task) - size(a.task)).slice(0, EXCERPTS_PER_CARD).map(({ task }) => task));
	const bars = withChanges.flatMap(({ plan, task }) => (task.changes ? [{ label: `${task.id} ${task.title}`, added: task.changes.files.reduce((sum, entry) => sum + entry.added, 0), removed: task.changes.files.reduce((sum, entry) => sum + entry.removed, 0), href: `#${codeAnchor(plan, task.id)}` }] : []));
	const lines: string[] = bars.length > 0 ? [...changesBlock(bars.slice(0, LIST_MAX)), ''] : [];
	for (const { plan, task } of withChanges.slice(0, LIST_MAX)) {
		const changes = task.changes;
		// The heading carries the task, its merge commit, the View diff link and the task's anchor (the bar of the changes block above links down to it).
		const head = `#### ${task.id.replace(/[^A-Za-z0-9._:-]/g, '')} ${cell(task.title, 60)}`;
		const anchor = `{#${codeAnchor(plan, task.id)}}`;
		if (!changes) {
			lines.push(`${head} ${anchor}`, '- diff not available', `- ${whyLine(task)}`);
			continue;
		}
		lines.push(`${head} · ${commitLink(changes.commit, task.repo)} · [View diff](${commitHref(hexOf(changes.commit), task.repo)})${changes.item ? ` · ${itemLink(changes.item)}` : ''} ${anchor}`);
		lines.push(`- ${whyLine(task)}`);
		const added = changes.files.reduce((sum, entry) => sum + entry.added, 0);
		const removed = changes.files.reduce((sum, entry) => sum + entry.removed, 0);
		const shown = changes.files.slice(0, FILES_SHOWN).map((entry) => `${fileLink(entry.file, changes.commit, task.repo)} +${entry.added} -${entry.removed}`);
		if (changes.files.length > FILES_SHOWN) shown.push(`and ${changes.files.length - FILES_SHOWN} more files`);
		const counts = changes.files.length ? `${plural(changes.files.length, 'file')}, +${added} -${removed} (tests excluded): ` : '';
		const tests = changes.testFiles > 0 ? `+ ${plural(changes.testFiles, 'test file')}` : '';
		if (shown.length || tests) lines.push(`- ${counts}${[...shown, ...(tests ? [tests] : [])].join(', ')}`);
		if (changes.hunk && excerpted.has(task)) {
			const purpose = firstSentence(changes.subject || task.why.summary, 100);
			lines.push(`- Excerpt of ${fileLink(changes.hunk.file, changes.commit, task.repo)}${purpose ? `, ${safeText(purpose, 120)}` : ''}:`, '```diff', ...hunkLines(changes.hunk.lines), '```');
		}
	}
	if (withChanges.length > LIST_MAX) lines.push(`- and ${withChanges.length - LIST_MAX} more tasks`);
	return lines;
}

function resumeLines(input: SessionSummaryInput): string[] {
	const open = input.plans.flatMap((plan) => plan.tasks.filter((task) => task.status !== 'done').map((task) => ({ plan: plan.id, task })));
	if (input.running.length === 0 && input.waiting.length === 0 && open.length === 0) return [];
	const lines: string[] = [];
	if (input.running.length > 0) {
		lines.push('### Running now', '');
		for (const entry of input.running.slice(0, LIST_MAX)) lines.push(`- ${safeText(entry.label, 100)} (plan ${safeText(entry.plan, 40)}): ${safeText(entry.state, 30)}, ${safeText(entry.where, 80)}, ${entry.dispatches} dispatch${entry.dispatches === 1 ? '' : 'es'}`);
		lines.push(...more(LIST_MAX, input.running.length), '');
	}
	if (input.waiting.length > 0) {
		lines.push('### Waiting on you', '');
		for (const entry of input.waiting.slice(0, LIST_MAX)) lines.push(`- ${itemLink(entry.item)} (${safeText(entry.kind, 20)}, plan ${safeText(entry.plan, 40)}): ${safeText(entry.title, 120)}`);
		lines.push(...more(LIST_MAX, input.waiting.length), '');
	}
	if (open.length > 0) {
		lines.push('### Next step for each open task', '');
		for (const { plan, task } of open.slice(0, LIST_MAX)) lines.push(`- ${safeText(plan, 40)} \`${task.id}\` (${cell(task.status, 20)}): ${task.nextStep.replace(/\s+/g, ' ')}`);
		lines.push(...more(LIST_MAX, open.length), '');
	}
	lines.push(`To resume, say **resume** in the chat: the main session reads this card and the board (\`${input.boardCommand}\`) and carries on.`);
	return lines;
}

/** The summary: its title ("Session summary: <plans> (<done|paused|switch off|all done>)") and the sections of session-summary-template.ts. `projectId` names the plan entry that holds the project's own tasks. */
export function buildSessionSummary(input: SessionSummaryInput, projectId = ''): { title: string; body: string } {
	const body = renderTemplate({ glance: glanceLines(input), timeline: timelineLines(input.plans), handed: handedLines(handedEntries(input.plans), (text) => cell(text, 80)), done: doneLines(input.plans, projectId), lessons: lessonLines(input.incidents ?? [], input.improvements ?? []), changes: changeLines(input.plans), resume: resumeLines(input) });
	return { title: summaryTitle(input.plans.map((plan) => plan.id), input.reasons ?? input.reason), body };
}
