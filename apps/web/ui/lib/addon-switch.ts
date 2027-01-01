// The add-on switch as this page holds it (specs/addons/README.md, "The switch"): its dashboard's states from GET /api/addons, read once before the
// page draws anything (addon-boot.ts) and again every few seconds, and the page reloads when one changed, so a part of an add-on that was switched
// off disappears (and one switched on appears) without the user doing anything. Before the first read, and when it fails, every add-on has its
// default; a test override (overrideAddonForTests) wins first.

import { isAddonOn } from '@agent-planner/core/domain/addons.ts';
import type { AddonId } from '@agent-planner/core/domain/addons.ts';
import { url } from './base.ts';

/** How often the page asks the server again. The server's own gates follow a flip within a second (ADDON_SWITCH_REFRESH_MS), so this is the slowest part. */
export const ADDON_SWITCH_POLL_MS = 5000;

const held = new Map<string, { on: boolean }>();

/** Whether the add-on is on for this page's dashboard. */
export const pageAddonOn = (id: AddonId): boolean => isAddonOn(id, held);

// What the page assumed before the first read: the add-on's default. A first read that says the same is no change.
const defaultOn = (name: string): boolean => isAddonOn(name as AddonId, new Map());

/** Reads GET /api/addons into the page; -> whether any add-on's state differs from what the page held. A failed read changes nothing. */
export async function loadAddonSwitch(): Promise<boolean> {
	try {
		const response = await fetch(url('/api/addons'));
		if (!response.ok) return false;
		const body: unknown = await response.json();
		const list = typeof body === 'object' && body !== null ? (body as { addons?: unknown }).addons : undefined;
		if (!Array.isArray(list)) return false;
		let changed = false;
		for (const entry of list as { name?: unknown; on?: unknown }[]) {
			if (typeof entry?.name !== 'string' || typeof entry.on !== 'boolean') continue;
			const before = held.get(entry.name)?.on ?? defaultOn(entry.name);
			if (before !== entry.on) changed = true;
			held.set(entry.name, { on: entry.on });
		}
		return changed;
	} catch {
		return false;
	}
}

/** Starts the poll: the page reloads when the dashboard's switch no longer says what it drew. */
export function watchAddonSwitch(): void {
	const check = async (): Promise<void> => {
		if (document.visibilityState === 'visible' && (await loadAddonSwitch())) location.reload();
	};
	setInterval(() => void check(), ADDON_SWITCH_POLL_MS);
	document.addEventListener('visibilitychange', () => void check());
}
