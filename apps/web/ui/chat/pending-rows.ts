// The rows of messages just sent, shared by the Main session chat and the Brainstorm session chat, with no DOM: a message shows as a row at the click and stays
// until the transcript holds it, whatever the time (a busy session reads it only when its turn ends). Its row says what is true now: sending, queued behind the
// session's current work, sent but not seen, or not sent with a Retry. The only way a row goes is the transcript showing it, or the user retrying a failed one.

import type { ChatImage, ChatRow, ChatTextRow } from '../lib/types.ts';

/** What a row says while the session is busy and has not read the message yet. */
export const QUEUED_NOTE = 'Queued: the session is busy, it reads this next';
/** What a row says when the session has been idle for a while and the transcript never showed the text (an image-only message, or words the session changed). */
export const NOT_SEEN_NOTE = 'Sent, but not seen in the conversation';
/** How long the session must be idle after a message was sent before the row says it was not seen. */
export const IDLE_NOT_SEEN_MS = 20_000;

/** A message just sent: shown as a row at once, until the transcript has it. `sinceRev` is the highest rev the page had at the click. */
export interface PendingMessage {
	id: string;
	text: string;
	at: string;
	sinceRev: number;
	/** `sending` until the server answers; `sent` once it took the message; `failed` when it refused (`error` says why, the row offers Retry). Absent: sent. */
	state?: 'sending' | 'sent' | 'failed';
	error?: string;
	/** The server says the message waits behind an earlier job of the session (the Brainstorm chat's `chats` list), so it is queued whatever the rows say. */
	serverQueued?: boolean;
	/** The images sent with it (a pasted image): shown as thumbnails on the row, and their ids are what a Retry sends again. A message of only images has no text to match. */
	images?: readonly { id: string; label: string; preview?: string }[];
	/** The id the server gave the message (the Brainstorm chat's `m_...`), to find it in the server's queue list. */
	serverId?: string;
}

/** What the page knows about the session when it draws the pending rows. */
export interface PendingContext {
	/** The session is working now (a busy turn: a typed message waits in its queue). */
	working: boolean;
	/** How long it has been idle, in ms (0 while it works). */
	idleForMs: number;
}

const IDLE: PendingContext = { working: false, idleForMs: 0 };

/** The words and the offer of one pending row. */
export function pendingNote(message: PendingMessage, context: PendingContext = IDLE): { text: string; retry: boolean } {
	if (message.state === 'sending') return { text: 'sending...', retry: false };
	if (message.state === 'failed') return { text: `Not sent: ${message.error || 'the request failed'}`, retry: true };
	if (message.serverQueued || context.working) return { text: QUEUED_NOTE, retry: false };
	return { text: context.idleForMs >= IDLE_NOT_SEEN_MS ? NOT_SEEN_NOTE : 'sent', retry: false };
}

const flatText = (text: string): string => text.replace(/\s+/g, ' ').trim();

// What a transcript row of only images reads as: nothing, or bracketed tokens such as `[image: <path>]` or `[Image #1]`.
const IMAGE_TOKENS = /^(\[[^\]]*\]\s*)*$/;

/** A waiting image as the row draws it: the type and bytes read from its data: URL preview (none: an empty thumbnail the chip's label names). */
function chatImageOf(image: { preview?: string }): ChatImage {
	const match = /^data:([^;,]+);base64,(.*)$/s.exec(image.preview ?? '');
	return match ? { mediaType: match[1] ?? '', bytes: Math.floor(((match[2] ?? '').length * 3) / 4), data: match[2] ?? '' } : { mediaType: 'image/png', bytes: 0 };
}

// The server flattens a typed line before it reaches the session, so a row is compared in that form; a /command shows as a command row.
function isRowOfMessage(row: ChatRow, text: string): boolean {
	if (row.kind === 'text') return row.role === 'user' && flatText(row.text) === text;
	return row.kind === 'status' && row.status === 'command' && row.command === text;
}

/** The row of the transcript that holds `message`: the first unclaimed row of the same text that arrived after the click (a queued row counts). */
function heldBy(rows: readonly ChatRow[], message: PendingMessage, claimed: ReadonlySet<string>): ChatRow | undefined {
	const text = flatText(message.text);
	// A message of only images is held by the next user row of image tokens or nothing; one with text, by the same text.
	const imageOnly = text === '' && (message.images?.length ?? 0) > 0;
	return rows.find((row) => row.rev > message.sinceRev && !claimed.has(row.id) && (imageOnly ? row.kind === 'text' && row.role === 'user' && IMAGE_TOKENS.test(flatText(row.text)) : isRowOfMessage(row, text)));
}

/** The pending messages the transcript does not hold yet: what the page keeps; a message the transcript shows is let go. */
export function unheldPending(rows: readonly ChatRow[], pending: readonly PendingMessage[]): readonly PendingMessage[] {
	const claimed = new Set<string>();
	return pending.filter((message) => {
		const held = message.state === 'sending' || message.state === 'failed' ? undefined : heldBy(rows, message, claimed);
		if (held) claimed.add(held.id);
		return !held;
	});
}

/**
 * The rows with each pending message that the transcript does not hold yet appended as a pending row carrying its note (and `retryId` when it can be
 * retried). A pending message is held by the first unclaimed row of the same text that arrived after the click, so the real row replaces it and nothing shows twice.
 */
export function rowsWithPending(rows: readonly ChatRow[], pending: readonly PendingMessage[], context: PendingContext = IDLE): readonly ChatRow[] {
	if (pending.length === 0) return rows;
	const shown: ChatTextRow[] = unheldPending(rows, pending).map((message) => {
		const note = pendingNote(message, context);
		return { kind: 'text', id: message.id, rev: Number.MAX_SAFE_INTEGER, at: message.at, role: 'user', text: message.text, clipped: false, images: (message.images ?? []).map(chatImageOf), pending: true, pendingNote: note.text, ...(note.retry && { retryId: message.id }) };
	});
	return shown.length ? [...rows, ...shown] : rows;
}

/** One entry of GET /api/ask's `chats`: a user's chat message the server has not finished with (by the id POST /api/ask/chat returned). */
export interface ServerChat {
	id: string;
	state: 'queued' | 'answering' | 'failed';
	error: string;
}

/**
 * The pending messages with the server's truth applied: `queued` waits behind an earlier job (the session is busy), `answering` was delivered (its row is in the
 * transcript or will be), `failed` could not be delivered (the row offers Retry). A message the server no longer lists is not queued.
 */
export function withServerChats(pending: readonly PendingMessage[], chats: readonly ServerChat[]): readonly PendingMessage[] {
	return pending.map((message) => {
		if (!message.serverId || message.state === 'failed' || message.state === 'sending') return message;
		const chat = chats.find((entry) => entry.id === message.serverId);
		if (chat?.state === 'failed') return { ...message, state: 'failed' as const, error: chat.error || 'the Brainstorm session could not take it', serverQueued: false };
		const queued = chat?.state === 'queued';
		return Boolean(message.serverQueued) === queued ? message : { ...message, serverQueued: queued };
	});
}
