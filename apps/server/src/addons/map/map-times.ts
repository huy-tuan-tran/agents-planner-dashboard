// When each task reached its current status, and when a plan started, read from a history.jsonl for the project Map tab's tree timeline.
// The file is read through the capped reader (its newest 2 MB, and its first 64 KB for the start) and parsed line by line, skipping what does
// not parse. The result is cached per file by mtime and size, so a snapshot does not reparse a file that did not change.

import { statSync } from 'node:fs';
import { readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { logFiles } from '@agent-planner/core/storage/log-roll.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';

const TAIL_BYTES = 2 * 1024 * 1024;
const HEAD_BYTES = 64 * 1024;
const CACHE_LIMIT = 200;

export interface HistoryTimes {
	/** The first valid record's time (ISO), or undefined for a missing or empty file. */
	startedAt?: string;
	/** Task id -> status -> the time of the last record that moved the task into that status from another one. */
	moves: Map<string, Map<string, string>>;
}

const cache = new Map<string, { signature: string; times: HistoryTimes }>();

const validTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

/** The lines of a capped read: a read cut from the middle of the file starts with a partial line, which fails to parse and is skipped. */
function recordsOf(text: string): Record<string, unknown>[] {
	return text.split('\n').flatMap((line) => {
		if (!line.trim()) return [];
		try {
			const record = objectFields(JSON.parse(line));
			return record ? [record] : [];
		} catch {
			return [];
		}
	});
}

function parseHistory(file: string): HistoryTimes {
	const moves = new Map<string, Map<string, string>>();
	// Oldest month first, so a later record of a task replaces an earlier one; the start is the first valid record of the oldest file.
	const parts = logFiles(file);
	let startedAt: string | undefined;
	for (const part of parts) {
		const tail = readFileCapped(part, TAIL_BYTES, { part: 'tail' });
		if (tail.status !== 'read') continue;
		for (const record of recordsOf(tail.text)) {
			if (typeof record.id !== 'string' || typeof record.to !== 'string' || !validTime(record.at)) continue;
			// An edit of a task that keeps its status (`task.edit` writes from "done" to "done") is not a move: it must not re-time the task.
			if (record.from === record.to) continue;
			const byStatus = moves.get(record.id) ?? new Map<string, string>();
			byStatus.set(record.to, record.at);
			moves.set(record.id, byStatus);
		}
	}
	for (const part of parts) {
		const head = readFileCapped(part, HEAD_BYTES, { part: 'head' });
		const first = head.status === 'read' ? recordsOf(head.text).find((record) => validTime(record.at)) : undefined;
		if (first && validTime(first.at)) {
			startedAt = first.at;
			break;
		}
	}
	return { ...(startedAt ? { startedAt } : {}), moves };
}

/** The times in one history log (its months and the current file); an empty result for a log that is missing, refused or has no valid line. */
export function readHistoryTimes(file: string): HistoryTimes {
	const parts = logFiles(file);
	if (!parts.length) {
		cache.delete(file);
		return { moves: new Map() };
	}
	// The cache key is every file's size and mtime, so a roll or an append changes it.
	let signature = '';
	let latest = 0;
	for (const part of parts) {
		try {
			const info = statSync(part);
			signature += `${part}:${info.size}:${info.mtimeMs}|`;
			latest = Math.max(latest, info.mtimeMs);
		} catch {
			signature += `${part}:gone|`;
		}
	}
	const hit = cache.get(file);
	if (hit && hit.signature === signature) return hit.times;
	const times = parseHistory(file);
	if (cache.size >= CACHE_LIMIT && !cache.has(file)) cache.clear();
	cache.set(file, { signature, times });
	return times;
}

/** The time a task entered `status`, or undefined when the history has no such record. */
export const timeInStatus = (times: HistoryTimes, taskId: string, status: string): string | undefined => times.moves.get(taskId)?.get(status);
