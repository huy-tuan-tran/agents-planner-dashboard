// The page's Markdown reader: core's parser (packages/core/src/domain/markdown.ts, shared with `pending.ts edit`) bound to this page's math switch.

import { parseInline as parseInlineWith, parseMarkdown as parseMarkdownWith } from '@agent-planner/core/domain/markdown.ts';
import type { InlinePart, MarkdownBlock } from '@agent-planner/core/domain/markdown.ts';
import { pageAddonOn } from './addon-switch.ts';

export { MATH_MAX_CHARACTERS_PER_DOCUMENT, MATH_MAX_SPANS_PER_DOCUMENT, splitTableRow } from '@agent-planner/core/domain/markdown.ts';
export type { BlockContent, InlinePart, MarkdownBlock } from '@agent-planner/core/domain/markdown.ts';

const mathOn = (): boolean => pageAddonOn('math');

export const parseInline = (text: string): InlinePart[] => parseInlineWith(text, mathOn);

export const parseMarkdown = (source: string): MarkdownBlock[] => parseMarkdownWith(source, mathOn);

// The text of the "Summary" section (else the first paragraph), plain and short: the collapsed preview of a long item.
export function summaryOf(body: string | null | undefined, max = 240): string {
	const lines = String(body ?? '').split('\n');
	const at = lines.findIndex((line) => /^#{1,4}\s+summary\b/i.test(line));
	const rest = at === -1 ? lines.filter((line) => !/^#{1,4}\s/.test(line)) : lines.slice(at + 1);
	const paragraph: string[] = [];
	for (const line of rest) {
		if (/^#{1,4}\s/.test(line)) break;
		if (line.trim() === '' && paragraph.length) break;
		if (line.trim() !== '') paragraph.push(line.trim());
	}
	const plain = paragraph.join(' ').replace(/[*`>#]/g, '').replace(/\s+/g, ' ').trim();
	return plain.length > max ? `${plain.slice(0, max - 3)}...` : plain || '(no summary)';
}
