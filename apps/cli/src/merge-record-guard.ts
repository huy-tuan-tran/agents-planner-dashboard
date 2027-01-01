// What `pending.ts edit` keeps of a merge record: the "## Beyond the request" section and the "- beyond:" line merge.ts wrote (recordBody), so what
// went beyond the user's request cannot be edited out of a card they have not read yet, or hidden on it. It guards a record whatever the autopilot
// add-on's state. Both parts are compared twice: as written, and as the page shows them (core's Markdown reader, with the math add-on on and off).

import { parseMarkdown } from '@agent-planner/core/domain/markdown.ts';
import type { BlockContent, InlinePart } from '@agent-planner/core/domain/markdown.ts';

const BEYOND_HEADING_RE = /^##\s+beyond the request\s*$/i;
const BEYOND_LINE_RE = /^\s*[-*]\s+beyond\s*:/;

/** Every Beyond section (heading to the next `## `) and every beyond check line under `## Checks`, as written. */
function beyondParts(body: string): { sections: string[]; lines: string[] } {
	const sections: string[][] = [];
	const lines: string[] = [];
	let heading = '';
	for (const row of body.replace(/\r\n/g, '\n').split('\n')) {
		if (/^##\s/.test(row)) {
			heading = row.slice(2).trim().toLowerCase();
			if (BEYOND_HEADING_RE.test(row)) sections.push([row]);
			continue;
		}
		if (BEYOND_HEADING_RE.test(`## ${heading}`)) sections.at(-1)?.push(row);
		if (heading === 'checks' && BEYOND_LINE_RE.test(row)) lines.push(row);
	}
	return { sections: sections.map((section) => section.join('\n').trimEnd()), lines };
}

const plainText = (parts: readonly InlinePart[]): string => parts.map((part) => part.value).join('').trim();

/** What the page draws of both parts: the blocks under each Beyond heading, and the beyond items of the Checks list. */
function shownParts(body: string, mathOn: boolean): { sections: BlockContent[][]; lines: InlinePart[][] } {
	const sections: BlockContent[][] = [];
	const lines: InlinePart[][] = [];
	let heading = '';
	// Read as stored: the store trims a body, which can turn an indented line at its start into a code fence.
	for (const { line: _line, endLine: _endLine, ...block } of parseMarkdown(body.trim(), () => mathOn)) {
		if (block.type === 'heading' && block.level === 2) {
			heading = plainText(block.inline).toLowerCase();
			if (heading === 'beyond the request') sections.push([]);
			continue;
		}
		if (heading === 'beyond the request') sections.at(-1)?.push(block);
		if (heading === 'checks' && block.type === 'list') lines.push(...block.items.filter((item) => /^beyond\s*:/.test(plainText(item))));
	}
	return { sections, lines };
}

/** Both parts as written and as shown, in one string to compare. */
const readParts = (body: string): string => JSON.stringify([beyondParts(body), shownParts(body, true), shownParts(body, false)]);

/** Why this edit of an item's body is refused, with what to restore; null when it is no merge record with a beyond line, or keeps both parts. */
export function mergeRecordEditRefusal(before: string, after: string): string | null {
	const kept = beyondParts(before);
	// A card without the line is no merge record, or one made before merge.ts recorded it.
	if (kept.lines.length === 0) return null;
	if (readParts(after) === readParts(before)) return null;
	const section = kept.sections.length ? `this section:\n\n${kept.sections.join('\n\n')}\n\nand ` : 'no "## Beyond the request" section, and ';
	return `this is a merge record: an edit keeps what the merge did beyond the user's request exactly as merge.ts wrote it, and shown on the card (no comment, code fence or math block around it; a record that already hides one of them cannot be repaired by an edit). Nothing was changed. Put back ${section}this line under ## Checks:\n\n${kept.lines.join('\n')}`;
}
