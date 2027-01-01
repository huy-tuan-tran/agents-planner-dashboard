// `context.ts ask`: a session's request, typed into the library session the dashboard started in its own tmux session, and the answer read
// back from that session's transcript (specs/addons/library.md, "Asking the library session"). One request is with the library session at a
// time; the others wait in library/asks/, one record per ask, which also keeps the answer for `context.ts answers <id>`.

import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { SESSION_RE, TRACE_ID_RE } from '@agent-planner/core/domain/trace.ts';
import { listDirNoFollow, readJsonCapped, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import type { LibraryPaths } from '@agent-planner/core/storage/library.ts';
import { screenState, type ScreenState } from '@agent-planner/core/domain/screen-state.ts';

export const ASK_ID_RE = /^ask-[0-9]{14}-[0-9a-f]{6}$/;
/** Claude Code shows a longer typed input as "[Pasted text ...]" (seen from about 800 characters in 2.1.335): marker and request stay below it. */
export const ASK_MAX_CHARS = 700;
/** How long `ask` waits for the answer before it prints "still working" and the id. */
export const ASK_WAIT_MS = 5 * 60 * 1000;
/** How long an ask with the library session holds the others back: past it, the next one goes. */
export const ASK_TURN_MAX_MS = 30 * 60 * 1000;
/** How long an answered ask is kept for `answers`. */
export const ASK_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RECORD_BYTES = 256 * 1024;
const MAX_ASKS = 500;

export type AskState = 'queued' | 'sent' | 'answered';

export interface AskRecord {
	id: string;
	/** The cleaned request, as typed after the marker. */
	request: string;
	state: AskState;
	createdAt: string;
	/** The session that asked, and the trace of its `library.ask` line. */
	session: string;
	trace: string;
	sentAt?: string;
	/** The library session's transcript size when the request was typed: the answer is looked for after it. */
	offset?: number;
	answeredAt?: string;
	answer?: string;
}

export function newAskId(now: Date = new Date(), suffix: string = randomBytes(3).toString('hex')): string {
	return `ask-${now.toISOString().replace(/[^0-9]/g, '').slice(0, 14)}-${suffix}`;
}

// ESC sequences first (CSI with its parameters, OSC up to BEL or ST, any other two-byte ESC), then every C0 and C1 control and DEL.
const ESCAPE_SEQUENCE_RE = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-_]?/g;
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** The request as it may be typed: no escape sequence, no control key, one line, at most ASK_MAX_CHARS. */
export function cleanAskText(text: string): string {
	return text.replace(ESCAPE_SEQUENCE_RE, '').replace(/[\n\r\t]/g, ' ').replace(CONTROL_RE, '').replace(/ {2,}/g, ' ').trim().slice(0, ASK_MAX_CHARS);
}

const askMarker = (id: string): string => `[library ask ${id}]`;
export const answerMarker = (id: string): string => `[library answer ${id}]`;
/** The line typed into the library session. The marker goes first, so a request never starts a slash command, a `!` shell line or a `#` note. */
export const askLine = (id: string, request: string): string => `${askMarker(id)} ${request}`;

type TranscriptLine = { type?: unknown; subtype?: unknown; message?: { content?: unknown; stop_reason?: unknown } };

function textsOf(content: unknown): string[] {
	if (typeof content === 'string') return [content];
	if (!Array.isArray(content)) return [];
	return content.flatMap((block: unknown) => {
		const fields = block && typeof block === 'object' ? (block as { type?: unknown; text?: unknown }) : null;
		return fields?.type === 'text' && typeof fields.text === 'string' ? [fields.text] : [];
	});
}

function parseLine(line: string): TranscriptLine | null {
	if (!line.trim()) return null;
	try {
		const parsed: unknown = JSON.parse(line);
		return parsed && typeof parsed === 'object' ? (parsed as TranscriptLine) : null;
	} catch {
		return null;
	}
}

/**
 * The answer to ask `id` in transcript text (JSONL), once the library session's turn after the request has ended: from its first reply (an
 * assistant text block) that starts with the answer marker, every text block of that turn, the marker taken off. A text that only mentions the
 * marker is not an answer. The turn ends with an assistant line whose stop_reason is end_turn, a turn_duration line, or the next prompt; a turn that
 * ended without the answer closes it, so a later ask's turn (another session's request) can never answer this one.
 */
export function answerIn(transcript: string, id: string): string | null {
	const asked = askMarker(id);
	const answered = answerMarker(id);
	let requestSeen = false;
	let reply: string[] | null = null;
	for (const line of transcript.split('\n')) {
		const entry = parseLine(line);
		if (!entry) continue;
		const texts = textsOf(entry.message?.content);
		if (entry.type === 'user' && texts.length) {
			if (reply) return reply.join('\n\n');
			// Only the turn right after the request may answer it: any other prompt (another ask among them) closes the window.
			requestSeen = texts.some((text) => text.startsWith(asked));
			continue;
		}
		if (!requestSeen) continue;
		if (entry.type === 'system' && entry.subtype === 'turn_duration') {
			if (reply) return reply.join('\n\n');
			requestSeen = false;
			continue;
		}
		if (entry.type !== 'assistant') continue;
		for (const text of texts) {
			if (reply) reply.push(text.trim());
			else if (text.trimStart().startsWith(answered)) reply = [text.trimStart().slice(answered.length).trim()];
		}
		if (entry.message?.stop_reason === 'end_turn') {
			if (reply) return reply.join('\n\n');
			requestSeen = false;
		}
	}
	return null;
}

const byAge = (a: AskRecord, b: AskRecord) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
const holdsTurn = (ask: AskRecord, now: number) => ask.state === 'sent' && now - Date.parse(ask.sentAt ?? ask.createdAt) <= ASK_TURN_MAX_MS;

/** The ask to type now: the oldest queued one, when none is with the library session (answered or out of ASK_TURN_MAX_MS frees the turn). */
export function askToSend(asks: readonly AskRecord[], now: number): AskRecord | null {
	if (asks.some((ask) => holdsTurn(ask, now))) return null;
	return [...asks].filter((ask) => ask.state === 'queued').sort(byAge)[0] ?? null;
}

/** How many asks go before `id`: the one with the library session and the older queued ones. */
export function asksAhead(asks: readonly AskRecord[], id: string): number {
	const own = asks.find((ask) => ask.id === id);
	if (!own) return 0;
	return asks.filter((ask) => ask.id !== id && (ask.state === 'sent' || (ask.state === 'queued' && byAge(ask, own) < 0))).length;
}

export function prunableAsks(asks: readonly AskRecord[], now: number): AskRecord[] {
	return asks.filter((ask) => ask.state === 'answered' && now - Date.parse(ask.answeredAt ?? ask.createdAt) > ASK_KEEP_MS);
}

export const asksDir = (paths: LibraryPaths): string => path.join(paths.root, 'asks');
/** The queue's lock, beside the folder so it needs no folder made first. */
export const asksLock = (paths: LibraryPaths): string => path.join(paths.root, 'asks.lock');

const MAX_ANSWER_CHARS = 200_000;
const isTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));

/** A record as written by writeAsk, or null: one edited on disk is not trusted (the request is typed as it is, so it must still be clean). */
function parseAsk(value: unknown): AskRecord | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const fields = value as Record<string, unknown>;
	const { id, request, state, createdAt, session, trace, sentAt, answeredAt, answer, offset } = fields;
	if (typeof id !== 'string' || !ASK_ID_RE.test(id)) return null;
	if (typeof request !== 'string' || !request || request.length > ASK_MAX_CHARS || cleanAskText(request) !== request) return null;
	if (state !== 'queued' && state !== 'sent' && state !== 'answered') return null;
	if (!isTime(createdAt) || typeof session !== 'string' || !SESSION_RE.test(session) || typeof trace !== 'string' || !TRACE_ID_RE.test(trace)) return null;
	if ((sentAt !== undefined && !isTime(sentAt)) || (answeredAt !== undefined && !isTime(answeredAt))) return null;
	if (answer !== undefined && (typeof answer !== 'string' || answer.length > MAX_ANSWER_CHARS)) return null;
	if (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)) return null;
	return { id, request, state, createdAt, session, trace, ...(sentAt !== undefined ? { sentAt } : {}), ...(offset !== undefined ? { offset } : {}), ...(answeredAt !== undefined ? { answeredAt } : {}), ...(answer !== undefined ? { answer } : {}) };
}

export function readAsk(paths: LibraryPaths, id: string): AskRecord | null {
	if (!ASK_ID_RE.test(id)) return null;
	const ask = parseAsk(readJsonCapped(path.join(asksDir(paths), `${id}.json`), MAX_RECORD_BYTES).value);
	return ask?.id === id ? ask : null;
}

/** Writes a record: the folder is 0700 and the file 0600, since an answer is only for the session that asked. */
export function writeAsk(paths: LibraryPaths, ask: AskRecord): void {
	const dir = asksDir(paths);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	const file = path.join(dir, `${ask.id}.json`);
	writeFileAtomic(file, `${JSON.stringify(ask, null, 2)}\n`);
	chmodSync(file, 0o600);
}

export function removeAsk(paths: LibraryPaths, id: string): void {
	if (ASK_ID_RE.test(id)) rmSync(path.join(asksDir(paths), `${id}.json`), { force: true });
}

export function listAsks(paths: LibraryPaths): AskRecord[] {
	return listDirNoFollow(asksDir(paths), MAX_ASKS).entries.flatMap((entry) => {
		const id = entry.name.replace(/\.json$/, '');
		const ask = entry.kind === 'file' && entry.name.endsWith('.json') ? readAsk(paths, id) : null;
		return ask ? [ask] : [];
	});
}

// Reading the library session's screen before typing (specs/addons/library.md, "Asking the library session"): `ask` types only into Claude
// Code's idle input prompt, so no character and no Enter can ever answer a permission prompt, a choice menu or any other dialog. Anything it
// does not recognise as idle counts as not idle. The reading is core's (domain/screen-state.ts), shared with the dashboard's handoff.
export { screenState, type ScreenState };

/**
 * The tmux arguments that type `line` literally and press Enter in one invocation, to one pane: no typed-but-unsent text is ever left in
 * the input. tmux ends a command at an argument's trailing ";", so a line that ends with one gets a space.
 */
export function sendKeysArgs(pane: string, line: string): string[] {
	return ['send-keys', '-t', pane, '-l', '--', line.endsWith(';') ? `${line} ` : line, ';', 'send-keys', '-t', pane, 'Enter'];
}

export interface AskTerminal {
	/** The pane's visible lines, or null when it cannot be read (or is not the library session's). */
	capture(): string[] | null;
	/** Types the line and presses Enter in one tmux invocation (sendKeysArgs). */
	send(line: string): boolean;
}

export type TypeOutcome = { typed: true } | { typed: false; blocked: Exclude<ScreenState, 'idle'> };

/**
 * Types one ask only into an idle input prompt: the line and its Enter in one call, nothing else ever sent. The library session runs in
 * dontAsk mode with no question tool, so no permission prompt or menu can open between the read and the send.
 */
export function typeAsk(io: AskTerminal, line: string): TypeOutcome {
	const state = screenState(io.capture());
	if (state !== 'idle') return { typed: false, blocked: state };
	return io.send(line) ? { typed: true } : { typed: false, blocked: 'unreadable' };
}
