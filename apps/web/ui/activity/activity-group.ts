// Collapses a burst of file events in one folder into a single row so a build
// or a big edit pass reads as "12 files in src/ui" instead of a wall of lines.

import type { ActivityEntry, FileActivityEntry } from '../lib/types.ts';

export interface FileGroupItem {
	path: string;
	kind: FileActivityEntry['kind'];
	at: string;
}

interface GroupBase {
	/** The id of the group's oldest event: unique across groups and kept while the group grows, so it names the row. */
	firstId: number;
	/** Date.parse of the newest event in the group. */
	latest: number;
	lastAt: string;
	lastId: number;
	items: FileGroupItem[];
}

export interface FileActivityGroup extends GroupBase {
	fileGroup: true;
	/** The repo of every file in the group (a burst never mixes repos), or undefined when the projects list none. */
	repo: string | undefined;
	dir: string;
	startAt: string;
}

export interface NoteActivityGroup extends GroupBase {
	fileGroup: false;
	kind: string;
	text: string;
}

export type ActivityGroup = FileActivityGroup | NoteActivityGroup;

export function dirKey(path: string): string {
	const parts = path.split('/');
	parts.pop();
	return parts.slice(0, 3).join('/') || '.';
}

export const isFileEvent = (entry: ActivityEntry): entry is FileActivityEntry => entry.kind === 'changed' || entry.kind === 'removed';

/** entries: oldest -> newest. Returns groups newest-first. */
export function groupActivity(entries: readonly ActivityEntry[], { gapMs = 3000 } = {}): ActivityGroup[] {
	const groups: ActivityGroup[] = [];
	for (const entry of entries) {
		const last = groups.at(-1);
		const time = Date.parse(entry.at);
		if (last && isFileEvent(entry) && last.fileGroup && last.repo === entry.repo && last.dir === dirKey(entry.path) && time - last.latest <= gapMs) {
			const existing = last.items.find((item) => item.path === entry.path);
			if (existing) {
				existing.kind = entry.kind;
				existing.at = entry.at;
			} else {
				last.items.push({ path: entry.path, kind: entry.kind, at: entry.at });
			}
			last.latest = time;
			last.lastAt = entry.at;
			last.lastId = entry.id;
		} else if (isFileEvent(entry)) {
			groups.push({ fileGroup: true, repo: entry.repo, dir: dirKey(entry.path), startAt: entry.at, firstId: entry.id, latest: time, lastAt: entry.at, lastId: entry.id, items: [{ path: entry.path, kind: entry.kind, at: entry.at }] });
		} else {
			groups.push({ fileGroup: false, kind: entry.kind, text: entry.text ?? '', firstId: entry.id, latest: time, lastAt: entry.at, lastId: entry.id, items: [] });
		}
	}
	return groups.reverse();
}
