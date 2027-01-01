// What the Plan document tab decides, with no DOM: where each plan comment points in the current text (a line range, the whole plan, or nowhere),
// which block or source line shows which comments, and what one click on a source line number does. Pure, so it is unit tested; PlanDocTab and
// SourceLine only draw what it returns.

import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { MarkdownBlock } from '../lib/markdown.ts';
import type { PlanView } from '../lib/state.svelte.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** Plan source lines a comment covers now; `moved` when they are no longer the lines it named. */
export interface LineRange {
	whole?: undefined;
	start: number;
	end: number;
	moved?: boolean;
}

/** Where a plan comment points: the whole plan, or a range of its lines. */
export type PlanLocation = { whole: true } | LineRange;

export const PLAN_VIEWS: readonly PlanView[] = ['rendered', 'source'];
export const PLAN_VIEW_KEY = 'dashboard.planView';
export const PLAN_EXPAND_KEY = 'dashboard.planExpanded';
/** The comment targets of the plan document: `plan:file`, `plan:L12`, `plan:L12-18` (the same rule as the server's). */
export const PLAN_TARGET_RE = /^plan:(?:(file)|L(\d{1,5})(?:-(\d{1,5}))?)$/;
export const PLAN_QUOTE_MAX = 120;
export const PLAN_ORPHAN_TITLE = 'Comments on plan text that changed or was removed';
export const PLAN_FILE_TARGET = 'plan:file';

export const planLineKey = (start: number, end: number): string => (end > start ? `plan:L${start}-${end}` : `plan:L${start}`);
export const lineQuote = (lines: readonly string[], start: number): string => (lines[start - 1] ?? '').trim().slice(0, PLAN_QUOTE_MAX);

/** The first line a composer key names (`plan:L12-18` -> 12), or null for any other key. */
export function keyStart(key: string | null): number | null {
	const match = PLAN_TARGET_RE.exec(key ?? '');
	return match && !match[1] ? Number(match[2]) : null;
}

/** Where a comment points in the current text: same line if it still starts the same,
 *  else the first line that does (moved), else null (orphan). */
export function locateComment(comment: Pick<Comment, 'doc' | 'quote'>, lines: readonly string[]): PlanLocation | null {
	const match = PLAN_TARGET_RE.exec(comment.doc);
	if (!match) return null;
	if (match[1]) return { whole: true };
	const start = Number(match[2]);
	const end = match[3] ? Number(match[3]) : start;
	const quote = (comment.quote ?? '').slice(0, PLAN_QUOTE_MAX);
	if (!quote || (lines[start - 1] ?? '').trim().startsWith(quote)) return { start, end };
	const moved = lines.findIndex((line) => line.trim().startsWith(quote));
	return moved === -1 ? null : { start: moved + 1, end: moved + 1 + (end - start), moved: true };
}

/** The comments the plan document owns. */
export const planComments = (comments: readonly Comment[]): Comment[] => comments.filter((comment) => comment.doc.startsWith('plan:'));

export const openCount = (comments: readonly Comment[]): number => comments.filter((comment) => comment.status === 'open').length;

/** The plan's comments sorted by where they point now. `inText` keeps the range each one covers. */
export interface ArrangedPlanComments {
	lines: string[];
	whole: Comment[];
	orphans: Comment[];
	inText: { comment: Comment; loc: LineRange }[];
}

export function arrangePlanComments(content: string, comments: readonly Comment[]): ArrangedPlanComments {
	const lines = content.split('\n');
	const located = comments.map((comment) => ({ comment, loc: locateComment(comment, lines) }));
	return {
		lines,
		whole: located.filter((entry) => entry.loc?.whole).map((entry) => entry.comment),
		orphans: located.filter((entry) => !entry.loc).map((entry) => entry.comment),
		inText: located.filter((entry): entry is { comment: Comment; loc: LineRange } => entry.loc !== null && !entry.loc.whole),
	};
}

/** The block a source line belongs to: the last block that starts on or before it (the first block when none does). */
export function blockIndexFor(blocks: readonly Pick<MarkdownBlock, 'line'>[], line: number): number {
	let index = 0;
	blocks.forEach((block, i) => {
		if (block.line <= line) index = i;
	});
	return index;
}

/** The comments of each rendered block, by block index: a comment sits on the block its first line belongs to. */
export function commentsByBlock(blocks: readonly Pick<MarkdownBlock, 'line'>[], inText: ArrangedPlanComments['inText']): Comment[][] {
	const byBlock: Comment[][] = blocks.map(() => []);
	for (const { comment, loc } of inText) byBlock[blockIndexFor(blocks, loc.start)]?.push(comment);
	return byBlock;
}

/** The comments of each source line, by line number (index 0 is unused): a comment sits on the line it starts at. */
export function commentsByLine(lineCount: number, inText: ArrangedPlanComments['inText']): Comment[][] {
	const byLine: Comment[][] = Array.from({ length: lineCount + 1 }, () => []);
	for (const { comment, loc } of inText) byLine[loc.start]?.push(comment);
	return byLine;
}

/** "L12" or "L12-18": the lines a rendered block came from. */
export const blockLinesLabel = (block: Pick<MarkdownBlock, 'line' | 'endLine'>): string => (block.endLine > block.line ? `L${block.line}-${block.endLine}` : `L${block.line}`);

/** What the comment button of a rendered block says it comments on (the line range, not the block's text). */
export const blockButtonSubject = (block: Pick<MarkdownBlock, 'line' | 'endLine'>): string => `plan lines ${block.line} to ${block.endLine}`;

export const SOURCE_HINT = ' · click a line number to comment, shift+click another to comment on a range';

/** The line under the toolbar: the file, its length, when it changed, and (in the source view) how to comment on lines. */
export function planMetaLine(path: string, lineCount: number, ago: string, view: PlanView): string {
	return `${path} · ${lineCount} lines · edited ${ago}${view === 'source' ? SOURCE_HINT : ''}`;
}

export function sourceLineLabel(line: number, commentCount: number): string {
	return commentCount ? `Line ${line}, ${plural(commentCount, 'comment')}` : `Comment on line ${line}`;
}

/**
 * What a click on source line `line` does: it opens the composer of that line and remembers the line as the range's start, except a
 * shift+click on another line while a start is remembered, which opens the composer of the whole range and forgets the start.
 */
export function sourceClick(anchor: number | null, line: number, shift: boolean): { key: string; anchor: number | null } {
	if (shift && anchor && anchor !== line) return { key: planLineKey(Math.min(anchor, line), Math.max(anchor, line)), anchor: null };
	return { key: planLineKey(line, line), anchor: line };
}
