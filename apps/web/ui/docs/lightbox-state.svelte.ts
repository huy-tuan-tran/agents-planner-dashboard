// The lightbox: what it shows and whether it is open. `openLightbox` is what every image on the page calls (a doc's image, a comment's
// screenshot, a chat image); `openLightboxFrame` shows a chat visual full size, in the same kind of frame the chat drew it in. Lightbox.svelte
// shows either. The element that had the focus gets it back when the lightbox closes.
import type { ScriptedTarget } from '../chat/chat-content.ts';

/** A chat visual: a static page (the chat-visuals add-on's VisualFrame, an empty sandbox) or a scripted one (its ScriptedFrame, scripts only). */
export type LightboxFrame = { kind: 'static'; source: string } | { kind: 'scripted'; target: ScriptedTarget };

class LightboxView {
	open = $state(false);
	src = $state('');
	caption = $state('');
	/** A visual instead of an image; null for an image. */
	frame = $state.raw<LightboxFrame | null>(null);
	/** One click between "fit to window" and the image's own size (scroll inside the dialog). */
	actual = $state(false);
	opener: Element | null = null;
}

export const lightbox = new LightboxView();

function show(caption: string): void {
	lightbox.caption = caption;
	lightbox.actual = false;
	if (!lightbox.open) lightbox.opener = document.activeElement;
	lightbox.open = true;
}

export function openLightbox(src: string, caption: string): void {
	lightbox.src = src;
	lightbox.frame = null;
	show(caption);
}

export function openLightboxFrame(frame: LightboxFrame, caption: string): void {
	lightbox.src = '';
	lightbox.frame = frame;
	show(caption);
}
