// The chat-visuals add-on's frames (specs/addons/chat-visuals.md): the scripted frame's address and its messages, and a static frame's page
// and height. Pure, so the tests read them without a page.

import { url } from '../../lib/base.ts';
import { IMAGE_FILE_RE, VISUAL_FILE_RE, type ScriptedTarget, type VisualFenceKind } from '../../chat/chat-content.ts';

/** The scripted frame's address, or null: an .html visual file only through /chat-visual/<plan>/<file>, mermaid only the fixed page. */
export function scriptedFrameSrc(target: ScriptedTarget): string | null {
	if (target.kind === 'mermaid') return url('/chat-visual/mermaid');
	if (!VISUAL_FILE_RE.test(target.file) || IMAGE_FILE_RE.test(target.file) || !target.plan) return null;
	return url(`/chat-visual/${encodeURIComponent(target.plan)}/${encodeURIComponent(target.file)}`);
}

/** The messages between the page and its scripted frames (apps/server/src/addons/chat-visuals/chat-visual.ts FRAME_MESSAGES). */
export const FRAME_MESSAGES = { height: 'chat-visual-height', ready: 'chat-visual-ready', render: 'chat-visual-render' } as const;
export const FRAME_MIN_HEIGHT = 24;
export const FRAME_MAX_HEIGHT = 4000;

/** What a frame's message asks, checked: its content height (clamped), that it is ready for its diagram, or nothing. */
export function frameMessage(data: unknown): { type: 'height'; height: number } | { type: 'ready' } | null {
	if (typeof data !== 'object' || data === null) return null;
	const fields = data as Record<string, unknown>;
	if (fields.type === FRAME_MESSAGES.ready) return { type: 'ready' };
	if (fields.type !== FRAME_MESSAGES.height || typeof fields.height !== 'number' || !Number.isFinite(fields.height)) return null;
	return { type: 'height', height: Math.min(FRAME_MAX_HEIGHT, Math.max(FRAME_MIN_HEIGHT, Math.ceil(fields.height))) };
}

/** A static visual's page source: an SVG fence is drawn scaled to the frame's width; an `html preview` fence is the page as written. */
export const staticVisualSource = (fence: 'svg' | 'html preview', text: string): string => (fence === 'svg' ? `<style>svg{display:block;max-width:100%;height:auto;margin:0 auto}</style>${text}` : text);

/** The name a fence's frame is announced by. */
export const FENCE_TITLES: Readonly<Record<VisualFenceKind, string>> = { svg: 'Drawing', 'html preview': 'HTML preview', mermaid: 'Mermaid diagram' };

const SVG_TAG_RE = /<svg\b[^>]*>/i;
const VIEW_BOX_RE = /\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i;
const SIZE_RE = (name: string) => new RegExp(`\\b${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, 'i');
// The static frame's page has 12px of padding above and below and 16px at each side (html-doc.ts), and the frame a 1px border.
const STATIC_PAD_Y = 24 + 2;
const STATIC_PAD_X = 32 + 2;

/** An SVG's height over its width, from its root tag's viewBox (else its width and height); null when it says neither. */
export function svgAspectRatio(text: string): number | null {
	const tag = SVG_TAG_RE.exec(text)?.[0];
	if (!tag) return null;
	const box = VIEW_BOX_RE.exec(tag);
	const width = Number(box?.[1] ?? SIZE_RE('width').exec(tag)?.[1]);
	const height = Number(box?.[2] ?? SIZE_RE('height').exec(tag)?.[1]);
	return width > 0 && height > 0 ? height / width : null;
}

/** A static frame cannot report its height (it runs no script): an SVG's comes from its shape and the frame's width, anything else is fixed. */
export function staticFrameHeight(frameWidth: number, ratio: number | null, fallback = 260): number {
	if (ratio === null || frameWidth <= STATIC_PAD_X) return fallback;
	return Math.min(FRAME_MAX_HEIGHT, Math.max(FRAME_MIN_HEIGHT * 2, Math.ceil((frameWidth - STATIC_PAD_X) * ratio + STATIC_PAD_Y)));
}
