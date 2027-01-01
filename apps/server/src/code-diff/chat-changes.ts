// What a chat session changed, read again from its raw transcript records. The chat rows drop an Edit's file path and keep at most 1000 rows, so
// the records are the source: an Edit, MultiEdit or Write result carries `toolUseResult.filePath` and a `structuredPatch` (a Write that created
// a file carries its `content` instead). The records are the session's own text and still untrusted: every field is type-checked and bounded.

import path from 'node:path';
import { DEFAULT_DIFF_LIMITS, type DiffFile, type DiffHunk, type DiffLimits } from './unified-diff.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';

const numberOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

function hunksOf(result: Record<string, unknown>, limits: DiffLimits): { hunks: DiffHunk[]; created: boolean } | null {
	const patch = result.structuredPatch;
	const hunks: DiffHunk[] = [];
	if (Array.isArray(patch)) {
		for (const item of patch) {
			const hunk = objectFields(item);
			if (!hunk || !Array.isArray(hunk.lines)) continue;
			const lines = hunk.lines.filter((line): line is string => typeof line === 'string').map((line) => line.slice(0, limits.maxLineLength));
			hunks.push({ oldStart: numberOf(hunk.oldStart), oldLines: numberOf(hunk.oldLines), newStart: numberOf(hunk.newStart), newLines: numberOf(hunk.newLines), lines });
		}
	}
	if (hunks.length) return { hunks, created: false };
	// A Write that made a file has no patch: its whole content is the added lines.
	if (result.type === 'create' && typeof result.content === 'string') {
		const lines = result.content.split('\n');
		if (lines.at(-1) === '') lines.pop();
		const kept = lines.slice(0, limits.maxLines).map((line) => `+${line.slice(0, limits.maxLineLength)}`);
		return { hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: kept }], created: true };
	}
	return null;
}

const failed = (entry: Record<string, unknown>): boolean => {
	const content = objectFields(entry.message)?.content;
	return Array.isArray(content) && content.some((block) => objectFields(block)?.is_error === true);
};

/** A folder a session's files can be in: a project repo (or the home alone for a project with no list). */
export interface ChangeRepo {
	name: string;
	path: string;
}

/** The deepest repo that holds `filePath` (a member can sit inside the home), with the path relative to it; null for a file outside every repo. */
function repoOfFile(filePath: string, repos: readonly ChangeRepo[]): { repo: ChangeRepo; relative: string } | null {
	if (!path.isAbsolute(filePath)) return null;
	let best: { repo: ChangeRepo; relative: string } | null = null;
	for (const repo of repos) {
		const relative = path.relative(repo.path, filePath);
		if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
		if (!best || repo.path.length > best.repo.path.length) best = { repo, relative };
	}
	return best;
}

/** A changed file, with the name of the repo that holds it when the project has several (else absent). */
export type SessionFile = DiffFile & { repo?: string };

/**
 * The files the transcript's successful edits changed, merged per file in the order first touched, and the timestamp of its first record.
 * A file's hunks are those of each edit in turn: their line numbers are the file as it was at that edit.
 * A path inside one of `repos` is shown relative to that repo, and tagged with its name only when there are several (one repo needs no grouping);
 * a file is keyed by its full path, so the same relative path in two repos stays two files.
 */
export function changesFromTranscript(lines: readonly string[], repos: readonly ChangeRepo[], limits: DiffLimits = DEFAULT_DIFF_LIMITS): { files: SessionFile[]; firstAt: string; truncated: boolean } {
	const byPath = new Map<string, SessionFile>();
	let firstAt = '';
	let linesKept = 0;
	let truncated = false;
	for (const line of lines) {
		let entry: Record<string, unknown> | null;
		try {
			entry = objectFields(JSON.parse(line));
		} catch {
			continue;
		}
		if (!entry) continue;
		if (!firstAt && typeof entry.timestamp === 'string' && Number.isFinite(Date.parse(entry.timestamp))) firstAt = entry.timestamp;
		const result = objectFields(entry.toolUseResult);
		if (!result || typeof result.filePath !== 'string' || !result.filePath || failed(entry)) continue;
		const read = hunksOf(result, limits);
		if (!read) continue;
		const home = repoOfFile(result.filePath, repos);
		let file = byPath.get(result.filePath);
		if (!file) {
			if (byPath.size >= limits.maxFiles) {
				truncated = true;
				continue;
			}
			file = { path: home?.relative ?? result.filePath, oldPath: null, status: read.created ? 'added' : 'modified', additions: 0, deletions: 0, binary: false, hunks: [] };
			if (home && repos.length > 1) file.repo = home.repo.name;
			byPath.set(result.filePath, file);
		} else if (read.created) {
			// Written again over a file this session created or changed: the new text replaces what the earlier hunks showed.
			file.hunks = [];
			file.additions = 0;
			file.deletions = 0;
		}
		for (const hunk of read.hunks) {
			if (linesKept + hunk.lines.length > limits.maxLines) {
				truncated = true;
				break;
			}
			linesKept += hunk.lines.length;
			file.hunks.push(hunk);
			for (const text of hunk.lines) {
				if (text.startsWith('+')) file.additions += 1;
				else if (text.startsWith('-')) file.deletions += 1;
			}
		}
	}
	return { files: [...byPath.values()], firstAt, truncated };
}
