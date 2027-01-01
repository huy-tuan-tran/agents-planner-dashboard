// The merge's guard against a conflict marker a merge kept by mistake: a line of a file the merge adds that starts with a marker git writes into a
// conflicted file. A stray "||||||| parent of ..." line once turned off every CSS rule after it. Pure over `git diff --cached -U0` text.
// A bare "=======" is not a marker here: markdown underlines and test fixtures hold it, and a real conflict has one of the three others beside it.
// It fails closed on a file name: one it cannot read off the "+++" row is scanned under that row's own text, never skipped.

export type ConflictMarker = { file: string; line: number; text: string };

const MARKER_START = ['<<<<<<< ', '||||||| ', '>>>>>>> '] as const;
/** MARKER_START as git's extended regex, for -G. */
const MARKER_PATTERN = `^(${MARKER_START.map((start) => start.replaceAll('|', '[|]')).join('|')})`;

/**
 * The git arguments whose output findConflictMarkers reads: names unquoted where git can, and the a/ and b/ prefixes whatever the repo's diff config
 * says. --text and --no-textconv: a file marked binary or -diff, or holding a NUL byte, is read as the bytes it holds. -G keeps the output to the
 * files whose changed lines hold a marker start, so a large binary does not fill the output. Run it with LC_ALL=C (CONFLICT_DIFF_ENV).
 */
export const CONFLICT_DIFF_ARGS = ['-c', 'core.quotepath=false', 'diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--text', `-G${MARKER_PATTERN}`, '--src-prefix=a/', '--dst-prefix=b/'] as const;
/** -G matches bytes, so a file that is not valid in the user's locale is still matched. */
export const CONFLICT_DIFF_ENV = { LC_ALL: 'C' } as const;
const MARKDOWN_FILE = /\.(?:md|markdown|mdx)$/i;
const HUNK_HEAD = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

const C_ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/** A name git wrote in C quotes (it holds a quote, backslash, tab or newline), or null when it cannot be read. */
function unquoteName(quoted: string): string | null {
	if (quoted.length < 2 || !quoted.endsWith('"')) return null;
	const bytes: number[] = [];
	for (const [part, octal, escaped] of quoted.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|[^\\]+|\\/g)) {
		if (octal) bytes.push(Number.parseInt(octal, 8));
		else if (escaped !== undefined) {
			const byte = C_ESCAPES[escaped];
			if (byte === undefined) return null;
			bytes.push(byte);
		} else if (part === '\\') return null;
		else bytes.push(...new TextEncoder().encode(part));
	}
	return new TextDecoder().decode(new Uint8Array(bytes));
}

/** The file a "+++ " row adds lines to ('' for a deletion), and whether it is markdown, which only a name read in full can be. */
function addedSide(row: string): { file: string; markdown: boolean } {
	// git ends the row with a tab when the name holds a space; a tab inside a name is always quoted.
	const written = row.slice(4).replace(/\t$/, '');
	if (written === '/dev/null') return { file: '', markdown: false };
	const name = written.startsWith('"') ? unquoteName(written) : written;
	if (!name?.startsWith('b/')) return { file: written, markdown: false };
	return { file: name.slice(2), markdown: MARKDOWN_FILE.test(name) };
}

/** The marker lines among the lines the diff adds, markdown files left out. `diff` is the output of git with CONFLICT_DIFF_ARGS. */
export function findConflictMarkers(diff: string): ConflictMarker[] {
	const found: ConflictMarker[] = [];
	let side = { file: '', markdown: false };
	let line = 0;
	// Only the rows between "diff --git" and the first hunk are headers: an added line that starts "++ " reads "+++ " inside a hunk.
	let inHeader = false;
	for (const row of diff.split('\n')) {
		if (row.startsWith('diff --git ')) {
			side = { file: '', markdown: false };
			inHeader = true;
		} else if (inHeader && row.startsWith('+++ ')) {
			side = addedSide(row);
		} else if (row.startsWith('@@')) {
			inHeader = false;
			line = Number(HUNK_HEAD.exec(row)?.[1] ?? 0);
		} else if (!inHeader && row.startsWith('+') && side.file && line > 0) {
			const text = row.slice(1);
			if (!side.markdown && MARKER_START.some((start) => text.startsWith(start))) found.push({ file: side.file, line, text: text.slice(0, 120) });
			line += 1;
		}
	}
	return found;
}

/** The refusal text for the first marker: the file and line, and how to fix it on the branch. */
export function conflictMarkerMessage(markers: readonly ConflictMarker[], branch: string): string {
	// A name with a newline or other control character is shown escaped, so the refusal stays readable.
	const shown = (file: string): string => (/[\x00-\x1f]/.test(file) ? JSON.stringify(file) : file);
	const [first] = markers;
	if (!first) return '';
	const more = markers.length > 1 ? ` (${markers.length} marker lines in all; the others: ${markers.slice(1, 4).map((marker) => `${shown(marker.file)}:${marker.line}`).join(', ')}${markers.length > 4 ? ', ...' : ''})` : '';
	return `conflict marker line in the merge: ${shown(first.file)}:${first.line} reads "${first.text}"${more}. A conflict was kept with its markers in the file. On ${branch}, open ${shown(first.file)}, resolve that conflict by hand (delete the marker lines and keep the code that belongs), commit, then run merge.ts again.`;
}
