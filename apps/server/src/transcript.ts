// Read-only view of a Claude Code session transcript (~/.claude/projects/*/<session id>.jsonl).
// The file format is not a public contract, so every unknown shape is skipped, never thrown.
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { errorCode, errorMessage, readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { isInterruptText, localCommandLine, userContentText } from './chat-rows.ts';
import type { TranscriptMessage } from './types.ts';

const MAX_TEXT = 6000;
export const MAX_READ_BYTES = 4 * 1024 * 1024;

function clip(text: string): string {
	return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… (${text.length - MAX_TEXT} more characters)` : text;
}

// One parsed transcript line -> { uuid, role, at, text } or null (tool results, system lines, junk).
export function toChatMessage(line: string): TranscriptMessage | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return null;
	}
	const entry = objectFields(parsed);
	if (!entry || !entry.message) return null;
	const content = objectFields(entry.message)?.content;
	const role = entry.type;
	let text = '';
	if (role === 'user') {
		// A prompt with a pasted image is an array of blocks: its text blocks are the prompt. Tool results alone have none.
		const typed = userContentText(content);
		if (typed === null || isInterruptText(typed)) return null;
		text = typed;
	} else if (role === 'assistant') {
		if (!Array.isArray(content)) return null;
		const parts: string[] = [];
		for (const item of content) {
			const block = objectFields(item);
			if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) parts.push(block.text);
			else if (block?.type === 'tool_use' && typeof block.name === 'string') parts.push(`[used ${block.name.slice(0, 40)}]`);
		}
		text = parts.join('\n');
	} else {
		return null;
	}
	text = text.trim();
	if (!text) return null;
	return { uuid: String(entry.uuid ?? ''), role, at: typeof entry.timestamp === 'string' ? entry.timestamp : '', text: clip(text) };
}

// Complete lines appended since `offset`. A trailing partial line is left for the next read (nextOffset stops before it). A shrunk file
// restarts from 0. -> { lines, nextOffset }
export function readTranscriptLines(file: string, offset = 0): { lines: string[]; nextOffset: number } {
	let fd: number | undefined;
	try {
		fd = openSync(file, 'r');
		const size = fstatSync(fd).size;
		let start = size < offset ? 0 : offset;
		if (size - start > MAX_READ_BYTES) start = size - MAX_READ_BYTES;
		const length = size - start;
		if (length <= 0) return { lines: [], nextOffset: start };
		const buffer = Buffer.alloc(length);
		readSync(fd, buffer, 0, length, start);
		const lastNewline = buffer.lastIndexOf(0x0a);
		if (lastNewline < 0) return { lines: [], nextOffset: start };
		// Reading mid-file after a size cap: the first line may be cut, and the caller's parser drops it.
		const lines = buffer.subarray(0, lastNewline + 1).toString('utf8').split('\n').filter(Boolean);
		return { lines, nextOffset: start + lastNewline + 1 };
	} catch {
		return { lines: [], nextOffset: offset };
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/**
 * The last MAX_READ_BYTES of a transcript as complete lines, through the no-follow regular-file reader: a symlink or a FIFO in the transcript
 * folder is refused instead of followed or waited on. `refused` carries the reason; `cut` says the file was longer and its first partial line
 * was dropped.
 */
export function readTranscriptRecordsTail(file: string): { lines: string[]; cut: boolean; refused: string } {
	// Measured before the read, so a file that vanishes in between is a missing one, never a throw. A file that grew meanwhile may start with a
	// partial line that the caller's JSON parse drops.
	let size: number;
	try {
		size = lstatSync(file).size;
	} catch {
		return { lines: [], cut: false, refused: '' };
	}
	const read = readFileCapped(file, MAX_READ_BYTES, { part: 'tail' });
	if (read.status === 'missing') return { lines: [], cut: false, refused: '' };
	if (read.status !== 'read') return { lines: [], cut: false, refused: read.status === 'refused' ? read.reason : 'too large' };
	// A tail read starts mid-file exactly when the file is longer than the cap.
	const cut = size > MAX_READ_BYTES;
	const lines = read.text.split('\n');
	if (cut) lines.shift();
	return { lines: lines.filter(Boolean), cut, refused: '' };
}

/** What `readTranscriptAppended` found: complete lines from `offset`, where the next read continues, and the file's identity for change detection. */
export interface AppendedRead {
	lines: string[];
	nextOffset: number;
	/** The read began mid-file because more than MAX_READ_BYTES were new: the oldest part was skipped. */
	cut: boolean;
	missing: boolean;
	refused: string;
	ino: number;
	size: number;
	mtimeMs: number;
}

/**
 * The complete lines of a regular file from `offset` on, never following a symlink or waiting on a FIFO (the open is O_NOFOLLOW | O_NONBLOCK and
 * the opened file must be a regular one). A trailing partial line is left for the next read. At most MAX_READ_BYTES are read: more new bytes than
 * that start from the tail (`cut`), dropping the partial first line.
 */
export function readTranscriptAppended(file: string, offset: number): AppendedRead {
	const none: AppendedRead = { lines: [], nextOffset: offset, cut: false, missing: false, refused: '', ino: 0, size: 0, mtimeMs: 0 };
	let fd: number;
	try {
		fd = openSync(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
	} catch (err) {
		const code = errorCode(err);
		return code === 'ENOENT' || code === 'ENOTDIR' ? { ...none, missing: true } : { ...none, refused: errorMessage(err) };
	}
	try {
		const opened = fstatSync(fd);
		if (!opened.isFile()) return { ...none, refused: 'not a regular file' };
		const identity = { ino: opened.ino, size: opened.size, mtimeMs: opened.mtimeMs };
		const from = opened.size < offset ? 0 : offset;
		const start = opened.size - from > MAX_READ_BYTES ? opened.size - MAX_READ_BYTES : from;
		const length = opened.size - start;
		if (length <= 0) return { ...none, ...identity, nextOffset: start };
		const buffer = Buffer.alloc(length);
		let filled = 0;
		while (filled < length) {
			const count = readSync(fd, buffer, filled, length - filled, start + filled);
			if (count === 0) break;
			filled += count;
		}
		const lastNewline = buffer.subarray(0, filled).lastIndexOf(0x0a);
		const skipped = start !== from;
		if (lastNewline < 0) return { ...none, ...identity, nextOffset: start, cut: skipped };
		const lines = buffer.subarray(0, lastNewline + 1).toString('utf8').split('\n');
		if (skipped) lines.shift();
		return { ...none, ...identity, lines: lines.filter(Boolean), nextOffset: start + lastNewline + 1, cut: skipped };
	} catch (err) {
		return { ...none, refused: errorMessage(err) };
	} finally {
		closeSync(fd);
	}
}

// Chat messages appended since `offset`. -> { messages, nextOffset }
export function readTranscriptFrom(file: string, offset = 0): { messages: TranscriptMessage[]; nextOffset: number } {
	const { lines, nextOffset } = readTranscriptLines(file, offset);
	const messages = lines.map(toChatMessage).filter((message): message is TranscriptMessage => message !== null);
	return { messages, nextOffset };
}

export function transcriptSize(file: string): number {
	let fd: number | undefined;
	try {
		fd = openSync(file, 'r');
		return fstatSync(fd).size;
	} catch {
		return 0;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** The transcript records a prompt typed while the session was busy leaves: a queue entry, then a queued_command attachment. */
interface QueueRecord {
	isCompactSummary?: unknown;
	type?: unknown;
	operation?: unknown;
	subtype?: unknown;
	content?: unknown;
	attachment?: { type?: unknown; prompt?: unknown };
}

/**
 * How a prompt containing `needle` shows in the transcript at or after `offset`: 'submitted' once the session took it (a user line, or the
 * queued_command attachment of a prompt typed while the session was busy), 'queued' while Claude Code holds it for its next step (the
 * queue-operation enqueue it writes at once for a prompt typed mid-turn), else null. Text left in the input box never reaches the transcript.
 */
export function promptArrival(file: string, needle: string, offset: number): 'submitted' | 'queued' | null {
	const { lines } = readTranscriptLines(file, offset);
	let queued = false;
	for (const line of lines) {
		if (!line.includes(needle)) continue;
		let record: QueueRecord | null = null;
		try {
			record = JSON.parse(line) as QueueRecord | null;
		} catch {
			continue; // a line cut by the read cap
		}
		// A compaction's summary is a user line that quotes earlier prompts.
		if (record?.isCompactSummary === true) continue;
		const typed = toChatMessage(line);
		if (typed?.role === 'user' && typed.text.includes(needle)) return 'submitted';
		// A local command (/context) leaves no user line: its command record, a `system` one, is what shows the session took it.
		if (record?.type === 'system' && record.subtype === 'local_command' && typeof record.content === 'string') {
			const command = localCommandLine(record.content);
			if (command && (command.includes(needle) || needle.includes(command))) return 'submitted';
		}
		const attachment = record?.attachment;
		if (record?.type === 'attachment' && attachment?.type === 'queued_command' && typeof attachment.prompt === 'string' && attachment.prompt.includes(needle)) return 'submitted';
		if (record?.type === 'queue-operation' && record.operation === 'enqueue' && typeof record.content === 'string' && record.content.includes(needle)) queued = true;
	}
	return queued ? 'queued' : null;
}
