// The one Markdown reader of the page (ui/lib/markdown.ts) and of the merge-record guard of `pending.ts edit` (apps/cli/src/merge-record-guard.ts),
// so what the guard accepts is what the page shows. Pure markdown-subset parser (headings, tables, bullet lists, quotes,
// paragraphs, HTML comments (skipped: they are markers such as <!-- plan:phase:Phase 5 -->, not text), fenced code blocks (``` or ~~~), inline code/bold, and an image on a line of its own: `![alt](assets/<file>.png)` in a report or doc, `![alt](attachments/<file>.png)` in a review
// item: only a bare file name under that folder, never a URL or another path), and TeX math: `$...$`, `$$...$$`, `\(...\)` inline and a
// ```math fence or a `$$` / `\[` block. Returns plain data; the components show it as text ({...} interpolation) only, so no markup from a
// doc is ever interpreted. A math part keeps its TeX source: the math add-on turns it into a checked tree (ui/addons/math/), never a string.
// With `mathOn` false (the math add-on off), every formula stays text as written, exactly as one past the per-document budget does.

import { internalHref, isCodeAnchor } from './summary-links.ts';

/** Whether the math add-on is on for the reader of the text: asked each time a formula is found. */
export type MathSwitch = () => boolean;

export interface InlinePart {
	type: 'text' | 'code' | 'strong' | 'math';
	/** The TeX source of a `math` part. */
	value: string;
	/** Only a `math` part: written as `$$...$$`, so drawn on a line of its own. */
	display?: boolean;
	/** A hash link to a page of this dashboard: set by the chat's link step (chat-links.ts) or by a `[label](#review/<id>)` / `[label](#commit/<sha>/<path>)` link that summary-links.ts accepted (rebuilt from its parts, never the target as written). */
	href?: string;
}

/** A block without where it sits in the source. */
export type BlockContent =
	| { type: 'code'; lang: string; text: string; inline: InlinePart[] }
	| { type: 'image'; source: string; alt: string; file: string; inline: InlinePart[] }
	| { type: 'math'; source: string; inline: InlinePart[] }
	| { type: 'heading'; level: number; inline: InlinePart[]; /** `{#code-<plan>-<task>}` at the end of the heading: the id an in-card link scrolls to (never text, never a route). */ anchor?: string }
	| { type: 'table'; head: InlinePart[][]; rows: InlinePart[][][] }
	| { type: 'list'; ordered: boolean; items: InlinePart[][] }
	| { type: 'quote'; inline: InlinePart[] }
	| { type: 'paragraph'; inline: InlinePart[] };

/** A block and its source lines: `line` the first (1-based), `endLine` the last. */
export type MarkdownBlock = BlockContent & { line: number; endLine: number };

/** What one parseMarkdown call spends on math: past it, math stays text, so a reply of hundreds of formulas cannot freeze the page in KaTeX. */
export const MATH_MAX_SPANS_PER_DOCUMENT = 100;
export const MATH_MAX_CHARACTERS_PER_DOCUMENT = 20000;
interface MathBudget {
	on: MathSwitch;
	spans: number;
	characters: number;
}
const freshBudget = (on: MathSwitch): MathBudget => ({ on, spans: 0, characters: 0 });
function spendMath(budget: MathBudget, source: string): boolean {
	if (!budget.on()) return false;
	if (budget.spans + 1 > MATH_MAX_SPANS_PER_DOCUMENT || budget.characters + source.length > MATH_MAX_CHARACTERS_PER_DOCUMENT) return false;
	budget.spans += 1;
	budget.characters += source.length;
	return true;
}

// Code spans come first so a `$` inside one is code, and a math body never holds a backtick for the same reason. The `$...$` rule is
// pandoc's, tightened for shell text: the opening `$` is not followed by a space, the closing one is not after a space and not before a word
// character, so "$5 and $10", "$5-$10", "$5/$10", "PATH=$HOME/bin:$PATH" and "$A:$B" stay text while "$x$." and "$a$, $b$" are math.
// A body may hold an escaped character (`\$`) but no bare `$`, and is at most 1000 characters. A `\(` body cannot hold another `\(` or `\)`,
// so a line of unclosed `\(` is scanned once, not once per opener.
const BODY = /(?:\\[^\n]|[^$\\`]){1,1000}?/.source;
const PAREN_BODY = /(?:\\(?![()])[^\n]|[^$\\`]){1,1000}?/.source;
const DISPLAY_MATH = String.raw`\$\$(?!\$)(${BODY})\$\$`;
const DOLLAR_MATH = String.raw`\$(?![\s$])(${BODY})(?<![\s\\])\$(?!\w)`;
const PAREN_MATH = String.raw`\\\((${PAREN_BODY})\\\)`;
// A link is `[label](#target)` with a plain or `code` label and a target of hash-safe characters only; whether the target is one of the dashboard's own
// (checked by summary-links.ts) is decided where it is matched, and a target that is not leaves the whole token as text. A `[` after a backslash starts no link (the summary writer escapes the text of titles and decisions that way).
const LINK = /(?<!\\)\[(`[^`\n]{1,200}`|[^[\]`\n]{1,200})\]\((#[A-Za-z0-9%._@/-]{1,900})\)/.source;
// A backslash before one of the characters the summary writer escapes (and a backslash) is that character as text: the text of a title or a note arrives escaped so it cannot start markup.
const ESCAPE = /\\([\\|<>`[\]!*_])/.source;
const INLINE_RE = new RegExp([/(``+)(?!`)(.+?)(?<!`)\1(?!`)/.source, /(`[^`]+`|\*\*[^*]+\*\*)/.source, String.raw`\\\$`, DISPLAY_MATH, DOLLAR_MATH, PAREN_MATH, LINK, ESCAPE].join('|'), 'g');
// The same spans, matched at one position, so a table row can keep a `|` that sits inside one.
const MATH_SPAN_RE = new RegExp([DISPLAY_MATH, DOLLAR_MATH, PAREN_MATH].join('|'), 'y');

export function parseInline(text: string, mathOn: MathSwitch): InlinePart[] {
	return inlineParts(text, freshBudget(mathOn));
}

function inlineParts(text: string, budget: MathBudget): InlinePart[] {
	const parts: InlinePart[] = [];
	// An escaped `$` joins the text around it, so a part boundary never shows where the backslash was.
	const pushText = (value: string) => {
		const previous = parts.at(-1);
		if (previous?.type === 'text' && previous.href === undefined) previous.value += value;
		else parts.push({ type: 'text', value });
	};
	let last = 0;
	for (const match of text.matchAll(INLINE_RE)) {
		if (match.index > last) pushText(text.slice(last, match.index));
		const [token, ticks, ticked = '', codeOrStrong, displayBody, inlineBody, parenBody, linkLabel, linkTarget, escaped] = match;
		if (ticks) parts.push({ type: 'code', value: ticked.trim() });
		else if (codeOrStrong?.startsWith('`')) parts.push({ type: 'code', value: codeOrStrong.slice(1, -1) });
		else if (codeOrStrong) parts.push({ type: 'strong', value: codeOrStrong.slice(2, -2) });
		else if (token === '\\$') pushText('$');
		else if (escaped !== undefined) pushText(escaped);
		else if (linkLabel !== undefined && linkTarget !== undefined) {
			// Only the dashboard's own hash routes are links; anything else (and any other shape of link) stays the text it was written as.
			const href = internalHref(linkTarget);
			if (!href) pushText(token);
			else if (linkLabel.startsWith('`')) parts.push({ type: 'code', value: linkLabel.slice(1, -1), href });
			else parts.push({ type: 'text', value: linkLabel, href });
		}
		else {
			const source = (displayBody ?? inlineBody ?? parenBody ?? '').trim();
			if (!spendMath(budget, source)) pushText(token);
			else parts.push(displayBody !== undefined ? { type: 'math', value: source, display: true } : { type: 'math', value: source });
		}
		last = match.index + token.length;
	}
	if (last < text.length) pushText(text.slice(last));
	return parts;
}

export function splitTableRow(line: string): string[] {
	// A "|" inside a backtick span or a math span belongs to it, not to the table; a GFM `\|` is a "|" in the cell.
	const cells: string[] = [];
	let cell = '';
	let inCode = false;
	const body = line.replace(/^\s*\|/, '').replace(/\|\s*$/, '');
	let at = 0;
	while (at < body.length) {
		const char = body.charAt(at);
		if (char === '`') inCode = !inCode;
		if (!inCode && (char === '$' || char === '\\')) {
			MATH_SPAN_RE.lastIndex = at;
			const span = MATH_SPAN_RE.exec(body);
			if (span) {
				cell += span[0].replaceAll('\\|', '|');
				at += span[0].length;
				continue;
			}
			if (char === '\\' && body.charAt(at + 1) === '|') {
				cell += '|';
				at += 2;
				continue;
			}
		}
		if (char === '|' && !inCode) {
			cells.push(cell.trim());
			cell = '';
		} else cell += char;
		at += 1;
	}
	cells.push(cell.trim());
	return cells;
}

const IMAGE_RE = /^\s*!\[([^\]]{0,200})\]\((assets|attachments)\/([A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:png|jpe?g|webp))\)\s*$/i;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)\s*$/;
const COMMENT_START_RE = /^\s*<!--/;
const BULLET_RE = /^\s*[-*]\s+/;
const NUMBERED_RE = /^\s*\d+[.)]\s+/;
const MATH_BLOCK_MAX_LINES = 50;
const MATH_BLOCK_OPENERS = [
	{ open: '$$', close: '$$' },
	{ open: '\\[', close: '\\]' },
] as const;

/** A math block starting at `start`: its TeX source and the index after its last line, or null when it never closes (then it stays text). */
function readMathBlock(lines: readonly string[], start: number): { source: string; next: number } | null {
	const first = (lines[start] ?? '').trim();
	const pair = MATH_BLOCK_OPENERS.find((candidate) => first.startsWith(candidate.open));
	if (!pair) return null;
	const afterOpen = first.slice(pair.open.length);
	const sameLine = afterOpen.indexOf(pair.close);
	// "$$x$$ and more" is a paragraph with inline math, not a block.
	if (sameLine !== -1) return afterOpen.slice(sameLine + pair.close.length).trim() === '' ? { source: afterOpen.slice(0, sameLine).trim(), next: start + 1 } : null;
	const body = [afterOpen];
	for (let at = start + 1; at < lines.length && at < start + MATH_BLOCK_MAX_LINES; at += 1) {
		const line = (lines[at] ?? '').trim();
		if (line.endsWith(pair.close)) {
			body.push(line.slice(0, line.length - pair.close.length));
			return { source: body.join('\n').trim(), next: at + 1 };
		}
		body.push(line);
	}
	return null;
}

export function parseMarkdown(source: string, mathOn: MathSwitch): MarkdownBlock[] {
	// CRLF too: a `\r` left at the end of a line would stop a heading from matching, and the block would be dropped.
	const lines = source.split(/\r?\n/);
	// Every read is inside the loop bounds; past the end reads as an empty line.
	const lineAt = (index: number) => lines[index] ?? '';
	const blocks: MarkdownBlock[] = [];
	const budget = freshBudget(mathOn);
	const inline = (text: string) => inlineParts(text, budget);
	let i = 0;
	while (i < lines.length) {
		const line = lineAt(i);
		const start = i;
		let block: BlockContent | null = null;
		const heading = /^(#{1,4})\s+(.*)$/.exec(line);
		const image = IMAGE_RE.exec(line);
		const fence = FENCE_RE.exec(line);
		const mathBlock = fence ? null : readMathBlock(lines, i);
		if (COMMENT_START_RE.test(line) && !fence) {
			// An HTML comment (one line or several) is a marker for tools, not content: no block, no comment target.
			while (i < lines.length && !lineAt(i).includes('-->')) i += 1;
			i += 1;
			continue;
		} else if (fence) {
			// Verbatim until a closing fence of the same character at least as long (or the end of the text).
			const [, fenceMarks = '', lang = ''] = fence;
			const code = [];
			i += 1;
			while (i < lines.length && !(lineAt(i).trim().startsWith(fenceMarks.charAt(0).repeat(fenceMarks.length)) && /^\s*([`~])\1*\s*$/.test(lineAt(i)))) {
				code.push(lineAt(i));
				i += 1;
			}
			if (i < lines.length) i += 1;
			// A ```math fence is a formula (`inline` keeps the source, as an image block keeps its alt text).
			block = lang.toLowerCase() === 'math' && spendMath(budget, code.join('\n').trim()) ? { type: 'math', source: code.join('\n').trim(), inline: [{ type: 'text', value: code.join('\n').trim() }] } : { type: 'code', lang, text: code.join('\n'), inline: [{ type: 'text', value: code.join('\n') }] };
		} else if (mathBlock && spendMath(budget, mathBlock.source)) {
			block = { type: 'math', source: mathBlock.source, inline: [{ type: 'text', value: mathBlock.source }] };
			i = mathBlock.next;
		} else if (image) {
			// `inline` keeps readers that only know text blocks (the review lists) showing the alt text.
			const [, alt = '', folder = '', file = ''] = image;
			block = { type: 'image', source: folder.toLowerCase(), alt: alt.trim(), file, inline: [{ type: 'text', value: alt.trim() || file }] };
			i += 1;
		} else if (heading) {
			const [, hashes = '', rawTitle = ''] = heading;
			const marked = /^(.*?)\s+\{#([a-z0-9-]{1,100})\}$/.exec(rawTitle);
			const anchor = marked?.[2] !== undefined && isCodeAnchor(marked[2]) ? marked[2] : undefined;
			const title = anchor === undefined ? rawTitle : (marked?.[1] ?? rawTitle);
			block = { type: 'heading', level: hashes.length, inline: inline(title), ...(anchor === undefined ? {} : { anchor }) };
			i += 1;
		} else if (line.trim().startsWith('|') && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
			const head = splitTableRow(line).map(inline);
			i += 2;
			const rows = [];
			while (i < lines.length && lineAt(i).trim().startsWith('|')) {
				rows.push(splitTableRow(lineAt(i)).map(inline));
				i += 1;
			}
			block = { type: 'table', head, rows };
		} else if (BULLET_RE.test(line) || NUMBERED_RE.test(line)) {
			const ordered = NUMBERED_RE.test(line);
			const marker = ordered ? NUMBERED_RE : BULLET_RE;
			const items = [];
			while (i < lines.length && marker.test(lineAt(i))) {
				items.push(inline(lineAt(i).replace(marker, '')));
				i += 1;
			}
			block = { type: 'list', ordered, items };
		} else if (line.startsWith('>')) {
			const quoted = [];
			while (i < lines.length && lineAt(i).startsWith('>')) {
				quoted.push(lineAt(i).replace(/^>\s?/, ''));
				i += 1;
			}
			block = { type: 'quote', inline: inline(quoted.join(' ')) };
		} else if (line.trim() === '') {
			i += 1;
		} else {
			const paragraph = [];
			// A math block past the budget is text: its first line starts the paragraph (the loop below stops at any block that closes).
			if (mathBlock) {
				paragraph.push(line);
				i += 1;
			}
			while (i < lines.length && lineAt(i).trim() !== '' && !/^(#{1,4}\s|\s*[-*]\s|\s*\d+[.)]\s|>|\s*\|)/.test(lineAt(i)) && !IMAGE_RE.test(lineAt(i)) && !FENCE_RE.test(lineAt(i)) && !COMMENT_START_RE.test(lineAt(i)) && !readMathBlock(lines, i)) {
				paragraph.push(lineAt(i));
				i += 1;
			}
			if (paragraph.length === 0) i += 1;
			else block = { type: 'paragraph', inline: inline(paragraph.join(' ')) };
		}
		if (block) blocks.push({ ...block, line: start + 1, endLine: i });
	}
	return blocks;
}
