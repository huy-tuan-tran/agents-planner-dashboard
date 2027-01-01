// How full a session's context is, read from its transcript for GET /api/handoff (specs/core/overview.md, "Refresh and handoff").
// The size is what the newest reply of the main conversation was given: input, cache read and cache creation tokens. The limit is the size at the
// session's last automatic compaction, else the size learned for the reply's model from another session's compaction, else the model's context window
// when the model is known. Anything else answers null.
//
// The transcript is read from its end backwards, only as far as both are found, and afterwards only what was appended: a page asks often.

import { closeSync, constants as fsConstants, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import type { HandoffContext } from '@agent-planner/core/types/handoff-status.ts';

/** What one read takes, and how far back the first read of a transcript looks. */
export const CONTEXT_CHUNK_BYTES = 1024 * 1024;
export const CONTEXT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The context window of the models that have run here, for a session that never compacted by itself (Anthropic's model table: 1M tokens for the
 * current Opus, Sonnet, Haiku and Fable, 200k for Haiku 4.5). A model not listed has no standard limit: no number is better than a guess.
 * Claude Code may compact a session well before its window, so this limit can only make the page's hint late, never early.
 */
export const MODEL_WINDOWS: readonly (readonly [RegExp, number])[] = [
	[/^claude-haiku-4-5(-|$)/, 200_000],
	[/^claude-(opus|sonnet)-5(-|$)/, 1_000_000],
	[/^claude-(haiku-5-5|fable-5)(-|$)/, 1_000_000],
];

/** An automatic compaction: the model of the last reply before it, the size it happened at and when. */
interface Compaction {
	model: string;
	tokens: number;
	at: string;
}

/** What the transcript said so far. `usage` null: no reply yet since the last compaction or /clear. */
interface Seen {
	usage: { tokens: number; model: string } | null;
	compactedAt: number | null;
	/** The newest automatic compaction whose model is known, to remember for the model's other sessions. */
	compaction: Compaction | null;
}

export interface ContextSizeEntry extends Seen {
	ino: number;
	size: number;
	mtimeMs: number;
	/** Where the next read starts: the end of the last complete line. */
	offset: number;
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

type Line = { kind: 'usage'; tokens: number; model: string } | { kind: 'compact'; auto: number | null; at: string } | { kind: 'clear' } | null;

/** What one transcript line says about the size, or null. A subagent's line (`isSidechain`) says nothing. */
export function contextLine(line: string): Line {
	if (!line.includes('"usage"') && !line.includes('compact_boundary') && !line.includes('<command-name>/clear</command-name>')) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return null;
	}
	const entry = objectFields(parsed);
	if (!entry || entry.isSidechain === true) return null;
	if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
		const meta = objectFields(entry.compactMetadata);
		return { kind: 'compact', auto: meta?.trigger === 'auto' ? count(meta.preTokens) || null : null, at: typeof entry.timestamp === 'string' ? entry.timestamp : '' };
	}
	const message = objectFields(entry.message);
	// The command's own record, never a message that only quotes it.
	if (entry.type === 'user' && typeof message?.content === 'string' && message.content.startsWith('<command-name>/clear</command-name>')) return { kind: 'clear' };
	if (entry.type !== 'assistant') return null;
	const usage = objectFields(message?.usage);
	const tokens = count(usage?.input_tokens) + count(usage?.cache_read_input_tokens) + count(usage?.cache_creation_input_tokens);
	// An error Claude Code wrote itself has no size.
	return tokens ? { kind: 'usage', tokens, model: typeof message?.model === 'string' ? message.model : '' } : null;
}

/** Lines appended since the last read, oldest first. */
function apply(seen: Seen, lines: readonly string[]): void {
	for (const line of lines) {
		const said = contextLine(line);
		if (!said) continue;
		if (said.kind === 'usage') seen.usage = { tokens: said.tokens, model: said.model };
		else {
			if (said.kind === 'compact' && said.auto) {
				seen.compactedAt = said.auto;
				if (seen.usage?.model) seen.compaction = { model: seen.usage.model, tokens: said.auto, at: said.at };
			}
			seen.usage = null;
		}
	}
}

function readAt(fd: number, start: number, length: number): Buffer {
	const buffer = Buffer.alloc(length);
	let filled = 0;
	while (filled < length) {
		const got = readSync(fd, buffer, filled, length - filled, start + filled);
		if (got === 0) break;
		filled += got;
	}
	return buffer.subarray(0, filled);
}

/** The first read of a transcript: chunks from the end backwards until the newest size and the last automatic compaction, with its model, are settled. */
function readBack(fd: number, size: number): { seen: Seen; offset: number } {
	const seen: Seen = { usage: null, compactedAt: null, compaction: null };
	let sizeSettled = false;
	/** The last automatic compaction, while the reply before it (its model) is still to be read. */
	let found: Omit<Compaction, 'model'> | null = null;
	let carry: Buffer = Buffer.alloc(0);
	let offset = -1;
	for (let end = size; end > 0 && size - end < CONTEXT_MAX_BYTES; ) {
		const start = Math.max(0, end - CONTEXT_CHUNK_BYTES);
		let chunk: Buffer = Buffer.concat([readAt(fd, start, end - start), carry]);
		end = start;
		if (offset < 0) {
			const last = chunk.lastIndexOf(0x0a);
			if (last < 0) {
				carry = chunk;
				continue;
			}
			// A line still being written is left for the next read.
			offset = start + last + 1;
			chunk = chunk.subarray(0, last);
		}
		const first = start > 0 ? chunk.indexOf(0x0a) : -1;
		// The chunk's first line may be cut: the chunk before it completes it.
		carry = start > 0 ? chunk.subarray(0, first < 0 ? chunk.length : first) : Buffer.alloc(0);
		if (start > 0 && first < 0) continue;
		const lines = chunk.subarray(first + 1).toString('utf8').split('\n');
		for (let at = lines.length - 1; at >= 0; at -= 1) {
			const said = contextLine(lines[at] ?? '');
			if (!said) continue;
			if (found) {
				// Another compaction or a /clear first: the model is not on record.
				if (said.kind === 'usage' && said.model) seen.compaction = { model: said.model, ...found };
				return { seen, offset };
			}
			if (said.kind === 'usage') {
				if (!sizeSettled) seen.usage = { tokens: said.tokens, model: said.model };
				sizeSettled = true;
				continue;
			}
			sizeSettled = true;
			if (said.kind === 'compact' && said.auto) {
				seen.compactedAt = said.auto;
				found = { tokens: said.auto, at: said.at };
			}
		}
	}
	return { seen, offset: Math.max(0, offset) };
}

/** In the dashboard's runtime folder: the sizes learned from automatic compactions, by model. */
export const LEARNED_SIZES_FILE = 'context-sizes.json';

type LearnedSizes = Map<string, Omit<Compaction, 'model'>>;

/** A missing or broken file is nothing learned. */
function learnedSizes(stateDir: string): LearnedSizes {
	try {
		const held = objectFields(JSON.parse(readFileSync(path.join(stateDir, LEARNED_SIZES_FILE), 'utf8')));
		return new Map(Object.entries(held ?? {}).flatMap(([model, value]) => {
			const fields = objectFields(value);
			const tokens = count(fields?.tokens);
			return tokens ? [[model, { tokens, at: typeof fields?.at === 'string' ? fields.at : '' }]] : [];
		}));
	} catch {
		return new Map();
	}
}

/**
 * Remembers a compaction for its model. The newest compaction wins: a changed auto-compact setting takes over at once, and one that came early
 * (258k here, beside 360k to 369k) is replaced by the next. Keeping the smallest would keep that early one for good. Written only when the size changes.
 */
function learn(stateDir: string, { model, tokens, at }: Compaction): void {
	const sizes = learnedSizes(stateDir);
	const held = sizes.get(model);
	if (held && (held.tokens === tokens || at < held.at)) return;
	sizes.set(model, { tokens, at });
	try {
		mkdirSync(stateDir, { recursive: true });
		writeFileAtomic(path.join(stateDir, LEARNED_SIZES_FILE), `${JSON.stringify(Object.fromEntries(sizes), null, 2)}\n`);
	} catch {
		// the next read of a compacted transcript tries again
	}
}

function sizeOf({ usage, compactedAt }: Seen, stateDir: string): HandoffContext | null {
	if (!usage) return null;
	const learned = compactedAt ? undefined : learnedSizes(stateDir).get(usage.model)?.tokens;
	const limit = compactedAt ?? learned ?? MODEL_WINDOWS.find(([model]) => model.test(usage.model))?.[1];
	if (!limit) return null;
	const basis = compactedAt ? 'last-compaction' : learned ? 'learned' : 'standard';
	return { tokens: usage.tokens, limit, percent: Math.min(100, Math.round((usage.tokens / limit) * 100)), basis };
}

/** The context size of the session whose transcript is `file`, or null when nothing reliable is known. `cache` and `stateDir` are the dashboard's. */
export function contextSize(cache: Map<string, ContextSizeEntry>, stateDir: string, file: string): HandoffContext | null {
	let fd: number;
	try {
		fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
	} catch {
		return null;
	}
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile()) return null;
		const held = cache.get(file);
		if (held && held.ino === opened.ino && held.size === opened.size && held.mtimeMs === opened.mtimeMs) return sizeOf(held, stateDir);
		let next: ContextSizeEntry;
		// A transcript only grows: the same size with another time, or a shorter one, is read again from its end.
		const appended = held && held.ino === opened.ino && opened.size > held.size && opened.size - held.offset <= CONTEXT_MAX_BYTES;
		if (appended) {
			const bytes = readAt(fd, held.offset, opened.size - held.offset);
			const last = bytes.lastIndexOf(0x0a);
			const seen: Seen = { usage: held.usage, compactedAt: held.compactedAt, compaction: held.compaction };
			if (last >= 0) apply(seen, bytes.subarray(0, last).toString('utf8').split('\n'));
			next = { ...seen, ino: opened.ino, size: opened.size, mtimeMs: opened.mtimeMs, offset: held.offset + last + 1 };
		} else {
			const { seen, offset } = readBack(fd, opened.size);
			next = { ...seen, ino: opened.ino, size: opened.size, mtimeMs: opened.mtimeMs, offset };
		}
		cache.set(file, next);
		if (next.compaction) learn(stateDir, next.compaction);
		return sizeOf(next, stateDir);
	} catch {
		return null;
	} finally {
		closeSync(fd);
	}
}
