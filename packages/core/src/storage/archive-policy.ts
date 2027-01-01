// Which items the archive may move (pure: no file, no clock). specs/core/archive.md.
//
// The rule has no count. Everything in the latest active month stays live: that month is the one that ends at the project's LAST activity, from the same
// day one month before it up to it (the user, 2026-12-09: "dont fix by number, should be all in the lastest active month"; "what if 1 month dont do
// anything and the lasted month is archive ?"). A project idle for three months keeps its last month of work live, because the window is cut from its last
// activity and not from today. An item older than the window is archivable when it is finished; each goes to the month of its own last change, so it lives
// in one month only ("task shouldn't belong in 2 archive month, only end month"). Months are UTC.

export type ArchiveKind = 'task' | 'plan' | 'card';

/** What the archive knows about one item. `finished` is true only for a done task, a done plan and an archived or closed card. */
export interface ArchiveSubject {
	kind: ArchiveKind;
	id: string;
	/** ISO time of the item's last change (a task's `updatedAt`, a card's archive time, a plan's newest task change). */
	lastChange: string;
	finished: boolean;
	/** A card's kind: an ask, a summary waiting on the user and the like are never archived by the policy. */
	cardKind?: string;
	/** True while anything waits on the user or a session (an open comment, a pickup, a waiting-user task). */
	waiting?: boolean;
}

export interface ArchiveWindow {
	/** The last activity, in ms. */
	endMs: number;
	/** The same day one month before it, in ms: an item changed at or after this stays live. */
	startMs: number;
}

export interface ArchiveMove {
	kind: ArchiveKind;
	id: string;
	/** The YYYY-MM the item belongs in: the month of its own last change. */
	month: string;
}

/** The same time of day, one month earlier, in UTC; a day the earlier month lacks (Mar 31, Feb 29 in a common year) is the earlier month's last day. */
export function oneMonthBefore(ms: number): number {
	const at = new Date(ms);
	const year = at.getUTCMonth() === 0 ? at.getUTCFullYear() - 1 : at.getUTCFullYear();
	const month = (at.getUTCMonth() + 11) % 12;
	const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
	return Date.UTC(year, month, Math.min(at.getUTCDate(), lastDay), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds(), at.getUTCMilliseconds());
}

/** The latest active month, cut from the last activity. null when there is no activity at all (nothing is archivable then). */
export function latestActiveWindow(lastActivityMs: number | null): ArchiveWindow | null {
	if (lastActivityMs === null || !Number.isFinite(lastActivityMs)) return null;
	return { endMs: lastActivityMs, startMs: oneMonthBefore(lastActivityMs) };
}

/** The newest readable time of a list of ISO times, in ms (null when none reads). */
export function lastActivityOf(times: readonly (string | undefined | null)[]): number | null {
	let latest: number | null = null;
	for (const time of times) {
		const ms = time ? Date.parse(time) : Number.NaN;
		if (Number.isFinite(ms) && (latest === null || ms > latest)) latest = ms;
	}
	return latest;
}

/** The UTC month (YYYY-MM) of an ISO time, or '' when it does not read. */
export function monthOfChange(iso: string): string {
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 7) : '';
}

/** Cards a session or the user still owes an answer: never archived whatever their age. */
const NEVER_ARCHIVED_CARD_KINDS: ReadonlySet<string> = new Set(['ask']);

/** Is this item archivable: finished, nothing waiting on it, and last changed BEFORE the window starts (exactly at its start is still live). */
export function isArchivable(subject: ArchiveSubject, window: ArchiveWindow | null): boolean {
	if (!window || !subject.finished || subject.waiting) return false;
	if (subject.kind === 'card' && subject.cardKind !== undefined && NEVER_ARCHIVED_CARD_KINDS.has(subject.cardKind)) return false;
	const changed = Date.parse(subject.lastChange);
	return Number.isFinite(changed) && changed < window.startMs;
}

/** The moves for a set of items at one last activity, oldest month first. Pure and repeatable: the same items give the same moves. */
export function archiveMoves(subjects: readonly ArchiveSubject[], lastActivityMs: number | null): ArchiveMove[] {
	const window = latestActiveWindow(lastActivityMs);
	return subjects
		.filter((subject) => isArchivable(subject, window))
		.map((subject) => ({ kind: subject.kind, id: subject.id, month: monthOfChange(subject.lastChange) }))
		.filter((move) => move.month !== '')
		.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id < b.id ? -1 : 1));
}
