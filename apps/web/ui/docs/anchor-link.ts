// An in-card link (`#code-<plan>-<task>`, a summary card's Proof cell): a click scrolls the page to the heading that carries that anchor and highlights it
// for a moment. It never changes the address, so the page's hash router (which would close the detail page on a hash it does not know) never sees it.

import { isCodeAnchor } from '@agent-planner/core/domain/summary-links.ts';

const FLASH_CLASS = 'anchor-flash';
const FLASH_MS = 1600;

/** The element id of a heading's anchor: prefixed, so no anchor in a document can take the id of an element of the page. */
export const anchorElementId = (anchor: string): string => `anchor-${anchor}`;

/** The anchor a link target names, or null when it is not a code anchor. */
export const anchorOf = (href: string | undefined): string | null => (href?.startsWith('#') && isCodeAnchor(href.slice(1)) ? href.slice(1) : null);

/** Follows an anchor link: true when it was one (the browser's own navigation is cancelled), false for any other link. */
export function followAnchor(event: Event, href: string | undefined): boolean {
	const anchor = anchorOf(href);
	if (anchor === null) return false;
	event.preventDefault();
	const target = document.getElementById(anchorElementId(anchor));
	if (!target) return true;
	target.scrollIntoView({ block: 'start', behavior: 'smooth' });
	target.classList.add(FLASH_CLASS);
	setTimeout(() => target.classList.remove(FLASH_CLASS), FLASH_MS);
	return true;
}
