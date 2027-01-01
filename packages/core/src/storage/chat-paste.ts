// Images pasted into the Main session chat (terminal session). The page uploads each one (POST /api/chat/image); it is kept as
// <attachments folder>/chat-paste/<sha-256 of the bytes, 32 hex>.<ext> in the dashboard's data folder (never the repo), a regular file the existing
// attachments route serves read only (GET /api/attachments/<page>/chat-paste/<name>). The send then types one `[image: <absolute path>]` token per
// image after the text, which Claude Code reads as a file. The type is decided by the bytes, never by a name or the client's claim.

import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { HttpError } from '../types/results.ts';

/** The folder under an attachments root, named like a review item id so the attachments route reaches it. */
export const CHAT_PASTE_FOLDER = 'chat-paste';
export const CHAT_PASTE_MAX_BYTES = 5 * 1024 * 1024;
/** Images one message may carry. */
export const CHAT_PASTE_PER_MESSAGE = 5;
/** Files the folder may hold before an upload is refused (nothing deletes them: they are the record of what was sent). */
export const CHAT_PASTE_MAX_FILES = 300;
export const CHAT_PASTE_NAME_RE = /^[0-9a-f]{32}\.(png|jpg|webp|gif)$/;
export const CHAT_PASTE_TYPES: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

/** The image type the bytes are, or null. */
export function sniffChatImage(buffer: Buffer): string | null {
	if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
	if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
	if (buffer.length >= 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
	const head = buffer.subarray(0, 6).toString('latin1');
	if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
	return null;
}

/** Stores one pasted image under its content hash (the same bytes twice are one file). -> { name, file, type } or { status, error } */
export function saveChatPaste(attachRoot: string, buffer: Buffer): { name: string; file: string; type: string } | HttpError {
	const type = sniffChatImage(buffer);
	if (!type) return { status: 415, error: 'not a png, jpeg, webp or gif image' };
	if (buffer.length === 0 || buffer.length > CHAT_PASTE_MAX_BYTES) return { status: 413, error: `an image must be 1 byte to ${CHAT_PASTE_MAX_BYTES / 1024 / 1024} MB` };
	const name = `${createHash('sha256').update(buffer).digest('hex').slice(0, 32)}.${CHAT_PASTE_TYPES[type]}`;
	const folder = path.join(attachRoot, CHAT_PASTE_FOLDER);
	const file = path.join(folder, name);
	if (existsSync(file)) return { name, file, type };
	mkdirSync(folder, { recursive: true });
	if (readdirSync(folder).length >= CHAT_PASTE_MAX_FILES) return { status: 429, error: `${CHAT_PASTE_MAX_FILES} pasted images are stored: remove old ones from the chat-paste folder first` };
	try {
		const fd = openSync(file, 'wx', 0o600);
		try {
			writeSync(fd, buffer);
		} finally {
			closeSync(fd);
		}
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EEXIST') return { status: 500, error: 'could not store the image' };
	}
	return { name, file, type };
}

/** The absolute path of a stored pasted image, or null when the name is not one this folder holds as a regular file. */
export function chatPastePath(attachRoot: string, name: unknown): string | null {
	if (typeof name !== 'string' || !CHAT_PASTE_NAME_RE.test(name)) return null;
	const file = path.join(attachRoot, CHAT_PASTE_FOLDER, name);
	try {
		return lstatSync(file).isFile() ? file : null;
	} catch {
		return null;
	}
}

/** The token a send types for one image: Claude Code reads the file at the path. */
export const imageToken = (file: string): string => `[image: ${file}]`;

/** The line a terminal session is typed: the text, then one token per image, all on one line (a newline typed into the terminal would submit). */
export const withImageTokens = (text: string, files: readonly string[]): string => [text, ...files.map(imageToken)].filter(Boolean).join(' ');

const TOKEN_RE = /\s*\[image: \/[^\]\n]*\/chat-paste\/([0-9a-f]{32}\.(?:png|jpg|webp|gif))\]/g;

/** A user row's text without its image tokens, and the stored names the tokens pointed at (in order). */
export function splitImageTokens(text: string): { text: string; names: string[] } {
	const names: string[] = [];
	const rest = text.replace(TOKEN_RE, (_whole, name: string) => {
		names.push(name);
		return '';
	});
	return { text: names.length ? rest.trim() : text, names };
}
