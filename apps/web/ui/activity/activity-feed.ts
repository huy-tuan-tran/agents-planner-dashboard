// What Live activity shows, decided without the DOM: the rows of the feed, the "active, last change ..." line, the desktop alerts
// button and the wording of the alerts and the tab title.

import type { ActivityEntry, FileActivityEntry } from '../lib/types.ts';
import { groupActivity } from './activity-group.ts';
import type { ActivityGroup } from './activity-group.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';
import { relativeTime } from '../lib/format.ts';

/** A change this recent keeps the feed "active" (green dot). */
export const ACTIVE_WINDOW_MS = 30000;
/** The feed shows this many groups, newest first. */
export const SHOWN_GROUPS = 40;
/** A burst alert waits this long for more changes, and at least BURST_COOLDOWN_MS passes between two of them. */
export const BURST_DELAY_MS = 5000;
export const BURST_COOLDOWN_MS = 45000;

interface RowBase {
	/** Names the row while its group grows (the group's oldest event id). */
	key: number;
	/** The newest event in the row: a new one makes the row flash. */
	lastId: number;
	lastAt: string;
	/** The row's `data-kind`: `files` for file changes, else the event's kind. */
	dataKind: string;
	/** A file row's repo, shown as its tag when the projects list repos. */
	repo?: string;
}

/** A semantic event: a new item to review, a coordinator reply, the main session's status... */
export interface NoteRow extends RowBase {
	shape: 'note';
	kind: string;
	text: string;
}

/** One file changed or removed. */
export interface FileRow extends RowBase {
	shape: 'file';
	kind: FileActivityEntry['kind'];
	path: string;
}

/** A burst in one folder: one line that opens the list of its files. */
export interface FilesRow extends RowBase {
	shape: 'files';
	label: string;
	lines: string[];
}

export type ActivityRow = NoteRow | FileRow | FilesRow;

function toRow(group: ActivityGroup): ActivityRow {
	const base = { key: group.firstId, lastId: group.lastId, lastAt: group.lastAt };
	if (!group.fileGroup) return { ...base, shape: 'note', dataKind: group.kind, kind: group.kind, text: group.text };
	const fileBase = group.repo ? { ...base, repo: group.repo } : base;
	const [only] = group.items;
	if (only && group.items.length === 1) return { ...fileBase, shape: 'file', dataKind: 'files', kind: only.kind, path: only.path };
	const removed = group.items.filter((item) => item.kind === 'removed').length;
	return {
		...fileBase,
		shape: 'files',
		dataKind: 'files',
		label: `${group.items.length} files in ${group.dir}${removed ? ` (${removed} removed)` : ''}`,
		lines: group.items.map((item) => `${item.kind === 'removed' ? '- ' : ''}${item.path}`),
	};
}

/** entries: oldest -> newest (by id). Returns the rows newest first. */
export function activityRows(entries: readonly ActivityEntry[]): ActivityRow[] {
	return groupActivity(entries).slice(0, SHOWN_GROUPS).map(toRow);
}

export const clockTime = (iso: string): string => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The feed counts seconds from the second one on. */
export const ago = (ms: number): string => relativeTime(ms, 2);

export interface FeedStatus {
	active: boolean;
	label: string;
}

/** The header line beside the dot, from the newest entry's time (none: nothing seen yet). */
export function feedStatus(lastAt: string | undefined, now: number): FeedStatus {
	if (lastAt === undefined) return { active: false, label: 'quiet' };
	const age = now - Date.parse(lastAt);
	const active = age < ACTIVE_WINDOW_MS;
	return { active, label: active ? `active, last change ${ago(age)}` : `quiet for ${ago(age).replace(' ago', '')}` };
}

export type AlertPermission = NotificationPermission | 'unsupported';

export interface AlertButtonView {
	label: string;
	pressed: boolean;
	disabled: boolean;
}

export function alertButtonView(permission: AlertPermission, alertsOn: boolean): AlertButtonView {
	if (permission === 'unsupported') return { label: 'Alerts unsupported', pressed: false, disabled: true };
	const on = alertsOn && permission === 'granted';
	return { label: on ? 'Desktop alerts: on' : permission === 'denied' ? 'Alerts blocked by browser' : 'Enable desktop alerts', pressed: on, disabled: false };
}

export function noteAlertTitle(kind: string): string {
	if (kind === 'pending') return 'New item to review';
	if (kind === 'reply') return 'Coordinator replied';
	if (kind === 'main') return 'Main session status';
	if (kind === 'discard') return 'Item discarded';
	return 'Worker update';
}

/** "3 files in src/ui, docs": the distinct files of a burst and up to three of their top two-level folders. */
export function burstAlertBody(paths: readonly string[]): string {
	const files = [...new Set(paths)];
	const dirs = [...new Set(files.map((path) => path.split('/').slice(0, 2).join('/')))].slice(0, 3);
	return `${plural(files.length, 'file')} in ${dirs.join(', ')}`;
}

/** How long a burst alert waits from now, so two alerts are at least BURST_COOLDOWN_MS apart. */
export const burstDelay = (now: number, lastBurstAt: number): number => Math.max(BURST_DELAY_MS, BURST_COOLDOWN_MS - (now - lastBurstAt));

/**
 * The tab title: one "(N)" in front, counting the chat's prompt cards that wait on you and the activity seen while the tab was hidden, so the
 * two never stack as "(1) (1) Title".
 */
export function tabTitle(planTitle: string, { waiting, unseen }: { waiting: number; unseen: number }): string {
	const count = waiting + unseen;
	return count > 0 ? `(${count}) ${planTitle}` : planTitle;
}
