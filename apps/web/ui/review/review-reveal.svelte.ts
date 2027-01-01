// Brings the right sidebar's Review into view: for #review, the header's Review chip and the attention banner's button, and (an item's card
// only) under a review item's detail page.

import { tick } from 'svelte';
import { live } from '../lib/live.svelte.ts';
import { currentProject } from '../lib/state.svelte.ts';
import { store } from './store.svelte.ts';

/** The width from which the sidebar sits beside the main column (style.css); below it the sidebar is stacked under the main column. */
const SIDEBAR_BESIDE_QUERY = '(min-width: 1360px)';

// A deep link is applied as the page starts, before the snapshot fills the sections above a stacked sidebar: scrolling then would land short.
function firstSnapshot(): Promise<void> {
	const arrived = () => live.payload !== null && (!currentProject || live.project !== null);
	if (arrived()) return Promise.resolve();
	return new Promise((resolve) => {
		const stop = $effect.root(() => {
			$effect(() => {
				if (!arrived()) return;
				resolve();
				queueMicrotask(stop);
			});
		});
	});
}

/**
 * Opens the item's card (when one is named) and scrolls to it, or to the Review section. `focus` moves the keyboard focus there.
 * `pageScroll: false` leaves the page where it is when the sidebar is stacked below the main column: a detail page above stays in view.
 */
export async function revealReview(itemId = '', { focus = true, pageScroll = true } = {}): Promise<void> {
	if (itemId) store.expanded[itemId] = true;
	await firstSnapshot();
	await tick();
	const section = document.getElementById('review-section');
	if (!section) return;
	const card = itemId ? section.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(itemId)}"]`) : null;
	// Beside the main column the sidebar is already in view: only its own list scrolls, as little as needed.
	const beside = window.matchMedia(SIDEBAR_BESIDE_QUERY).matches;
	if (pageScroll || beside) (card ?? section).scrollIntoView({ block: card || beside ? 'nearest' : 'start' });
	if (focus) (card ?? section).focus({ preventScroll: true });
}
