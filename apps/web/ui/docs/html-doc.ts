// The page of an HTML doc, made safe to hand to the sandboxed frame (HtmlDoc.svelte). The page is parsed into an inert document and stripped of
// everything active; the frame then has an empty `sandbox` (no scripts, no same-origin, no forms, no popups, no navigation) and a CSP that
// allows only inline styles and images from this server or data: URIs. Both layers are meant to hold on their own.

import { assetUrl } from './doc-blocks.ts';
import type { AssetSource } from './doc-blocks.ts';

export interface HtmlPageImage {
	src: string;
	alt: string;
}

export const HTML_DROP_TAGS = 'script,iframe,frame,frameset,object,embed,applet,link,meta,base,form,input,button,textarea,select,option,audio,video,source,track,canvas,noscript,template,portal';
export const HTML_DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
export const HTML_ASSET_RE = /^assets\/([A-Za-z0-9][A-Za-z0-9._-]{0,99}\.(?:png|jpe?g|webp))$/i;

export const htmlFrameCsp = (origin: string): string => `default-src 'none'; img-src ${origin} data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;

// No @import, and url(...) only for data: images (everything else would be a request the CSP has to stop).
export const stripImports = (css: string): string => css.replace(/@import[^;]*;?/gi, '').replace(/url\(\s*(?!['"]?data:image\/)[^)]*\)/gi, 'none');

/** -> { html, images }: the page to put in the frame, and its images in document order (for the enlarge gallery). `currentPlan` is the plan the page shows. */
export function sanitizeHtmlPage(source: string, assets: AssetSource | null, currentPlan: string): { html: string; images: HtmlPageImage[] } {
	const images: HtmlPageImage[] = [];
	const page = new DOMParser().parseFromString(source, 'text/html');
	for (const node of page.querySelectorAll(HTML_DROP_TAGS)) node.remove();
	for (const style of page.querySelectorAll('style')) style.textContent = stripImports(style.textContent ?? '');
	for (const node of page.querySelectorAll('*')) {
		for (const attr of [...node.attributes]) {
			const name = attr.name.toLowerCase();
			if (name.startsWith('on') || ['srcdoc', 'srcset', 'action', 'formaction', 'poster', 'background', 'data', 'ping', 'target'].includes(name)) node.removeAttribute(attr.name);
			else if (name === 'style') node.setAttribute('style', stripImports(attr.value));
			else if (name === 'href' || name === 'xlink:href') {
				if (!attr.value.startsWith('#')) node.removeAttribute(attr.name);
			} else if (name === 'src' && node.localName !== 'img') node.removeAttribute(attr.name);
		}
		if (node.localName !== 'img') continue;
		const src = node.getAttribute('src') ?? '';
		const asset = HTML_ASSET_RE.exec(src);
		const assetFile = asset?.[1];
		if (assetFile !== undefined && assets) {
			const url = assetUrl(assets, assetFile, currentPlan);
			node.setAttribute('src', url);
			images.push({ src: url, alt: node.getAttribute('alt') || assetFile });
		} else if (HTML_DATA_IMAGE_RE.test(src)) images.push({ src, alt: node.getAttribute('alt') || 'image' });
		else {
			// Anything else (a URL, another path) is not loaded: the alt text stands in for it.
			node.replaceWith(page.createTextNode(`[image not shown: ${node.getAttribute('alt') || 'no description'}]`));
		}
	}
	const styles = [...page.querySelectorAll('head style')].map((style) => style.outerHTML).join('');
	return { html: `<!doctype html><html><head><meta charset="utf-8">${styles}<style>body{font-family:system-ui,sans-serif;line-height:1.5;color:#1b1f27;background:#fff;margin:0;padding:12px 16px}img{max-width:100%;height:auto}</style></head><body>${page.body.innerHTML}</body></html>`, images };
}
