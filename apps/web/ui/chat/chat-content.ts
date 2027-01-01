// What a chat reply shows besides markdown: its visual files (`::visual{file="x.png" title="..."}` on a line of its own, from the root plan's
// chat-visuals/ folder: an image, or an HTML page in a frame), its visual fences (svg, `html preview`, mermaid), and the images of a prompt or a
// tool result. Pure: the components draw the parts this returns, and every image address they use comes from here, checked. The visuals are
// the chat-visuals add-on (specs/addons/chat-visuals.md), which draws them through the page's registry; with it off a reply is all markdown:
// a `::visual` line stays a line of text and a visual fence a code block.

import type { ChatImage } from '../lib/types.ts';
import { url } from '../lib/base.ts';
import { pageAddonOn } from '../lib/addon-switch.ts';
import { plural } from '@agent-planner/core/domain/plural.ts';

/** A reply shows at most this many visuals (files and fences together); the rest are a one-line note. */
export const MAX_VISUALS_PER_REPLY = 8;

// The same pattern as packages/core/src/storage/chat-visuals.ts (that module reads the disk, so the page keeps its own copy; a test compares them).
export const VISUAL_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(html|png|jpe?g|webp|gif)$/i;
export const IMAGE_FILE_RE = /\.(png|jpe?g|webp|gif)$/i;
const VISUAL_LINE_RE = /^\s*::visual\{([^}\n]*)\}\s*$/;
const VISUAL_ATTRIBUTE_RE = /([A-Za-z]+)="([^"]*)"/g;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})\s*(.*?)\s*$/;
const TITLE_MAX = 200;

export type VisualFenceKind = 'svg' | 'html preview' | 'mermaid';

export type ReplyPart =
	| { kind: 'markdown'; text: string }
	| { kind: 'visual-file'; file: string; title: string; type: 'image' | 'html' }
	| { kind: 'visual-fence'; fence: VisualFenceKind; text: string }
	| { kind: 'visuals-skipped'; count: number };

/** A visual of a reply: what the chat-visuals add-on draws in place. */
export type VisualReplyPart = Extract<ReplyPart, { kind: 'visual-file' | 'visual-fence' }>;

/** The fences that draw instead of showing their text, by their exact info string. */
function visualFence(info: string): VisualFenceKind | null {
	const normalized = info.trim().toLowerCase().replace(/\s+/g, ' ');
	return normalized === 'svg' || normalized === 'html preview' || normalized === 'mermaid' ? normalized : null;
}

/** A `::visual{...}` line's file and title, or null when the line is not one or names no allowed file. */
export function parseVisualLine(line: string): { file: string; title: string; type: 'image' | 'html' } | null {
	const body = VISUAL_LINE_RE.exec(line)?.[1];
	if (body === undefined) return null;
	const attributes = new Map<string, string>();
	for (const [, name = '', value = ''] of body.matchAll(VISUAL_ATTRIBUTE_RE)) attributes.set(name, value);
	const file = attributes.get('file') ?? '';
	if (!VISUAL_FILE_RE.test(file)) return null;
	return { file, title: (attributes.get('title') ?? '').trim().slice(0, TITLE_MAX), type: IMAGE_FILE_RE.test(file) ? 'image' : 'html' };
}

/**
 * A reply cut into its parts, in order. Markdown text stays together between visuals; a fence that is not a visual fence stays markdown (and a
 * `::visual` line inside any fence is code, not a visual). A fence left open runs to the end of the reply, as the markdown parser reads it.
 */
export function replyParts(text: string): ReplyPart[] {
	const visualsOn = pageAddonOn('chat-visuals');
	const parts: ReplyPart[] = [];
	const lines = text.split('\n');
	let markdown: string[] = [];
	let visuals = 0;
	let skipped = 0;
	const flushMarkdown = () => {
		if (markdown.some((line) => line.trim() !== '')) parts.push({ kind: 'markdown', text: markdown.join('\n') });
		markdown = [];
	};
	const addVisual = (part: ReplyPart) => {
		if (visuals >= MAX_VISUALS_PER_REPLY) {
			skipped += 1;
			return;
		}
		visuals += 1;
		flushMarkdown();
		parts.push(part);
	};
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? '';
		const fence = FENCE_OPEN_RE.exec(line);
		if (fence) {
			const [, marks = '', info = ''] = fence;
			const closer = new RegExp(`^ {0,3}${marks.charAt(0) === '`' ? '`' : '~'}{${marks.length},}\\s*$`);
			let end = index + 1;
			while (end < lines.length && !closer.test(lines[end] ?? '')) end += 1;
			const kind = visualFence(info);
			if (kind && visualsOn) addVisual({ kind: 'visual-fence', fence: kind, text: lines.slice(index + 1, end).join('\n') });
			// With the add-on off a visual fence is code: its info string cut to its first word, which the markdown parser reads as the language.
			else if (kind) markdown.push(`${marks}${kind.split(' ')[0]}`, ...lines.slice(index + 1, end + 1));
			else markdown.push(...lines.slice(index, end + 1));
			index = end;
			continue;
		}
		const visual = visualsOn ? parseVisualLine(line) : null;
		if (visual) addVisual({ kind: 'visual-file', ...visual });
		else markdown.push(line);
	}
	flushMarkdown();
	if (skipped) parts.push({ kind: 'visuals-skipped', count: skipped });
	return parts;
}

export const visualsSkippedText = (count: number): string => `(${plural(count, 'more visual')} not shown: a reply shows at most ${MAX_VISUALS_PER_REPLY})`;

// --- image addresses ----------------------------------------------------------------------------------------------------

const DATA_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const PASTED_NAME_RE = /^[0-9a-f]{32}\.(png|jpg|webp|gif)$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** What an image the chat draws comes from: an image block of a row (its bytes), or a visual file of the plan. */
export type ChatImageSource = { kind: 'block'; image: ChatImage } | { kind: 'file'; plan: string; file: string } | { kind: 'pasted'; page: string; name: string };

/**
 * The address an image of the chat loads from, or null when there is nothing safe to load: a data: URL only for a png, jpeg, webp or gif whose
 * bytes are base64, and a file only through /api/chat-images/<plan>/<file> with a plain image name. Nothing else ever reaches an `src`.
 */
export function chatImageSrc(source: ChatImageSource): string | null {
	if (source.kind === 'block') {
		const bytes = imageBytes(source.image);
		return bytes ? `data:${bytes.mediaType};base64,${bytes.data}` : null;
	}
	// An image the user pasted into a terminal session's chat: the attachments route, only a stored name (<32 hex>.<ext>) under chat-paste/.
	if (source.kind === 'pasted') return PASTED_NAME_RE.test(source.name) && source.page ? url(`/api/attachments/${encodeURIComponent(source.page)}/chat-paste/${source.name}`) : null;
	if (!VISUAL_FILE_RE.test(source.file) || !IMAGE_FILE_RE.test(source.file) || !source.plan) return null;
	return url(`/api/chat-images/${encodeURIComponent(source.plan)}/${encodeURIComponent(source.file)}`);
}

/** An image block's bytes when they may become a data: URL: a png, jpeg, webp or gif, in base64. */
function imageBytes(image: ChatImage): { mediaType: string; data: string } | null {
	const { mediaType, data } = image;
	return data !== undefined && DATA_IMAGE_TYPES.includes(mediaType) && BASE64_RE.test(data) ? { mediaType, data } : null;
}

export interface ImageSize {
	width: number;
	height: number;
}

/**
 * The width and height in pixels of an image whose bytes are in the reply, read from its header, so the page can give the image its size
 * before drawing it. null for a file image (its bytes are not here), and for a header that is truncated, malformed or of another type than
 * the block says.
 */
export function chatImageSize(source: ChatImageSource): ImageSize | null {
	if (source.kind !== 'block') return null;
	const bytes = imageBytes(source.image);
	if (!bytes) return null;
	const read = (offset: number, length: number) => base64Slice(bytes.data, offset, length);
	const size = HEADER_READERS[bytes.mediaType]?.(read) ?? null;
	return size && size.width > 0 && size.height > 0 ? size : null;
}

type ByteReader = (offset: number, length: number) => Uint8Array | null;

/** `length` bytes from `offset` of base64 data, decoding only the four-character groups that hold them; null past the end or on bad data. */
function base64Slice(data: string, offset: number, length: number): Uint8Array | null {
	const firstGroup = Math.floor(offset / 3);
	const groupEnd = Math.ceil((offset + length) / 3);
	let decoded: string;
	try {
		decoded = atob(data.slice(firstGroup * 4, groupEnd * 4));
	} catch {
		return null;
	}
	const skip = offset - firstGroup * 3;
	if (decoded.length < skip + length) return null;
	return Uint8Array.from(decoded.slice(skip, skip + length), (char) => char.charCodeAt(0));
}

const ascii = (bytes: Uint8Array, start: number, end: number): string => String.fromCharCode(...bytes.subarray(start, end));
const bigEndian16 = (bytes: Uint8Array, at: number): number => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const bigEndian32 = (bytes: Uint8Array, at: number): number => bigEndian16(bytes, at) * 0x10000 + bigEndian16(bytes, at + 2);
const littleEndian16 = (bytes: Uint8Array, at: number): number => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
const littleEndian24 = (bytes: Uint8Array, at: number): number => littleEndian16(bytes, at) | ((bytes[at + 2] ?? 0) << 16);

const PNG_SIGNATURE = '\x89PNG\r\n\x1a\n';
// The JPEG markers that start a frame (SOF0-SOF15 but DHT, JPG and DAC), whose header holds the image's height and width.
const JPEG_FRAME_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const JPEG_MAX_SEGMENTS = 512;

const HEADER_READERS: Readonly<Record<string, (read: ByteReader) => ImageSize | null>> = {
	'image/png': (read) => {
		const header = read(0, 24);
		if (!header || ascii(header, 0, 8) !== PNG_SIGNATURE || ascii(header, 12, 16) !== 'IHDR') return null;
		return { width: bigEndian32(header, 16), height: bigEndian32(header, 20) };
	},
	'image/gif': (read) => {
		const header = read(0, 10);
		if (!header || !['GIF87a', 'GIF89a'].includes(ascii(header, 0, 6))) return null;
		return { width: littleEndian16(header, 6), height: littleEndian16(header, 8) };
	},
	'image/webp': (read) => {
		const header = read(0, 16);
		if (!header || ascii(header, 0, 4) !== 'RIFF' || ascii(header, 8, 12) !== 'WEBP') return null;
		const chunk = ascii(header, 12, 16);
		// The first chunk's payload starts at byte 20. Lossy: a key frame's start code, then 14-bit width and height. Lossless: a 0x2f
		// signature, then width - 1 and height - 1 in 14 bits each. Extended: four bytes of flags, then the canvas width - 1 and height - 1
		// in 24 bits each.
		if (chunk === 'VP8 ') {
			const frame = read(20, 10);
			if (!frame || frame[3] !== 0x9d || frame[4] !== 0x01 || frame[5] !== 0x2a) return null;
			return { width: littleEndian16(frame, 6) & 0x3fff, height: littleEndian16(frame, 8) & 0x3fff };
		}
		if (chunk === 'VP8L') {
			const frame = read(20, 5);
			if (!frame || frame[0] !== 0x2f) return null;
			const bits = littleEndian24(frame, 1) + (frame[4] ?? 0) * 0x1000000;
			return { width: (bits % 0x4000) + 1, height: (Math.floor(bits / 0x4000) % 0x4000) + 1 };
		}
		if (chunk === 'VP8X') {
			const canvas = read(24, 6);
			return canvas ? { width: littleEndian24(canvas, 0) + 1, height: littleEndian24(canvas, 3) + 1 } : null;
		}
		return null;
	},
	'image/jpeg': (read) => {
		const start = read(0, 2);
		if (!start || start[0] !== 0xff || start[1] !== 0xd8) return null;
		let offset = 2;
		for (let segment = 0; segment < JPEG_MAX_SEGMENTS; segment += 1) {
			const marker = read(offset, 4);
			if (!marker || marker[0] !== 0xff) return null;
			const code = marker[1] ?? 0;
			if (code === 0xff) {
				offset += 1;
				continue;
			}
			if (code === 0x01 || (code >= 0xd0 && code <= 0xd7)) {
				offset += 2;
				continue;
			}
			if (code === 0xd9 || code === 0xda) return null;
			const segmentLength = bigEndian16(marker, 2);
			if (segmentLength < 2) return null;
			if (JPEG_FRAME_MARKERS.has(code)) {
				const frame = read(offset + 5, 4);
				return frame ? { width: bigEndian16(frame, 2), height: bigEndian16(frame, 0) } : null;
			}
			offset += 2 + segmentLength;
		}
		return null;
	},
};

/** What a scripted frame of the chat-visuals add-on shows: an HTML visual file of the plan, or one mermaid diagram (the lightbox names it). */
export type ScriptedTarget = { kind: 'file'; plan: string; file: string } | { kind: 'mermaid'; text: string };
