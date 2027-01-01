// The add-ons (wishlist W8, plan q-addons): features beside the core that each get one on/off switch. Every part of the product (a route,
// a CLI command, a hook line, a page renderer or tab, a skill section) asks isAddonOn before it shows an add-on's piece. The ids are the
// owner names of apps/server/src/route-table.ts. The switch is the dashboard's <data>/addons.json (storage/addons-file.ts), read by
// domain/addon-switch.ts and passed in here, so this file stays free of node:fs for the page; with nothing read each add-on has its default.

export const ADDON_IDS = ['network-view', 'math', 'library', 'map', 'chat-visuals', 'harness-eval', 'autopilot', 'improvement', 'peers', 'chat-engine'] as const;

export type AddonId = (typeof ADDON_IDS)[number];

/** Where an add-on reaches into the product: what a later phase leaves out when the add-on is off. */
export type PlugPoint = 'routes' | 'cli-commands' | 'hook-lines' | 'page-tabs' | 'renderers' | 'skill-sections';

export interface Addon {
	id: AddonId;
	title: string;
	plugs: readonly PlugPoint[];
	/** Its state when addons.json says nothing of it. Every add-on is on by default, so a dashboard with no file is as it was. */
	defaultOn: boolean;
}

export const ADDONS: readonly Addon[] = [
	{ id: 'network-view', title: 'The network view: the dashboard on the LAN', plugs: ['routes', 'cli-commands'], defaultOn: true },
	{ id: 'math', title: 'Math in replies, docs and review items', plugs: ['renderers'], defaultOn: true },
	{ id: 'library', title: 'The context library and its library session', plugs: ['routes', 'cli-commands', 'page-tabs', 'skill-sections'], defaultOn: true },
	{ id: 'map', title: 'The project Map: tree timeline and lanes', plugs: ['page-tabs'], defaultOn: true },
	{ id: 'chat-visuals', title: 'Chat visuals: images, diagrams, charts and HTML in replies', plugs: ['routes', 'cli-commands', 'renderers', 'skill-sections'], defaultOn: true },
	{ id: 'harness-eval', title: 'The harness eval', plugs: ['cli-commands', 'skill-sections'], defaultOn: true },
	{ id: 'autopilot', title: 'Autopilot: the project switch that takes question cards and keeps merges', plugs: ['routes', 'cli-commands', 'hook-lines', 'page-tabs', 'skill-sections'], defaultOn: true },
	{ id: 'improvement', title: 'Improvement tickets', plugs: ['cli-commands', 'hook-lines', 'page-tabs', 'skill-sections'], defaultOn: true },
	{ id: 'peers', title: 'Peer sessions: Orca workers', plugs: ['routes', 'cli-commands', 'page-tabs', 'skill-sections'], defaultOn: true },
	{ id: 'chat-engine', title: 'The chat engine: chat sessions run through the Agent SDK', plugs: ['routes', 'page-tabs'], defaultOn: true },
];

const testOverrides = new Map<AddonId, boolean>();

export const isAddonId = (name: string): name is AddonId => (ADDON_IDS as readonly string[]).includes(name);

export const addonById = (id: AddonId): Addon => ADDONS.find((addon) => addon.id === id) as Addon;

/**
 * Whether the add-on is on: a test override first, then the switch as read from the dashboard's addons.json (`switches`, from
 * domain/addon-switch.ts; an add-on it does not name has its default), else the add-on's default.
 */
export function isAddonOn(id: AddonId, switches?: ReadonlyMap<string, { on: boolean }>): boolean {
	return testOverrides.get(id) ?? switches?.get(id)?.on ?? addonById(id).defaultOn;
}

/** Tests only: turns an add-on on or off for this process; `null` drops the override. */
export function overrideAddonForTests(id: AddonId, on: boolean | null): void {
	if (on === null) testOverrides.delete(id);
	else testOverrides.set(id, on);
}
