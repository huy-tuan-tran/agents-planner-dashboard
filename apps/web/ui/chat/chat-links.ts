// The links a chat reply gets: a commit sha opens the chat's Changes view at that commit (#changes/<sha>), and the id of a review item on this page
// opens its detail page (#review/<id>). Pure. A link is built only from text that matched a strict pattern (hex, or an id the page lists), so it is
// always a hash link to this dashboard, never an address the reply chose.

import { hrefFor } from '../tabs/tab-route.ts';
import type { BlockContent, InlinePart } from '../lib/markdown.ts';

/** 7 to 40 lowercase hex characters with at least one digit and one letter: a plain word or a plain number is not a sha. */
const SHA_RE = /(?<![0-9a-zA-Z_-])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![0-9a-zA-Z_-])/g;
const ID_TOKEN_RE = /(?<![0-9a-zA-Z_-])[a-z0-9][a-z0-9-]{2,79}(?![0-9a-zA-Z_-])/g;

export const changesHref = (sha: string): string => `#changes/${sha}`;

function linkText(value: string, itemIds: ReadonlySet<string>): InlinePart[] {
	const hits: { start: number; end: number; href: string }[] = [];
	for (const match of value.matchAll(SHA_RE)) hits.push({ start: match.index, end: match.index + match[0].length, href: changesHref(match[0]) });
	for (const match of value.matchAll(ID_TOKEN_RE)) {
		if (itemIds.has(match[0]) && !hits.some((hit) => match.index < hit.end && match.index + match[0].length > hit.start)) hits.push({ start: match.index, end: match.index + match[0].length, href: hrefFor('review', match[0]) });
	}
	if (hits.length === 0) return [{ type: 'text', value }];
	hits.sort((a, b) => a.start - b.start);
	const parts: InlinePart[] = [];
	let last = 0;
	for (const hit of hits) {
		if (hit.start > last) parts.push({ type: 'text', value: value.slice(last, hit.start) });
		parts.push({ type: 'text', value: value.slice(hit.start, hit.end), href: hit.href });
		last = hit.end;
	}
	if (last < value.length) parts.push({ type: 'text', value: value.slice(last) });
	return parts;
}

/** The inline parts with every sha and known item id in plain text linked; a `code` part that is exactly one of them is linked whole. */
export function linkInline(parts: readonly InlinePart[], itemIds: ReadonlySet<string>): InlinePart[] {
	return parts.flatMap((part): InlinePart[] => {
		// A part that already is a link (a `[label](#route)` the Markdown reader accepted) stays as it is: relinking would rebuild it from its value and drop the href.
		if (part.href !== undefined) return [part];
		// A formula is drawn from its TeX source, which holds no sha or item id worth linking.
		if (part.type === 'strong' || part.type === 'math') return [part];
		if (part.type === 'text') return linkText(part.value, itemIds);
		const linked = linkText(part.value, itemIds);
		const [only] = linked;
		return linked.length === 1 && only?.href ? [{ ...part, href: only.href }] : [part];
	});
}

/** A block with its prose linked; code blocks and images are left as they are. */
export function linkBlock<T extends BlockContent>(block: T, itemIds: ReadonlySet<string>): T {
	switch (block.type) {
		case 'paragraph':
		case 'heading':
		case 'quote':
			return { ...block, inline: linkInline(block.inline, itemIds) };
		case 'list':
			return { ...block, items: block.items.map((item) => linkInline(item, itemIds)) };
		case 'table':
			return { ...block, head: block.head.map((cell) => linkInline(cell, itemIds)), rows: block.rows.map((row) => row.map((cell) => linkInline(cell, itemIds))) };
		default:
			return block;
	}
}
