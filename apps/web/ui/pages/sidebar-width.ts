// The right sidebar's width (Review and Live activity, beside the main column from 1360px): its limits, the remembered choice, the drag and the
// handle's keys. No DOM: RightSidebar.svelte acts on these.

export const SIDEBAR_WIDTH_KEY = 'dashboard.sidebarWidth';
/** Where the width was remembered while the sidebar held the main session chat; read once and moved to the new key. */
export const LEGACY_SIDEBAR_WIDTH_KEY = 'dashboard.chatWidth';
export const SIDEBAR_WIDTH_MIN_PX = 260;
export const SIDEBAR_WIDTH_DEFAULT_PX = 380;
const SIDEBAR_WIDTH_MAX_PX = 720;
const SIDEBAR_WIDTH_MAX_VIEWPORT_SHARE = 0.45;
const SIDEBAR_WIDTH_KEY_STEP_PX = 16;

/** The widest the sidebar may get: min(720px, 45vw), never under the minimum. */
export const sidebarWidthMax = (viewportWidth: number): number => Math.max(SIDEBAR_WIDTH_MIN_PX, Math.min(SIDEBAR_WIDTH_MAX_PX, Math.floor(viewportWidth * SIDEBAR_WIDTH_MAX_VIEWPORT_SHARE)));

export const clampSidebarWidth = (width: number, viewportWidth: number): number => Math.min(sidebarWidthMax(viewportWidth), Math.max(SIDEBAR_WIDTH_MIN_PX, Math.round(width)));

/** The remembered width, or the default when nothing usable is stored. */
export function storedSidebarWidth(stored: string | null, viewportWidth: number): number {
	const width = Number.parseInt(stored ?? '', 10);
	return clampSidebarWidth(Number.isFinite(width) ? width : SIDEBAR_WIDTH_DEFAULT_PX, viewportWidth);
}

/** What to keep under the new key: its own value, else the value an older page remembered under the legacy key (null: nothing to move). */
export const migratedSidebarWidth = (current: string | null, legacy: string | null): string | null => current ?? legacy;

/** The sidebar is on the right, so its handle sits on its left edge: dragging left widens it. */
export const draggedSidebarWidth = (startWidth: number, startX: number, pointerX: number, viewportWidth: number): number => clampSidebarWidth(startWidth + (startX - pointerX), viewportWidth);

/** The handle's keys (left widens, right narrows, Home and End jump to the ends); null for any other key. */
export function steppedSidebarWidth(width: number, key: string, viewportWidth: number): number | null {
	if (key === 'ArrowLeft') return clampSidebarWidth(width + SIDEBAR_WIDTH_KEY_STEP_PX, viewportWidth);
	if (key === 'ArrowRight') return clampSidebarWidth(width - SIDEBAR_WIDTH_KEY_STEP_PX, viewportWidth);
	if (key === 'Home') return SIDEBAR_WIDTH_MIN_PX;
	if (key === 'End') return sidebarWidthMax(viewportWidth);
	return null;
}
