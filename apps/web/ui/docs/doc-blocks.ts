// What a rendered markdown doc decides, with no DOM: the text a block shows (the quote a comment keeps), which comments sit on which block
// or table row, which `##` sections fold, what the contents list holds and which images a body may show. Pure, so it is unit tested;
// the components (DocBody, MarkdownBlock) only draw what it returns.

import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { ChatPatchHunk } from '../lib/types.ts';
import type { InlinePart, MarkdownBlock } from '../lib/markdown.ts';
import { url } from '../lib/base.ts';

/** Which images a body may show: a doc's assets/ (`plan` is the plan whose folder stores it) or a review item's attachments/. */
export interface AssetSource {
	kind: 'doc' | 'global' | 'attachment';
	stem: string;
	plan?: string;
}

/**
 * `readOnly`: an archived item, which takes no comments (its existing ones are shown without buttons).
 * `commentInBar`: the whole-item Comment button is drawn by the caller (the detail page's action bar); the composer and the thread stay here.
 */
export interface DocRenderOptions {
	readOnly?: boolean;
	commentInBar?: boolean;
	/** A handoff card: the blocks the dashboard added are drawn apart from the session's own text. */
	marksAdded?: boolean;
}

/** What DocBody and HtmlDoc show: the comment target and the body. */
export interface RenderableDoc {
	name: string;
	content: string;
}

export type ImageBlock = Extract<MarkdownBlock, { type: 'image' }>;

/** The URL of one image of a doc, global doc or review item; `currentPlan` is the plan the page shows. */
export function assetUrl(assets: AssetSource, file: string, currentPlan: string): string {
	if (assets.kind === 'attachment') return url(`/api/attachments/${encodeURIComponent(currentPlan)}/${encodeURIComponent(assets.stem)}/${encodeURIComponent(file)}`);
	return url(`/api/assets/${encodeURIComponent(assets.plan || currentPlan)}/${assets.kind}/${encodeURIComponent(assets.stem)}/${encodeURIComponent(file)}`);
}

/** A doc shows `assets/` images, a review item `attachments/` ones; anything else stays text. */
export const showsImage = (block: ImageBlock, assets: AssetSource | null): assets is AssetSource => assets !== null && block.source === (assets.kind === 'attachment' ? 'attachments' : 'assets');

// --- the text of a block ------------------------------------------------------------

export const inlineText = (parts: readonly InlinePart[]): string => parts.map((part) => part.value).join('');

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The text a block shows, as the browser would read it back (cells and items run together): what a comment's quote is cut from. */
export function blockText(block: MarkdownBlock, assets: AssetSource | null = null): string {
	switch (block.type) {
		case 'image':
			return showsImage(block, assets) ? block.alt : inlineText(block.inline);
		case 'table':
			return [...block.head, ...block.rows.flat()].map(inlineText).join('');
		case 'list':
			return block.items.map(inlineText).join('');
		case 'code':
			return block.text;
		case 'math':
			// The TeX source: a formula's drawn text is its MathML, which no comment's quote could be cut from.
			return block.source;
		default:
			return inlineText(block.inline);
	}
}

/** The first 120 characters of a block's text with its whitespace folded: the quote a comment on it keeps. */
export const quoteOf = (text: string): string => flat(text).slice(0, 120);

/** One quote per table row (body rows) or list item of a block; none for any other block. */
export function rowQuotes(block: MarkdownBlock): string[] {
	if (block.type === 'table') return block.rows.map((row) => quoteOf(row.map(inlineText).join('')));
	if (block.type === 'list') return block.items.map((item) => quoteOf(inlineText(item)));
	return [];
}

/** A fence marked `diff` or `patch` is drawn with the diff viewer (`chat/DiffView.svelte`); every other fence stays plain text. */
export const isDiffFence = (lang: string): boolean => ['diff', 'patch'].includes(lang.trim().toLowerCase());

/**
 * A diff fence's text as the one hunk `DiffView` takes. The hunk's numbers are 0 (no header row is made for it); each line keeps its
 * marker, a `@@ ... @@` line (also the writer's `@@ cut: ... @@`) shows as a muted row, and a line with no marker counts as context.
 */
export function diffFenceHunks(text: string): ChatPatchHunk[] {
	const lines = text.split('\n').map((line) => (/^[-+ @]/.test(line) ? line : ` ${line}`));
	return [{ oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, lines }];
}

export const MERMAID_BLOCKS_PER_BODY = 4;
export const MERMAID_TEXT_MAX = 5_000;

/** A fence marked `mermaid` (exactly, as in a chat reply) is a diagram when the chat-visuals add-on draws one. */
export const isMermaidFence = (lang: string): boolean => lang.trim().toLowerCase() === 'mermaid';

/** The blocks of a body that may be drawn as a diagram: its first MERMAID_BLOCKS_PER_BODY mermaid fences of at most MERMAID_TEXT_MAX characters (the rest stay code). */
export function diagramBlocks(blocks: readonly MarkdownBlock[]): Set<number> {
	const found = new Set<number>();
	blocks.forEach((block, index) => {
		if (found.size < MERMAID_BLOCKS_PER_BODY && block.type === 'code' && isMermaidFence(block.lang) && block.text.length <= MERMAID_TEXT_MAX) found.add(index);
	});
	return found;
}

export const headingTag = (level: number): string => `h${Math.min(level + 2, 6)}`;

export const blockDomId = (docName: string, index: number): string => `blk-${docName.replace(/[^A-Za-z0-9]+/g, '-')}-${index}`;

// --- which comments sit where -------------------------------------------------------

/** A comment on the item as a whole: made with the whole-item button, or (review items, before blocks could be commented) with no quote on block 0. */
export const isItemLevel = (comment: Comment): boolean => comment.whole === true || (comment.doc.startsWith('pending:') && !comment.quote && comment.block === 0);

const isRowComment = (comment: Comment): boolean => Number.isInteger(comment.row);

export interface ArrangedComments {
	/** The comments on the doc as a whole. */
	whole: Comment[];
	/** Per block: the comments on it (a quoted comment follows its text to wherever it moved). */
	byBlock: Comment[][];
	/** Per block, per row of a table or list: the comments on that row. */
	byRow: Comment[][][];
	/** Per block, rows included: what decides which sections open and what the contents badges count. */
	allByBlock: Comment[][];
	/** The comments whose block or row is gone. */
	orphans: Comment[];
}

/** Puts the comments of one doc where they belong. A comment with a quote follows the text it quoted; one without stays on its block number. */
export function arrangeComments(docName: string, blocks: readonly MarkdownBlock[], comments: readonly Comment[], assets: AssetSource | null = null): ArrangedComments {
	const ofDoc = comments.filter((comment) => comment.doc === docName);
	const whole = ofDoc.filter(isItemLevel);
	const inBlocks = ofDoc.filter((comment) => !isItemLevel(comment) && !isRowComment(comment));
	const inRows = ofDoc.filter((comment) => !isItemLevel(comment) && isRowComment(comment));
	const byBlock = blocks.map((block, index) => {
		const quote = quoteOf(blockText(block, assets));
		return inBlocks.filter((comment) => (!comment.quote ? comment.block === index : quote !== '' && quote.startsWith(comment.quote.slice(0, 120))));
	});
	const byRow = blocks.map((block, index) => rowQuotes(block).map((_, row) => inRows.filter((comment) => comment.block === index && comment.row === row)));
	const placed = new Set([...byBlock.flat(), ...byRow.flat(2)].map((comment) => comment.id));
	return {
		whole,
		byBlock,
		byRow,
		allByBlock: byBlock.map((list, index) => [...list, ...inRows.filter((comment) => comment.block === index)]),
		orphans: [...inBlocks, ...inRows].filter((comment) => !placed.has(comment.id)),
	};
}

// --- sections and the contents list -------------------------------------------------

/** A `##` section: the blocks from its heading up to the next one. */
export interface DocSection {
	start: number;
	end: number;
	title: string;
}

export function sectionsOf(blocks: readonly MarkdownBlock[]): DocSection[] {
	const sections: DocSection[] = [];
	blocks.forEach((block, index) => {
		if (block.type !== 'heading' || block.level !== 2) return;
		const previous = sections.at(-1);
		if (previous) previous.end = index;
		sections.push({ start: index, end: blocks.length, title: inlineText(block.inline) });
	});
	return sections;
}

export const sectionIndexOf = (sections: readonly DocSection[], index: number): number => sections.findIndex((section) => index >= section.start && index < section.end);

/** Folding is offered when there are enough sections to need a map. */
export const isFoldable = (sectionCount: number, blockCount: number): boolean => sectionCount >= 4 || (sectionCount >= 2 && blockCount > 120);

export const foldKey = (docName: string, section: number): string => `${docName}#${section}`;

export const openCommentsIn = (section: DocSection, allByBlock: readonly (readonly Comment[])[]): number => allByBlock.slice(section.start, section.end).flat().filter((comment) => comment.status === 'open').length;

export interface TocEntry {
	index: number;
	level: 2 | 3;
	text: string;
	/** The section the heading is in (-1: none). */
	section: number;
	/** Open comments in the section, shown on a `##` entry only. */
	open: number;
}

export function tocEntries(blocks: readonly MarkdownBlock[], sections: readonly DocSection[], allByBlock: readonly (readonly Comment[])[]): TocEntry[] {
	return blocks.flatMap((block, index) => {
		if (block.type !== 'heading' || (block.level !== 2 && block.level !== 3)) return [];
		const section = sectionIndexOf(sections, index);
		const info = sections[section];
		return [{ index, level: block.level === 2 ? 2 : 3, text: inlineText(block.inline), section, open: info && block.level === 2 ? openCommentsIn(info, allByBlock) : 0 }];
	});
}

/** The whole-doc comment button: the key it ties to its composer and its label. */
export const wholeDocButton = (docName: string): { key: string; label: string } => ({
	key: `${docName}:whole`,
	label: docName.startsWith('pending:') ? 'Comment on this item' : 'Comment on the whole document',
});
