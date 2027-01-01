// Screenshots on comments. The browser uploads each image first (POST /api/comment-images, raw bytes, checked by
// content sniffing, not by what the client claims) and gets an upload id; the comment then names the ids it wants.
// Claiming moves them to <plan>/comment-images/<comment id>/<n>.<ext>, where a strict read-only route serves them.
// Unclaimed uploads expire. Names are generated here, never taken from a request.

import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { ImageLookup } from '@agent-planner/core/types/docs.ts';
import type { HttpError } from '@agent-planner/core/types/results.ts';

export const IMAGE_TYPES: Readonly<Record<string, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MIME_OF: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
export const COMMENT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const COMMENT_IMAGES_MAX = 4;
export const UPLOADS_MAX = 24;
export const UPLOAD_TTL_MS = 60 * 60 * 1000;
export const UPLOAD_ID_RE = /^u_[a-z0-9]{16}$/;
export const COMMENT_ID_RE = /^c_[a-z0-9]{6,24}$/;
export const COMMENT_IMAGE_FILE_RE = /^[1-9][0-9]?\.(png|jpg|webp)$/;
const UPLOAD_FILE_RE = /^(u_[a-z0-9]{16})\.(png|jpg|webp)$/;
const UPLOADS = '_uploads';

/** The type the bytes really are ('image/png' | 'image/jpeg' | 'image/webp'), or null. */
export function sniffImage(buffer: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
	if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
	if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
	if (buffer.length >= 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
	return null;
}

/** Stores one upload. -> { id } or { status, error } */
export function saveUpload(dir: string, buffer: Buffer, type: string): { id: string } | HttpError {
	const ext = IMAGE_TYPES[type];
	if (!ext || sniffImage(buffer) !== type) return { status: 415, error: 'not a png, jpeg or webp image' };
	if (buffer.length === 0 || buffer.length > COMMENT_IMAGE_MAX_BYTES) return { status: 413, error: `an image must be 1 byte to ${COMMENT_IMAGE_MAX_BYTES / 1024 / 1024} MB` };
	const folder = path.join(dir, UPLOADS);
	mkdirSync(folder, { recursive: true });
	const now = Date.now();
	let live = 0;
	for (const name of readdirSync(folder)) {
		if (!UPLOAD_FILE_RE.test(name)) continue;
		try {
			if (now - statSync(path.join(folder, name)).mtimeMs > UPLOAD_TTL_MS) rmSync(path.join(folder, name), { force: true });
			else live += 1;
		} catch {
			// gone already
		}
	}
	if (live >= UPLOADS_MAX) return { status: 429, error: 'too many unattached images: send or discard the comments you are writing first' };
	const id = `u_${randomBytes(8).toString('hex')}`;
	const fd = openSync(path.join(folder, `${id}.${ext}`), 'wx', 0o600);
	try {
		writeSync(fd, buffer);
	} finally {
		closeSync(fd);
	}
	return { id };
}

/** Moves the named uploads to <dir>/<commentId>/<n>.<ext>. All are checked first. -> { names } or { status, error } */
export function claimUploads(dir: string, uploadIds: unknown, commentId: string, { startAt = 1 }: { startAt?: number } = {}): { names: string[] } | HttpError {
	if (!COMMENT_ID_RE.test(commentId)) return { status: 400, error: 'invalid comment id' };
	if (!Array.isArray(uploadIds) || uploadIds.length > COMMENT_IMAGES_MAX) return { status: 400, error: `at most ${COMMENT_IMAGES_MAX} images per comment` };
	const requested: unknown[] = uploadIds;
	const sources: string[] = [];
	let available: string[] = [];
	try {
		available = readdirSync(path.join(dir, UPLOADS));
	} catch {
		// nothing uploaded yet
	}
	for (const id of requested) {
		if (typeof id !== 'string' || !UPLOAD_ID_RE.test(id)) return { status: 400, error: 'invalid image id' };
		const found = available.find((name) => name.startsWith(`${id}.`) && UPLOAD_FILE_RE.test(name));
		if (!found || !lstatSync(path.join(dir, UPLOADS, found)).isFile() || sources.includes(found)) return { status: 400, error: 'an image was not uploaded (or already used)' };
		sources.push(found);
	}
	if (sources.length === 0) return { names: [] };
	const folder = path.join(dir, commentId);
	mkdirSync(folder, { recursive: true });
	const moves = sources.map((found, index) => ({ found, name: `${startAt + index}.${found.split('.').pop()}` }));
	for (const { found, name } of moves) renameSync(path.join(dir, UPLOADS, found), path.join(folder, name));
	return { names: moves.map((move) => move.name) };
}

/** One stored image by (comment id, file name), or { status, error }. Never throws. */
export function resolveCommentImage(dir: string, commentId: unknown, name: unknown): ImageLookup {
	if (typeof commentId !== 'string' || typeof name !== 'string' || !COMMENT_ID_RE.test(commentId) || !COMMENT_IMAGE_FILE_RE.test(name)) return { status: 404, error: 'not found' };
	try {
		const file = path.join(dir, commentId, name);
		const info = lstatSync(file);
		if (!info.isFile()) return { status: 404, error: 'not found' };
		if (!realpathSync(file).startsWith(`${realpathSync(dir)}${path.sep}`)) return { status: 404, error: 'not found' };
		return { file, type: MIME_OF[name.split('.').pop() ?? ''], size: info.size };
	} catch {
		return { status: 404, error: 'not found' };
	}
}

/** The next free number for a screenshot of this comment (edits can add to existing ones). */
export function nextImageNumber(dir: string, commentId: string): number {
	try {
		return Math.max(0, ...readdirSync(path.join(dir, commentId)).filter((name) => COMMENT_IMAGE_FILE_RE.test(name)).map((name) => Number.parseInt(name, 10))) + 1;
	} catch {
		return 1;
	}
}

/** Deletes the named screenshots of a comment (validated names only). */
export function removeCommentImages(dir: string, commentId: string, names: readonly string[]): void {
	if (!COMMENT_ID_RE.test(commentId)) return;
	for (const name of names) if (COMMENT_IMAGE_FILE_RE.test(name)) rmSync(path.join(dir, commentId, name), { force: true });
}

export const commentImagesDir = (planRoot: string): string => path.join(planRoot, 'comment-images');
