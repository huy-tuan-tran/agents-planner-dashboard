// Which panels the page shows while a detail page is open, so reading a card never takes the Main session chat away:
// the detail is a fixed panel flush with the left edge, full height and 520 px wide (from 701 px to 1359 px the full screen, on a phone a bottom drawer with a grabber over the dimmed page); minimized it docks as a bar at the bottom-left, expanded it is a centered panel; and the active tab's panel, chat included, stays as it was.

import type { TabName } from '../lib/types.ts';

/** The phone width (style.css, `@media (max-width: 700px)`): the detail is a drawer from the bottom there, a panel flush left from 701px. */
export const PHONE_QUERY = '(max-width: 700px)';

/** How far (px) a drag on the drawer's grabber must go before it counts as a swipe, not a tap. */
export const SWIPE_DISTANCE = 48;

export type PanelState = 'open' | 'min' | 'max';

/** What a vertical drag of `dy` px (down is positive) on the grabber does to the drawer: down folds it (a maximized one first returns to open), up opens a folded one and maximizes an open one; a short drag changes nothing. */
export function stateAfterSwipe(state: PanelState, dy: number): PanelState {
	if (dy >= SWIPE_DISTANCE) return state === 'max' ? 'open' : 'min';
	if (dy <= -SWIPE_DISTANCE) return state === 'min' ? 'open' : 'max';
	return state;
}

/** The `data-panel` names to show: the tab alone with no detail open; with one, the detail plus the active tab, at any width. */
export function visiblePanels(detailOpen: boolean, activeTab: TabName): string[] {
	if (!detailOpen) return [activeTab];
	return ['detail', activeTab];
}

/** Escape closes a detail page unless it was meant for something else: a field, a dialog, or a key press another handler already used. */
export function escapeClosesDetail(event: { key: string; defaultPrevented: boolean; target: EventTarget | null }, dialogOpen: boolean): boolean {
	if (event.key !== 'Escape' || event.defaultPrevented || dialogOpen) return false;
	const element = event.target as { tagName?: string; isContentEditable?: boolean } | null;
	const tag = element?.tagName?.toLowerCase();
	return !(tag === 'input' || tag === 'textarea' || tag === 'select' || element?.isContentEditable);
}
