// Splits a library item into the chunks that are searched (the Chunker of packages/core/src/storage/library-index.ts).
//
//   - Chunk 0 of a note or doc is the summary chunk: the title, a blank line, then the summary (or the body's first 500 characters while
//     there is none). It lets a broad question match the document as a whole, and the overlap check compares against it.
//   - The body is split on headings into sections; a section under 200 tokens merges into the next while the sum stays at most 500, a
//     section over 500 is split between its blocks (paragraphs, code blocks, tables). A note with no headings is one section, so a short
//     note is one chunk and a long one splits by paragraph.
//   - A code block is never split inside unless it alone is too big, and then by lines, each part fenced again. A table too big is split
//     by rows with its header repeated. Only a split between two paragraphs carries an overlap (about 12% of a chunk) into the next chunk.
//   - A link is exactly one chunk: title, URL and description.
// Tokens are estimated as ceil(chars / 3.5): Step 0c measured prose, code and Vietnamese 4-11% under it, tables about 25% over, all far
// under EmbeddingGemma's 2048 with the context added.

import type { ChunkDraft } from '@agent-planner/core/storage/library-index.ts';
import type { LibraryItem } from '@agent-planner/core/storage/library.ts';

export const CHUNK_MIN_TOKENS = 200;
export const CHUNK_MAX_TOKENS = 500;
export const SUMMARY_FALLBACK_CHARS = 500;
const CHARS_PER_TOKEN = 3.5;
const OVERLAP_CHARS = Math.round(CHUNK_MAX_TOKENS * CHARS_PER_TOKEN * 0.12);
export const HEADING_SEPARATOR = ' › ';

export const estimateTokens = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

type BlockKind = 'heading' | 'code' | 'table' | 'prose';
interface Block {
	kind: BlockKind;
	text: string;
}
interface Section {
	headingPath: string;
	blocks: Block[];
}

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const isTableLine = (line: string) => line.trimStart().startsWith('|');

function parseBlocks(body: string): (Block & { level?: number; title?: string })[] {
	const lines = body.replace(/\r\n?/g, '\n').split('\n');
	const blocks: (Block & { level?: number; title?: string })[] = [];
	for (let i = 0; i < lines.length; ) {
		const line = lines[i] ?? '';
		const fence = FENCE_RE.exec(line)?.[1];
		const heading = HEADING_RE.exec(line);
		if (!line.trim()) {
			i += 1;
		} else if (fence) {
			const closing = new RegExp(`^\\s{0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
			let end = i + 1;
			while (end < lines.length && !closing.test(lines[end] ?? '')) end += 1;
			blocks.push({ kind: 'code', text: lines.slice(i, Math.min(end + 1, lines.length)).join('\n') });
			i = end + 1;
		} else if (heading) {
			blocks.push({ kind: 'heading', text: line.trim(), level: heading[1]?.length ?? 1, title: heading[2] ?? '' });
			i += 1;
		} else if (isTableLine(line)) {
			let end = i;
			while (end < lines.length && isTableLine(lines[end] ?? '')) end += 1;
			blocks.push({ kind: 'table', text: lines.slice(i, end).join('\n') });
			i = end;
		} else {
			let end = i;
			while (end < lines.length && (lines[end] ?? '').trim() && !FENCE_RE.test(lines[end] ?? '') && !HEADING_RE.test(lines[end] ?? '') && !isTableLine(lines[end] ?? '')) end += 1;
			blocks.push({ kind: 'prose', text: lines.slice(i, end).join('\n') });
			i = end;
		}
	}
	return blocks;
}

function sectionsOf(body: string): Section[] {
	const sections: Section[] = [];
	const trail: { level: number; title: string }[] = [];
	let current: Section = { headingPath: '', blocks: [] };
	for (const block of parseBlocks(body)) {
		if (block.kind === 'heading') {
			if (current.blocks.length) sections.push(current);
			const level = block.level ?? 1;
			while (trail.length && (trail[trail.length - 1]?.level ?? 0) >= level) trail.pop();
			trail.push({ level, title: block.title ?? '' });
			current = { headingPath: trail.map((entry) => entry.title).join(HEADING_SEPARATOR), blocks: [{ kind: 'heading', text: block.text }] };
		} else {
			current.blocks.push({ kind: block.kind, text: block.text });
		}
	}
	if (current.blocks.length) sections.push(current);
	return sections;
}

const joined = (blocks: readonly Block[]) => blocks.map((block) => block.text).join('\n\n');
const tokensOf = (blocks: readonly Block[]) => estimateTokens(joined(blocks));

// Pieces of at most `maxTokens` from a run of lines, each with `prefix` lines repeated on top and `suffix` lines below.
function splitLines(lines: readonly string[], maxTokens: number, prefix: readonly string[] = [], suffix: readonly string[] = []): string[] {
	const pieces: string[] = [];
	let current: string[] = [];
	const text = (body: readonly string[]) => [...prefix, ...body, ...suffix].join('\n');
	for (const line of lines) {
		if (current.length && estimateTokens(text([...current, line])) > maxTokens) {
			pieces.push(text(current));
			current = [];
		}
		current.push(line);
	}
	if (current.length) pieces.push(text(current));
	return pieces;
}

// A prose block too big for one chunk: by sentences, and a sentence still too big by words.
function splitProse(text: string, maxTokens: number): string[] {
	const sentences = text.split(/(?<=[.!?…])\s+/).flatMap((sentence) => (estimateTokens(sentence) > maxTokens ? splitLines(sentence.split(/\s+/), maxTokens).map((piece) => piece.replace(/\n/g, ' ')) : [sentence]));
	const pieces: string[] = [];
	let current = '';
	for (const sentence of sentences) {
		const next = current ? `${current} ${sentence}` : sentence;
		if (current && estimateTokens(next) > maxTokens) {
			pieces.push(current);
			current = sentence;
		} else {
			current = next;
		}
	}
	if (current) pieces.push(current);
	return pieces;
}

function fitBlock(block: Block, maxTokens: number): Block[] {
	if (estimateTokens(block.text) <= maxTokens) return [block];
	const lines = block.text.split('\n');
	if (block.kind === 'code') {
		const opening = lines[0] ?? '```';
		const closing = FENCE_RE.test(lines[lines.length - 1] ?? '') && lines.length > 1 ? (lines[lines.length - 1] ?? '```') : opening.trim().replace(/[^`~]/g, '');
		const inner = lines.slice(1, FENCE_RE.test(lines[lines.length - 1] ?? '') && lines.length > 1 ? -1 : undefined);
		return splitLines(inner, maxTokens, [opening], [closing]).map((text) => ({ kind: 'code', text }));
	}
	if (block.kind === 'table') {
		const header = lines.slice(0, 2);
		return splitLines(lines.slice(2), maxTokens, header).map((text) => ({ kind: 'table', text }));
	}
	return splitProse(block.text, maxTokens).map((text) => ({ kind: 'prose', text }));
}

function overlapTail(text: string): string {
	if (text.length <= OVERLAP_CHARS) return text;
	const tail = text.slice(-OVERLAP_CHARS);
	const wordStart = tail.search(/\s/);
	return (wordStart === -1 ? tail : tail.slice(wordStart)).trim();
}

// A section over the limit, packed block by block; the room kept for the overlap keeps every chunk at most 500 tokens.
function splitSection(section: Section): string[] {
	const budget = CHUNK_MAX_TOKENS - estimateTokens('x'.repeat(OVERLAP_CHARS)) - 1;
	const blocks = section.blocks.flatMap((block) => fitBlock(block, budget));
	const pieces: Block[][] = [];
	let current: Block[] = [];
	for (const block of blocks) {
		if (current.length && tokensOf([...current, block]) > budget) {
			pieces.push(current);
			current = [];
		}
		current.push(block);
	}
	if (current.length) pieces.push(current);
	return pieces.map((piece, index) => {
		const previous = pieces[index - 1];
		const last = previous?.[previous.length - 1];
		const carry = last?.kind === 'prose' && piece[0]?.kind === 'prose' ? overlapTail(last.text) : '';
		return carry ? `${carry}\n\n${joined(piece)}` : joined(piece);
	});
}

function bodyChunks(body: string): ChunkDraft[] {
	const merged: Section[] = [];
	for (const section of sectionsOf(body)) {
		const previous = merged[merged.length - 1];
		if (previous && tokensOf(previous.blocks) < CHUNK_MIN_TOKENS && tokensOf([...previous.blocks, ...section.blocks]) <= CHUNK_MAX_TOKENS) previous.blocks.push(...section.blocks);
		else merged.push({ headingPath: section.headingPath, blocks: [...section.blocks] });
	}
	return merged.flatMap((section) => {
		const texts = tokensOf(section.blocks) <= CHUNK_MAX_TOKENS ? [joined(section.blocks)] : splitSection(section);
		return texts.map((text) => ({ headingPath: section.headingPath, text, tokens: estimateTokens(text) }));
	});
}

/** The summary chunk's text: the title, a blank line, the summary or the start of the body. */
export function summaryChunkText(item: Pick<LibraryItem, 'title' | 'summary' | 'body'>): string {
	return `${item.title}\n\n${item.summary || item.body.slice(0, SUMMARY_FALLBACK_CHARS).trim()}`;
}

export function chunkItem(item: LibraryItem): ChunkDraft[] {
	if (item.kind === 'link') {
		const text = [item.title, item.url, '', item.body].join('\n').trim();
		return [{ headingPath: '', text, tokens: estimateTokens(text) }];
	}
	const summary = summaryChunkText(item);
	return [{ headingPath: '', text: summary, tokens: estimateTokens(summary) }, ...bodyChunks(item.body)];
}
