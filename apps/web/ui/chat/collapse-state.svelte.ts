// The Sessions tab's folded panels (collapse-view.ts): kept in localStorage per dashboard and page, read once when the page loads.

import { perDashboardKey } from '../lib/base.ts';
import { pageId } from '../lib/state.svelte.ts';
import { NONE_COLLAPSED, collapsedKey, readCollapsed, toggledPanel, writeCollapsed, type CollapsedPanels, type CollapsiblePanel } from './collapse-view.ts';

const key = collapsedKey(pageId, perDashboardKey);

class SessionPanels {
	collapsed = $state<CollapsedPanels>(typeof localStorage === 'undefined' ? { ...NONE_COLLAPSED } : readCollapsed(localStorage, key));

	toggle(panel: CollapsiblePanel): void {
		this.collapsed = toggledPanel(this.collapsed, panel);
		if (typeof localStorage !== 'undefined') writeCollapsed(localStorage, key, this.collapsed);
	}
}

export const sessionPanels = new SessionPanels();
