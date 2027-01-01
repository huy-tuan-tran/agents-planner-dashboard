// The lessons of a session's window, for the Complete session wrap-up (skills/complete-session/SKILL.md, the lessons step): the `lesson` log lines
// logged after the window's start, duplicates grouped, and the ones a merge of the same window already fixed marked "fixed in <commit>". A lesson is marked
// only through a recorded link to the task that fixed it (`LessonLinks`) and that task's merge record; with no link the commit is not known and stays ''.
// Words that merely appear in a lesson and a merge subject are never a link. Pure: the callers read the logs, cards and git (`windowLessons` in
// integrations/session-summary-write.ts, `remind.ts --lessons`).

import { causeKey, incidentFromLesson } from './session-lessons.ts';
import type { Origin } from './session-lessons.ts';

/** One `lesson` log line of a plan or project, with where it was logged. */
export interface LessonEntry {
	source: string;
	at: string;
	text: string;
}

/** A merge commit of the window: its full sha and commit time. */
export interface WindowMerge {
	sha: string;
	at: string;
}

/** A task id and the plan or project that named it: two plans may each have a task of that id. */
export interface TaskRef {
	scope: string;
	task: string;
}

export const taskKey = (scope: string, task: string): string => `${scope}/${task}`;

/** What is recorded about which task fixes what, and where each task merged. */
export interface LessonLinks {
	/** Every task there is, as `taskKey`. */
	tasks: ReadonlySet<string>;
	/** The merge commit of each task's merge record, by `taskKey`. */
	merged: ReadonlyMap<string, string>;
	/** The improvement tasks with the cause their ticket was proposed for. */
	causes: readonly (TaskRef & { cause: string })[];
	/** The `lesson fix: <task> | <what went wrong>` log lines, each with where it was logged. */
	fixes: readonly (TaskRef & { what: string })[];
}

const LESSON_FIX_RE = /^lesson fix\s*:\s*([a-z0-9][a-z0-9-]*)\s*\|\s*(.+)$/is;

/** A `lesson fix: <task id> | <the lesson's what>` log line, or null. */
export function lessonFixOf(text: string): { task: string; what: string } | null {
	const found = LESSON_FIX_RE.exec(text.trim());
	return found?.[1] && found[2] ? { task: found[1], what: found[2].trim() } : null;
}

export interface WindowLesson {
	/** The plan or project that logged it (the first when a duplicate was grouped). */
	source: string;
	what: string;
	cause: string;
	fix: string;
	origin: Origin;
	/** How many log lines say it: 2 or more is a duplicate that was grouped. */
	count: number;
	/** The short sha of the window's merge that fixed it, else '': not known, which is not the same as not fixed. */
	fixedIn: string;
}

/** A part of a lesson line that says it outright, and nothing else: "fixed by abcdef1", "fixed in task apd-x". "reported fixed in ..." and "partly fixed" are not it. */
const STATED_RE = /^fixed (?:in|by) (?:(?:task|commit) )?([a-z0-9]+(?:-[a-z0-9]+)*)\.?$/i;
const statedFix = (text: string): string => text.split('|').map((part) => STATED_RE.exec(part.trim())?.[1] ?? '').find(Boolean) ?? '';

/** The task a ref names: the one of its own scope, else the only one of that id anywhere; '' for none or for several. */
function keyOf({ scope, task }: TaskRef, links: LessonLinks): string {
	const own = taskKey(scope, task);
	if (links.tasks.has(own)) return own;
	const all = [...links.tasks].filter((key) => key.slice(key.indexOf('/') + 1) === task);
	return all.length === 1 ? (all[0] ?? '') : '';
}

/** The merge a sha or a task id names, in the window. */
function mergeOf(ref: TaskRef, links: LessonLinks, merges: readonly WindowMerge[]): WindowMerge | undefined {
	const key = keyOf(ref, links);
	const sha = key ? (links.merged.get(key) ?? '') : /^[0-9a-f]{7,40}$/.test(ref.task) ? ref.task : '';
	return sha ? merges.find((merge) => merge.sha.startsWith(sha) || sha.startsWith(merge.sha)) : undefined;
}

interface Line {
	scope: string;
	at: string;
	what: string;
	cause: string;
	stated: string;
}

/**
 * The short sha of the merge that fixed a group of lines, else ''. Its linked tasks (a `lesson fix` line, or an improvement proposed for this very cause) must all
 * have merged, after the last time the lesson was logged: a lesson logged again after a merge was not fixed by it. With no linked task, a line's own
 * "fixed by <sha or task>" counts, unless the lesson was logged again, without saying so, after that merge. "Again" is any line of the window with the same
 * "what went wrong", also one grouped apart under another cause: the problem came back.
 */
function fixedIn(lines: readonly Line[], all: readonly Line[], links: LessonLinks, merges: readonly WindowMerge[]): string {
	const whats = new Set(lines.map((line) => causeKey(line.what)).filter(Boolean));
	const causes = new Set(lines.map((line) => causeKey(line.cause)).filter(Boolean));
	const tasks: TaskRef[] = [...links.fixes.filter((fix) => whats.has(causeKey(fix.what))), ...links.causes.filter((entry) => causes.has(causeKey(entry.cause)))];
	const stated = lines.filter((line) => line.stated).at(-1);
	const refs = tasks.length ? tasks : stated ? [{ scope: stated.scope, task: stated.stated }] : [];
	const found = refs.map((ref) => mergeOf(ref, links, merges));
	const known = found.filter((merge) => merge !== undefined).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	const last = known.at(-1);
	if (!last || known.length !== refs.length) return '';
	const after = (line: Line): boolean => Date.parse(line.at) > Date.parse(last.at);
	// A line of this group that states a fix may be logged after it; one grouped apart may only when it names this very merge.
	const recurred =
		lines.some((line) => (tasks.length > 0 || !line.stated) && after(line)) ||
		all.some((line) => !lines.includes(line) && whats.has(causeKey(line.what)) && after(line) && !(line.stated && mergeOf({ scope: line.scope, task: line.stated }, links, merges) === last));
	return recurred ? '' : last.sha.slice(0, 8);
}

/** The key that makes two lessons one: the same root cause, else the same "what went wrong" (lower case words only), else, with no word at all, the same text. */
const groupKey = (lesson: { what: string; cause: string }): string => causeKey(lesson.cause) || (causeKey(lesson.what) ? `what:${causeKey(lesson.what)}` : `text:${lesson.what}|${lesson.cause}`);

/**
 * The window's lessons: only lines logged after `since` ('' : all), a line that repeats a cause (or, with no cause, its "what") counted once with `count`, in the
 * order first logged. `fixedIn` is set as above (`fixedIn`).
 */
export function lessonsForWindow(entries: readonly LessonEntry[], since: string, merges: readonly WindowMerge[], links: LessonLinks): WindowLesson[] {
	const groups = new Map<string, { lesson: WindowLesson; lines: Line[] }>();
	const ordered = entries.filter((entry) => !since || entry.at > since).sort((a, b) => a.at.localeCompare(b.at));
	for (const entry of ordered) {
		const parsed = incidentFromLesson(entry.text, entry.source);
		if (!parsed.what && !parsed.cause) continue;
		const key = groupKey(parsed);
		const line: Line = { scope: entry.source, at: entry.at, what: parsed.what, cause: parsed.cause, stated: statedFix(entry.text) };
		const known = groups.get(key);
		if (known) {
			known.lines.push(line);
			known.lesson.count += 1;
			if (!known.lesson.fix && parsed.fix) known.lesson.fix = parsed.fix;
			continue;
		}
		groups.set(key, { lesson: { source: entry.source, what: parsed.what, cause: parsed.cause, fix: parsed.fix, origin: parsed.origin, count: 1, fixedIn: '' }, lines: [line] });
	}
	const all = [...groups.values()].flatMap((group) => group.lines);
	return [...groups.values()].map(({ lesson, lines }) => ({ ...lesson, fixedIn: fixedIn(lines, all, links, merges) }));
}

const flat = (text: string, max: number): string => {
	const line = text.replace(/\s+/g, ' ').trim();
	return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/**
 * The line of the Results file for one lesson (the Results section of the summary card, step 6 of the wrap-up): what went wrong and its fix, "fixed in
 * <commit>" for one a merge of the window fixed, else the proposed or approved fix the session decided (`decision`, '' while none is: "fix not decided").
 */
export function lessonResultLine(lesson: WindowLesson, decision = ''): string {
	const fix = lesson.fixedIn ? `fixed in ${lesson.fixedIn}` : decision ? flat(decision, 160) : 'fix not decided';
	return `- ${flat(lesson.what || lesson.cause, 120)}${lesson.count >= 2 ? ` (${lesson.count} times)` : ''}: ${fix}`;
}
