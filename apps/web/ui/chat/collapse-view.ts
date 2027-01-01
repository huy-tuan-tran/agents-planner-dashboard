// Which of the Sessions tab's two chat panels (the Main session's and the Brainstorm session's) are folded to their header, with no DOM: the saved
// shape, kept in localStorage per dashboard and page (a project or a plan), so a reload restores it.

export type CollapsiblePanel = 'main' | 'ask';
export type CollapsedPanels = Record<CollapsiblePanel, boolean>;

export const NONE_COLLAPSED: CollapsedPanels = { main: false, ask: false };
const KEY = 'dashboard.sessions-collapsed';

/** The storage key of one page; `dashboardKey` is `perDashboardKey` of the base key (so each dashboard on the machine keeps its own). */
export const collapsedKey = (page: string, dashboardKey: (key: string) => string): string => `${dashboardKey(KEY)}:${page}`;

/** The saved state; anything unreadable is "nothing collapsed". */
export function parseCollapsed(raw: string | null): CollapsedPanels {
	try {
		const data: unknown = raw ? JSON.parse(raw) : null;
		const fields = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
		return { main: fields.main === true, ask: fields.ask === true };
	} catch {
		return { ...NONE_COLLAPSED };
	}
}

export const toggledPanel = (state: CollapsedPanels, panel: CollapsiblePanel): CollapsedPanels => ({ ...state, [panel]: !state[panel] });

export function readCollapsed(storage: Pick<Storage, 'getItem'>, key: string): CollapsedPanels {
	try {
		return parseCollapsed(storage.getItem(key));
	} catch {
		return { ...NONE_COLLAPSED };
	}
}

/** Saves the state; a storage that refuses (private mode, full) only loses the memory. */
export function writeCollapsed(storage: Pick<Storage, 'setItem' | 'removeItem'>, key: string, state: CollapsedPanels): void {
	try {
		if (state.main || state.ask) storage.setItem(key, JSON.stringify(state));
		else storage.removeItem(key);
	} catch {
		// the panels stay as they are on the page
	}
}

export const collapseLabel = (title: string, collapsed: boolean): string => `${collapsed ? 'Expand' : 'Collapse'} ${title}`;
