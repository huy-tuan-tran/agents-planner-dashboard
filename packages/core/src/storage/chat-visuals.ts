// The files a chat reply shows with a `::visual{file="..."}` line: images and HTML pages in the chat-visuals/ folder of the session's owner, a
// root plan (plans/<id>/chat-visuals/) or a project (projects/<id>/chat-visuals/). An agent copies them in with apps/cli/chat-visual.ts add;
// the server serves them only by (page, file name), each name matched against a strict pattern, a regular file under its size cap whose real
// path stays inside the folder (apps/server/src/routes/chat-visual.ts).

import { constants as fsConstants, copyFileSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Result } from '../types/results.ts';

export const CHAT_VISUALS_FOLDER = 'chat-visuals';
export const CHAT_VISUAL_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(html|png|jpe?g|webp|gif)$/i;
export const CHAT_VISUAL_HTML_MAX_BYTES = 512 * 1024;
export const CHAT_VISUAL_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** One `add` copies at most this many files: a reply shows at most this many visuals. */
export const CHAT_VISUALS_PER_ADD = 8;

const TYPES: Readonly<Record<string, string>> = { html: 'text/html; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export type ChatVisualKind = 'image' | 'html';

/** What a visual file is by its name, or null when the name is not one the folder may hold. */
export function chatVisualKind(name: string): ChatVisualKind | null {
	if (!CHAT_VISUAL_FILE_RE.test(name)) return null;
	return /\.html$/i.test(name) ? 'html' : 'image';
}

export const chatVisualMaxBytes = (kind: ChatVisualKind): number => (kind === 'html' ? CHAT_VISUAL_HTML_MAX_BYTES : CHAT_VISUAL_IMAGE_MAX_BYTES);

/** The content type a visual file is served with, by its extension. */
export const chatVisualType = (name: string): string => TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';

/** The chat-visuals/ folder of an owner whose folder is `ownerRoot`: a root plan's plans/<id>/, or a project's projects/<id>/. */
export const chatVisualsDir = (ownerRoot: string): string => path.join(ownerRoot, CHAT_VISUALS_FOLDER);

export type ChatVisualLookup = { file: string; size: number; type: string } | { status: number; error: string };

/** One file of the folder by a name of the expected kind: a regular file under its cap, really inside the folder. Never throws. */
export function resolveChatVisual(dir: string, name: unknown, kind: ChatVisualKind): ChatVisualLookup {
	if (typeof name !== 'string' || chatVisualKind(name) !== kind) return { status: 404, error: 'not found' };
	try {
		const file = path.join(dir, name);
		const info = lstatSync(file);
		if (!info.isFile()) return { status: 404, error: 'not found' };
		if (info.size > chatVisualMaxBytes(kind)) return { status: 413, error: 'file too large' };
		if (!realpathSync(file).startsWith(`${realpathSync(dir)}${path.sep}`)) return { status: 404, error: 'not found' };
		return { file, size: info.size, type: chatVisualType(name) };
	} catch {
		return { status: 404, error: 'not found' };
	}
}

/** Why `file` cannot be a chat visual, or null. */
export function chatVisualProblem(file: string): string | null {
	const name = path.basename(file);
	const kind = chatVisualKind(name);
	if (!kind) return `cannot add "${file}": a visual is an .html, .png, .jpg, .jpeg, .webp or .gif file named with letters, digits, . _ - (at most 100 characters, starting with a letter or digit)`;
	let size = -1;
	try {
		const info = lstatSync(file);
		size = info.isFile() ? info.size : -1;
	} catch {
		// missing
	}
	if (size < 0) return `cannot add "${file}": it is not an existing file`;
	const max = chatVisualMaxBytes(kind);
	if (size > max) return `cannot add "${file}": ${kind === 'html' ? 'an HTML visual' : 'an image'} can be at most ${max >= 1024 * 1024 ? `${max / 1024 / 1024} MB` : `${max / 1024} KB`}`;
	return null;
}

/**
 * Copies files into an owner's chat-visuals/ folder, never replacing one. Everything is checked before anything is copied.
 * -> { ok: true, names } or { ok: false, error }
 */
export function addChatVisuals(dir: string, files: readonly string[]): Result<{ names: string[] }> {
	if (files.length === 0) return { ok: false, error: 'name at least one file to add' };
	if (files.length > CHAT_VISUALS_PER_ADD) return { ok: false, error: `at most ${CHAT_VISUALS_PER_ADD} files per add: a reply shows at most ${CHAT_VISUALS_PER_ADD} visuals` };
	for (const file of files) {
		const problem = chatVisualProblem(file);
		if (problem) return { ok: false, error: problem };
	}
	const names = files.map((file) => path.basename(file));
	if (new Set(names).size !== names.length) return { ok: false, error: 'two files have the same name' };
	for (const name of names) {
		try {
			lstatSync(path.join(dir, name));
			return { ok: false, error: `${CHAT_VISUALS_FOLDER}/${name} already exists: a reply may show it, so rename the new file` };
		} catch {
			// free
		}
	}
	mkdirSync(dir, { recursive: true });
	for (const file of files) copyFileSync(file, path.join(dir, path.basename(file)), fsConstants.COPYFILE_EXCL);
	return { ok: true, names };
}
