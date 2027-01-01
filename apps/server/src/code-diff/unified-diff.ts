// A reader for the text `git diff` and `git show` print, and for `git diff -z --numstat`. The text is untrusted (a commit can hold any bytes, a
// saved worktree.diff is a file on disk), so nothing here trusts a count or a header: a hunk ends by its own line prefixes as well as by its
// header's counts, a line that looks like `diff --git` inside a hunk is a changed line, and the output is bounded by `limits`.

/** One hunk; `lines` start with '+', '-' or ' ' (the shape of a chat Edit's `structuredPatch` hunk, so one DiffView draws both). */
export interface DiffHunk {
	oldStart: number;
	oldLines: number;
	newStart: number;
	newLines: number;
	lines: string[];
}

export type DiffFileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied';

export interface DiffFile {
	path: string;
	/** The path before a rename or copy, else null. */
	oldPath: string | null;
	status: DiffFileStatus;
	/** Counted from the lines read, not from the hunk headers. */
	additions: number;
	deletions: number;
	binary: boolean;
	hunks: DiffHunk[];
}

export interface DiffLimits {
	maxFiles: number;
	/** Hunk lines over every file; past it the rest is dropped and `truncated` is true. */
	maxLines: number;
	/** One line is cut at this many characters. */
	maxLineLength: number;
}

export const DEFAULT_DIFF_LIMITS: DiffLimits = { maxFiles: 300, maxLines: 20000, maxLineLength: 2000 };

const HUNK_HEADER_RE = /^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@/;
const HEADER_PATH_MAX = 1024;

/** Decodes a git C-style quoted path (`"a\tb\303\251"`), or returns the text as it is when it is not quoted. */
export function unquoteGitPath(text: string): string {
	if (!(text.length >= 2 && text.startsWith('"') && text.endsWith('"'))) return text;
	const bytes: number[] = [];
	const inner = text.slice(1, -1);
	const simple: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 };
	for (let i = 0; i < inner.length; i += 1) {
		const char = inner.charAt(i);
		if (char !== '\\') {
			bytes.push(...Buffer.from(char, 'utf8'));
			continue;
		}
		const next = inner.charAt(i + 1);
		const octal = /^[0-3][0-7]{2}/.exec(inner.slice(i + 1, i + 4));
		if (octal) {
			bytes.push(Number.parseInt(octal[0], 8));
			i += 3;
		} else if (next in simple) {
			bytes.push(simple[next] ?? 0);
			i += 1;
		} else {
			bytes.push(92);
		}
	}
	return Buffer.from(bytes).toString('utf8');
}

/** Cuts a `"..."` token off the front of `text` (a quote inside is escaped), -> [token, rest] or null. */
function quotedToken(text: string): [string, string] | null {
	if (!text.startsWith('"')) return null;
	for (let i = 1; i < text.length; i += 1) {
		if (text.charAt(i) === '\\') i += 1;
		else if (text.charAt(i) === '"') return [text.slice(0, i + 1), text.slice(i + 1)];
	}
	return null;
}

const stripSide = (value: string, side: 'a/' | 'b/'): string => (value.startsWith(side) ? value.slice(2) : value);

/**
 * The two paths of a `diff --git a/<old> b/<new>` line. A path with spaces is ambiguous there, so the equal-halves case is split in the middle
 * and anything else is left to the `---`/`+++` and `rename` lines (the caller overrides these when it sees them).
 */
function pathsOfDiffHeader(rest: string): { oldPath: string; newPath: string } | null {
	const first = quotedToken(rest);
	if (first) {
		const second = quotedToken(rest.slice(first[0].length).trimStart());
		if (second) return { oldPath: stripSide(unquoteGitPath(first[0]), 'a/'), newPath: stripSide(unquoteGitPath(second[0]), 'b/') };
	}
	const half = (rest.length - 5) / 2;
	if (Number.isInteger(half) && half > 0 && rest.startsWith('a/') && rest.slice(2 + half, 5 + half) === ' b/' && rest.slice(2, 2 + half) === rest.slice(5 + half)) {
		const same = rest.slice(2, 2 + half);
		return { oldPath: same, newPath: same };
	}
	const split = /^a\/(\S+) b\/(\S+)$/.exec(rest);
	return split ? { oldPath: split[1] ?? '', newPath: split[2] ?? '' } : null;
}

const cutPath = (value: string): string => (value.length > HEADER_PATH_MAX ? value.slice(0, HEADER_PATH_MAX) : value);

interface Building {
	file: DiffFile;
	hunk: DiffHunk | null;
	oldLeft: number;
	newLeft: number;
}

/** Reads a unified diff. Anything it does not understand is skipped, never thrown on. */
export function parseUnifiedDiff(text: string, limits: DiffLimits = DEFAULT_DIFF_LIMITS): { files: DiffFile[]; truncated: boolean } {
	const files: DiffFile[] = [];
	let truncated = false;
	let linesKept = 0;
	let current: Building | null = null;

	const finishFile = (): void => {
		if (!current) return;
		if (!current.file.path) current.file.path = current.file.oldPath ?? '';
		if (current.file.path) files.push(current.file);
		current = null;
	};

	const rawLines = text.split('\n');
	for (const [index, rawLine] of rawLines.entries()) {
		const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
		const building: Building | null = current;

		// Inside a hunk: its lines are content, whatever they say; it ends when its counts are used up or a line cannot be content.
		if (building?.hunk && (building.oldLeft > 0 || building.newLeft > 0 || line.startsWith('\\'))) {
			const kind = line.charAt(0);
			const isContent = kind === '+' || kind === '-' || kind === ' ' || (line === '' && index < rawLines.length - 1);
			if (line.startsWith('\\')) {
				// `\ No newline at end of file` marks the line before it: kept as a line of its own so the view can show it.
				building.hunk.lines.push(line.slice(0, limits.maxLineLength));
				continue;
			}
			if (isContent) {
				if (linesKept >= limits.maxLines) {
					truncated = true;
					building.oldLeft = 0;
					building.newLeft = 0;
					continue;
				}
				const marker = kind === '+' || kind === '-' ? kind : ' ';
				if (marker === '+') {
					building.file.additions += 1;
					building.newLeft -= 1;
				} else if (marker === '-') {
					building.file.deletions += 1;
					building.oldLeft -= 1;
				} else {
					building.oldLeft -= 1;
					building.newLeft -= 1;
				}
				building.hunk.lines.push(marker + line.slice(1, limits.maxLineLength));
				linesKept += 1;
				continue;
			}
			// A line that cannot be content: the header counted more lines than there are. The hunk ends and the line is read as a header.
			building.oldLeft = 0;
			building.newLeft = 0;
		}

		if (line.startsWith('diff --git ')) {
			finishFile();
			if (files.length >= limits.maxFiles) {
				truncated = true;
				continue;
			}
			const paths = pathsOfDiffHeader(line.slice('diff --git '.length));
			current = { file: { path: cutPath(paths?.newPath ?? ''), oldPath: null, status: 'modified', additions: 0, deletions: 0, binary: false, hunks: [] }, hunk: null, oldLeft: 0, newLeft: 0 };
			if (paths && paths.oldPath !== paths.newPath) current.file.oldPath = cutPath(paths.oldPath);
			continue;
		}
		if (!current) continue;
		const file: DiffFile = current.file;

		// Extended headers only count before the first hunk; after it a stray `+++` line is not a header.
		if (file.hunks.length === 0) {
			if (line.startsWith('new file mode')) file.status = 'added';
			else if (line.startsWith('deleted file mode')) file.status = 'deleted';
			else if (line.startsWith('rename from ')) {
				file.status = 'renamed';
				file.oldPath = cutPath(unquoteGitPath(line.slice('rename from '.length)));
			} else if (line.startsWith('rename to ')) {
				file.status = 'renamed';
				file.path = cutPath(unquoteGitPath(line.slice('rename to '.length)));
			} else if (line.startsWith('copy from ')) {
				file.status = 'copied';
				file.oldPath = cutPath(unquoteGitPath(line.slice('copy from '.length)));
			} else if (line.startsWith('copy to ')) {
				file.status = 'copied';
				file.path = cutPath(unquoteGitPath(line.slice('copy to '.length)));
			} else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) file.binary = true;
			else if (line.startsWith('--- ')) {
				const old = unquoteGitPath(line.slice(4).replace(/\t.*$/, ''));
				if (old !== '/dev/null' && !file.path) file.path = cutPath(stripSide(old, 'a/'));
			} else if (line.startsWith('+++ ')) {
				const next = unquoteGitPath(line.slice(4).replace(/\t.*$/, ''));
				if (next !== '/dev/null' && !file.path) file.path = cutPath(stripSide(next, 'b/'));
			}
		}

		const header = HUNK_HEADER_RE.exec(line);
		if (header) {
			const [, oldStart, oldLines, newStart, newLines] = header;
			const hunk: DiffHunk = { oldStart: Number(oldStart), oldLines: oldLines === undefined ? 1 : Number(oldLines), newStart: Number(newStart), newLines: newLines === undefined ? 1 : Number(newLines), lines: [] };
			file.hunks.push(hunk);
			current.hunk = hunk;
			current.oldLeft = hunk.oldLines;
			current.newLeft = hunk.newLines;
		}
	}
	finishFile();
	return { files, truncated };
}

/** `git diff -z --numstat --no-renames` output (`<added>\t<deleted>\t<path>\0` each): the file list of a diff too big to show. */
export function parseNumstat(text: string, limits: DiffLimits = DEFAULT_DIFF_LIMITS): { files: DiffFile[]; truncated: boolean } {
	const files: DiffFile[] = [];
	let truncated = false;
	for (const entry of text.split('\0')) {
		const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(entry.replace(/^\n+/, ''));
		if (!match) continue;
		if (files.length >= limits.maxFiles) {
			truncated = true;
			break;
		}
		const [, added, deleted, filePath] = match;
		const binary = added === '-';
		files.push({ path: cutPath(filePath ?? ''), oldPath: null, status: 'modified', additions: binary ? 0 : Number(added), deletions: binary ? 0 : Number(deleted), binary, hunks: [] });
	}
	return { files, truncated };
}
