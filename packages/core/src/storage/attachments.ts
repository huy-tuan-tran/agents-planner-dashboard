// Image attachments for review items: files under <plan folder>/attachments/<item id>/ (written by
// the CLI or copied there by hand), shown read-only in the sidebar's Review (before / after screenshots).
//
// The only way to reach a file is (plan id, item id, file name), each matched against a strict
// pattern, so a request can never name a path. A file must be a regular file (not a symlink) of an
// allowed image type under the size cap, and its real path must stay inside the attachments folder.

import { constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';
import type { AssetKind, AssetRoots, AttachmentInfo, AttachmentListing, EmbedResult, EmbeddedCopy, ImageLookup } from '../types/docs.ts';
import type { Result } from '../types/results.ts';
import { CHAT_PASTE_FOLDER, CHAT_PASTE_NAME_RE } from './chat-paste.ts';
import { ITEM_ID_RE } from './pending-core.ts';

export const ATTACH_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(png|jpe?g|webp)$/i;
export const ATTACH_MAX_BYTES = 5 * 1024 * 1024;
export const ATTACH_MAX_PER_ITEM = 60;
// Per item (all its images together): a review item can carry many screenshots, not an unbounded amount of disk.
export const ATTACH_MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MIME: Partial<Record<string, string>> = { png: 'image/png', gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

export const attachmentMime = (name: string): string | undefined => MIME[name.slice(name.lastIndexOf('.') + 1).toLowerCase()];

// "before-old-solid-pills.png" -> "before: old solid pills"; "after.png" -> "after".
export function attachmentLabel(name: string): string {
	const base = name.slice(0, name.lastIndexOf('.')).replace(/[-_]+/g, ' ').trim();
	const [, side, rest] = /^(before|after)\b\s*(.*)$/i.exec(base) ?? [];
	return side ? (rest ? `${side.toLowerCase()}: ${rest}` : side.toLowerCase()) : base;
}

// before first, then after, then the rest alphabetically.
const rank = (name: string) => (/^before/i.test(name) ? 0 : /^after/i.test(name) ? 1 : 2);

export function listAttachments(attachRoot: string): AttachmentListing {
	const result: AttachmentListing = {};
	let items: string[] = [];
	try {
		items = readdirSync(attachRoot);
	} catch {
		return result;
	}
	// chat-paste/ holds the images pasted into the chat, not a review item's: it is served by name but never listed.
	for (const itemId of items.filter((name) => ITEM_ID_RE.test(name) && name !== CHAT_PASTE_FOLDER).sort()) {
		const dir = path.join(attachRoot, itemId);
		try {
			if (!lstatSync(dir).isDirectory()) continue;
			const files: AttachmentInfo[] = [];
			for (const name of readdirSync(dir)) {
				if (!ATTACH_FILE_RE.test(name)) continue;
				const info = lstatSync(path.join(dir, name));
				if (info.isFile() && info.size <= ATTACH_MAX_BYTES) files.push({ name, label: attachmentLabel(name), size: info.size });
			}
			files.sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
			if (files.length) result[itemId] = files.slice(0, ATTACH_MAX_PER_ITEM);
		} catch {
			// unreadable folder: skip it
		}
	}
	return result;
}

/** One image inside `folder` of `rootDir`. Both names were validated by the caller. -> { file, type, size } or { status, error }. Never throws. */
function resolveImage(rootDir: string, folder: string, name: string): ImageLookup {
	try {
		const file = path.join(rootDir, folder, name);
		const info = lstatSync(file);
		if (!info.isFile()) return { status: 404, error: 'not found' };
		if (info.size > ATTACH_MAX_BYTES) return { status: 413, error: 'attachment too large' };
		const root = realpathSync(rootDir);
		if (!realpathSync(file).startsWith(`${root}${path.sep}`)) return { status: 404, error: 'not found' };
		return { file, type: attachmentMime(name), size: info.size };
	} catch {
		return { status: 404, error: 'not found' };
	}
}

/** -> { file, type, size } or { status, error }. Never throws. */
export function resolveAttachment(attachRoot: string, itemId: unknown, name: unknown): ImageLookup {
	if (typeof itemId !== 'string' || typeof name !== 'string' || !ITEM_ID_RE.test(itemId)) return { status: 404, error: 'not found' };
	if (!(itemId === CHAT_PASTE_FOLDER ? CHAT_PASTE_NAME_RE : ATTACH_FILE_RE).test(name)) return { status: 404, error: 'not found' };
	return resolveImage(attachRoot, itemId, name);
}

// Images that a doc shows (markdown `![alt](assets/<file>)`): files in <docs folder>/<stem>.assets/. `doc` is a plan's docs folder, `global` the
// global docs folder. Reached only by (kind, stem, file name), each matched against a strict pattern.
export const DOC_STEM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
export const ASSET_MAX_PER_DOC = 60;
export const ASSET_KINDS: Record<AssetKind, RegExp> = { doc: DOC_STEM_RE, global: DOC_STEM_RE };
export const isAssetKind = (value: unknown): value is AssetKind => typeof value === 'string' && Object.hasOwn(ASSET_KINDS, value);
export const assetsFolder = (stem: string): string => `${stem}.assets`;

export function resolveAsset(roots: AssetRoots, kind: unknown, stem: unknown, name: unknown): ImageLookup {
	if (!isAssetKind(kind) || typeof stem !== 'string' || typeof name !== 'string') return { status: 404, error: 'not found' };
	const root = roots[kind];
	if (!ASSET_KINDS[kind].test(stem) || !ATTACH_FILE_RE.test(name) || !root) return { status: 404, error: 'not found' };
	return resolveImage(root, assetsFolder(stem), name);
}

/** Why `file` cannot be attached, or null. Shared by the CLIs. */
export function attachProblem(file: string): string | null {
	const name = path.basename(file);
	let size = -1;
	try {
		size = lstatSync(file).isFile() ? lstatSync(file).size : -1;
	} catch {
		// missing
	}
	return size < 0 || !ATTACH_FILE_RE.test(name) || size > ATTACH_MAX_BYTES ? `cannot attach "${file}": it must be an existing png/jpg/webp file named with letters, digits, . _ - (max 100 chars), at most ${ATTACH_MAX_BYTES / 1024 / 1024} MB` : null;
}

/**
 * Copies image files into <dir>/<stem>.assets/ (never replacing one). Everything is checked before anything is
 * copied. -> { ok: true, names } or { ok: false, error }
 */
export function copyAssets({ dir, stem, files }: { dir: string; stem: string; files: readonly string[] }): Result<{ names: string[] }> {
	const names = files.map((file) => path.basename(file));
	for (const file of files) {
		const problem = attachProblem(file);
		if (problem) return { ok: false, error: problem };
	}
	if (new Set(names).size !== names.length) return { ok: false, error: 'two attachments have the same file name' };
	const target = path.join(dir, assetsFolder(stem));
	const have = existsSync(target) ? readdirSync(target).filter((name) => ATTACH_FILE_RE.test(name)) : [];
	if (have.length + names.length > ASSET_MAX_PER_DOC) return { ok: false, error: `too many images (max ${ASSET_MAX_PER_DOC} per document)` };
	const clash = names.find((name) => have.includes(name));
	if (clash) return { ok: false, error: `${assetsFolder(stem)}/${clash} already exists (rename the new file)` };
	mkdirSync(target, { recursive: true });
	for (const file of files) copyFileSync(file, path.join(target, path.basename(file)), fsConstants.COPYFILE_EXCL);
	return { ok: true, names };
}

/**
 * Adds and removes image files of one folder (an item's attachments/<id>/ or a report's .assets) in one go, with
 * the same limits as `add`: everything is checked first and nothing changes unless all of it is fine.
 * A name may be removed and added again in the same call (replacing an image).
 * -> { ok: true, added, removed } or { ok: false, error }
 */
export function changeImages({ folder, add = [], remove = [], maxCount = ATTACH_MAX_PER_ITEM, maxTotal = ATTACH_MAX_TOTAL_BYTES }: { folder: string; add?: string[]; remove?: string[]; maxCount?: number; maxTotal?: number }): Result<{ added: string[]; removed: string[] }> {
	const existing = new Map<string, number>();
	try {
		for (const name of readdirSync(folder)) {
			if (!ATTACH_FILE_RE.test(name)) continue;
			const info = lstatSync(path.join(folder, name));
			if (info.isFile()) existing.set(name, info.size);
		}
	} catch {
		// no folder yet
	}
	for (const name of remove) {
		if (!ATTACH_FILE_RE.test(name) || name !== path.basename(name)) return { ok: false, error: `"${name}" is not a valid attachment name` };
		if (!existing.has(name)) return { ok: false, error: `there is no attachment named "${name}" to detach` };
	}
	const addNames = add.map((file) => path.basename(file));
	for (const file of add) {
		const problem = attachProblem(file);
		if (problem) return { ok: false, error: problem };
	}
	if (new Set(addNames).size !== addNames.length) return { ok: false, error: 'two attachments have the same file name' };
	const kept = new Map([...existing].filter(([name]) => !remove.includes(name)));
	const clash = addNames.find((name) => kept.has(name));
	if (clash) return { ok: false, error: `an attachment named "${clash}" already exists (detach it first, or rename the new file)` };
	if (kept.size + addNames.length > maxCount) return { ok: false, error: `too many attachments (max ${maxCount})` };
	const total = [...kept.values()].reduce((sum, size) => sum + size, 0) + add.reduce((sum, file) => sum + lstatSync(file).size, 0);
	if (total > maxTotal) return { ok: false, error: `the attachments would add up to ${(total / 1024 / 1024).toFixed(1)} MB: the limit is ${maxTotal / 1024 / 1024} MB` };
	for (const name of remove) unlinkSync(path.join(folder, name));
	if (add.length) mkdirSync(folder, { recursive: true });
	for (const file of add) copyFileSync(file, path.join(folder, path.basename(file)), fsConstants.COPYFILE_EXCL);
	return { ok: true, added: addNames, removed: remove };
}

export const embedLine = (name: string): string => `![${attachmentLabel(name)}](assets/${name})`;

// --- images written straight into a review item's body ------------------------------------------------------------
//
// A body line `![caption](<path>.png)` (the image alone on its line, outside a code fence) names a local file: absolute, or relative to
// `baseDir` (the body file's folder, or the current directory for --body). It is copied into the item's attachments/<item id>/ folder and the
// line is rewritten to `![caption](attachments/<name>)`, the form the page renders. A line that already says attachments/<name> must name a file
// that is in that folder. Nothing is copied here: the caller copies `copies` once every check passed and the item exists.

const IMAGE_LINE_RE = /^(\s*)!\[([^\]]{0,200})\]\(([^)]+?)\)\s*$/;
const INLINE_FORM_RE = /^attachments\/([A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:png|jpe?g|webp))$/i;

const safeName = (file: string) => {
	const base = path.basename(file).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '');
	const dot = base.lastIndexOf('.');
	const stem = (dot > 0 ? base.slice(0, dot) : base).slice(0, 90) || 'image';
	return `${stem}${dot > 0 ? base.slice(dot) : ''}`;
};

// Why a body image file cannot be embedded, or null. The name is not checked: it is made safe when the file is copied (safeName).
const embedProblem = (file: string) => {
	let info: Stats | null = null;
	try {
		info = lstatSync(file);
	} catch {
		// missing
	}
	if (!info?.isFile() || !/\.(png|jpe?g|webp)$/i.test(file) || info.size > ATTACH_MAX_BYTES) return `cannot embed "${file}": it must be an existing png/jpg/webp file of at most ${ATTACH_MAX_BYTES / 1024 / 1024} MB`;
	return null;
};

const sameBytes = (a: string, b: string) => {
	try {
		return readFileSync(a).equals(readFileSync(b));
	} catch {
		return false;
	}
};

/**
 * -> { ok: true, body, copies: [{ from, name }], referenced: [names] } or { ok: false, error }
 *   folder  the item's attachments folder (may not exist yet); files already there are reused when the bytes are the same
 */
export function embedLocalImages({ body, baseDir, folder }: { body: string; baseDir: string; folder: string }): EmbedResult {
	const lines = String(body).split('\n');
	const have = new Set<string>();
	try {
		for (const name of readdirSync(folder)) if (ATTACH_FILE_RE.test(name)) have.add(name);
	} catch {
		// no folder yet
	}
	const copies: EmbeddedCopy[] = [];
	const newSizes = new Map<string, number>();
	const referenced = new Set<string>();
	const problems: string[] = [];
	let fence = '';
	const out = lines.map((line, index) => {
		const marker = /^\s*(```|~~~)/.exec(line)?.[1];
		if (marker) fence = fence === marker ? '' : fence || marker;
		if (fence || marker) return line;
		const match = IMAGE_LINE_RE.exec(line);
		if (!match) return line;
		const [, indent = '', alt = '', rawTarget = ''] = match;
		const target = rawTarget.trim().replace(/^<(.*)>$/, '$1');
		const at = `line ${index + 1}`;
		const inline = INLINE_FORM_RE.exec(target)?.[1];
		if (inline) {
			if (!have.has(inline) && !copies.some((copy) => copy.name === inline)) problems.push(`${at}: ${target} is not in this item's attachments (write the image's file path instead: ![${alt}](/path/to/${inline}))`);
			referenced.add(inline);
			return line;
		}
		if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^file:/i.test(target)) return line; // http:, data:, ...: not a local file, stays text
		const file = path.resolve(baseDir, target.replace(/^file:\/\//i, ''));
		const problem = embedProblem(file);
		if (problem) {
			problems.push(`${at}: ${problem}`);
			return line;
		}
		const size = lstatSync(file).size;
		let name = safeName(file);
		const reuse = copies.find((copy) => copy.from === file) ?? null;
		if (reuse) name = reuse.name;
		else if (have.has(name) && sameBytes(file, path.join(folder, name))) {
			// the same image was embedded before (an edit that repeats the body): keep the copy that is there
		} else {
			const dot = name.lastIndexOf('.');
			let candidate = name;
			for (let n = 2; have.has(candidate) || copies.some((copy) => copy.name === candidate); n += 1) candidate = `${name.slice(0, dot)}-${n}${name.slice(dot)}`;
			name = candidate;
			copies.push({ from: file, name });
			newSizes.set(name, size);
		}
		referenced.add(name);
		return `${indent}![${alt.trim() || attachmentLabel(name)}](attachments/${name})`;
	});
	if (problems.length) return { ok: false, error: `images in the body:\n${problems.map((problem) => `  ${problem}`).join('\n')}` };
	// The limits count what the item will hold after the edit: the images the body references (an edit prunes the rest), kept or new.
	const total = [...referenced].reduce((sum, name) => sum + (have.has(name) ? lstatSync(path.join(folder, name)).size : (newSizes.get(name) ?? 0)), 0);
	if (referenced.size > ATTACH_MAX_PER_ITEM) return { ok: false, error: `too many images (max ${ATTACH_MAX_PER_ITEM} per item)` };
	if (total > ATTACH_MAX_TOTAL_BYTES) return { ok: false, error: `the images add up to ${(total / 1024 / 1024).toFixed(1)} MB: the limit is ${ATTACH_MAX_TOTAL_BYTES / 1024 / 1024} MB per item` };
	return { ok: true, body: out.join('\n'), copies, referenced: [...referenced] };
}

/**
 * The names of the card's own `![..](attachments/<name>)` pictures that `oldBody` shows and `newBody` no longer does: an edit replaces a whole body, so a
 * body written without them would lose the pictures (pruneUnreferenced). The edit core refuses such an edit unless the caller said to drop them.
 */
export function droppedImages(oldBody: string, newBody: string): string[] {
	const names = (body: string) => new Set([...String(body).matchAll(/!\[[^\]]{0,200}\]\(\s*<?attachments\/([A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:png|jpe?g|webp))>?\s*\)/gi)].map((match) => match[1] ?? ''));
	const kept = names(newBody);
	return [...names(oldBody)].filter((name) => !kept.has(name));
}

/** Copies what embedLocalImages decided to copy (never over an existing file). */
export function copyEmbedded({ folder, copies }: { folder: string; copies: readonly EmbeddedCopy[] }): void {
	if (copies.length) mkdirSync(folder, { recursive: true });
	for (const { from, name } of copies) copyFileSync(from, path.join(folder, name), fsConstants.COPYFILE_EXCL);
}

/** Removes the images of an item's folder that its body no longer shows. -> the names removed */
export function pruneUnreferenced({ folder, referenced }: { folder: string; referenced: readonly string[] }): string[] {
	const removed: string[] = [];
	try {
		for (const name of readdirSync(folder)) {
			if (!ATTACH_FILE_RE.test(name) || referenced.includes(name) || !lstatSync(path.join(folder, name)).isFile()) continue;
			unlinkSync(path.join(folder, name));
			removed.push(name);
		}
	} catch {
		// no folder: nothing to prune
	}
	return removed;
}
