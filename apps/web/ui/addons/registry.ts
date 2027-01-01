// The page's one add-on registry. An add-on (a folder beside this file) registers what it draws, and the page asks here, never the add-on's
// folder: so code outside addons/ imports none of it (test/core/workspace-boundaries.test.ts), and an add-on that is off draws nothing.
// installed.ts lists the add-ons the page ships; this file imports none of them, so a unit test can register its own.

import type { Component } from 'svelte';
import type { AddonId } from '@agent-planner/core/domain/addons.ts';
import { pageAddonOn } from '../lib/addon-switch.ts';
import type { VisualReplyPart } from '../chat/chat-content.ts';
import type { LightboxFrame } from '../docs/lightbox-state.svelte.ts';

/** A formula: its TeX source, and whether it sits on a line of its own. */
export interface MathRendererProps {
	source: string;
	display: boolean;
}

/** Each kind of content an add-on can draw, with the props its component takes. */
export interface RendererKinds {
	math: Component<MathRendererProps>;
	/** A visual of a chat reply, drawn in place (chat-visuals). */
	'chat-visual': Component<{ part: VisualReplyPart }>;
	/** A chat visual full size in the lightbox (chat-visuals). */
	'chat-visual-frame': Component<{ frame: LightboxFrame; title: string }>;
}

export type RendererKind = keyof RendererKinds;

export interface AddonTab {
	id: string;
	title: string;
	component: Component;
}

/** A page of its own on the plans shell, at /<segment> inside its dashboard, where the server serves the shell (an add-on route). */
export interface AddonPage {
	segment: string;
	component: Component;
}

/** Where on a core page an add-on may draw a section: `plans` is the plans page, below its lists; `project` is the project page, under its tab bar; `project-header` and `plan-header` sit under the project page's and a plan page's header; `brainstorm-head` is the heading row of the Brainstorm panel; `sessions-ask` is the Sessions tab's second chat area, under the Main session's. */
export type SectionSlot = 'plans' | 'project' | 'project-header' | 'plan-header' | 'brainstorm-head' | 'sessions-ask';

const renderers = new Map<RendererKind, { addon: AddonId; component: RendererKinds[RendererKind] }>();
const tabs: { addon: AddonId; tab: AddonTab }[] = [];
const pages: { addon: AddonId; page: AddonPage }[] = [];
const sections: { addon: AddonId; slot: SectionSlot; component: Component }[] = [];

export function registerRenderer<Kind extends RendererKind>(kind: Kind, addon: AddonId, component: RendererKinds[Kind]): void {
	const taken = renderers.get(kind);
	if (taken && taken.addon !== addon) throw new Error(`the ${kind} renderer is already registered by ${taken.addon}`);
	renderers.set(kind, { addon, component });
}

/** The component that draws this kind, or null when no add-on registered one or its add-on is off (the caller then shows the source as text). */
export function rendererFor<Kind extends RendererKind>(kind: Kind): RendererKinds[Kind] | null {
	const entry = renderers.get(kind);
	return entry && pageAddonOn(entry.addon) ? (entry.component as RendererKinds[Kind]) : null;
}

export function registerTab(addon: AddonId, tab: AddonTab): void {
	if (tabs.some((entry) => entry.tab.id === tab.id)) throw new Error(`a tab ${tab.id} is already registered`);
	tabs.push({ addon, tab });
}

/** The tabs of the add-ons that are on, in the order they registered. */
export function addonTabs(): AddonTab[] {
	return tabs.filter((entry) => pageAddonOn(entry.addon)).map((entry) => entry.tab);
}

export function registerPage(addon: AddonId, page: AddonPage): void {
	if (pages.some((entry) => entry.page.segment === page.segment)) throw new Error(`a page at /${page.segment} is already registered`);
	pages.push({ addon, page });
}

/** The page an add-on that is on draws at this path inside the dashboard (pagePathOf), or null (the plans shell then shows the plans page). */
export function addonPageAt(pagePath: string): Component | null {
	return pages.find((entry) => pagePath === `/${entry.page.segment}` && pageAddonOn(entry.addon))?.page.component ?? null;
}

export function registerSection(addon: AddonId, slot: SectionSlot, component: Component): void {
	sections.push({ addon, slot, component });
}

/** The sections the add-ons that are on draw in this slot, in the order they registered. */
export function addonSections(slot: SectionSlot): Component[] {
	return sections.filter((entry) => entry.slot === slot && pageAddonOn(entry.addon)).map((entry) => entry.component);
}

/** Tests only: forget every registration. */
export function clearRegistryForTests(): void {
	renderers.clear();
	tabs.length = 0;
	pages.length = 0;
	sections.length = 0;
}
