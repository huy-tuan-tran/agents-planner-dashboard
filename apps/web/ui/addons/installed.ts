// The add-ons this page ships, each registered once on import. The page reads the registry through this file, so importing it is what
// makes every add-on's renderers and tabs exist; the unit tests import registry.ts instead, which holds none.
import './math/register.ts';
import './map/register.ts';
import './library/register.ts';
import './chat-visuals/register.ts';
import './chat-engine/register.ts';
import './autopilot/register.ts';
import './peers/register.ts';

import { pageAddonOn } from '../lib/addon-switch.ts';
import { takenByAutopilot as takenBy } from './autopilot/autopilot-view.ts';

export { default as AutopilotTrailSection } from './autopilot/TrailSection.svelte';
export { trailTaskOf } from './autopilot/trail-view.ts';

/** Whether the autopilot add-on is on: the task trail (its section on a task and on a review item's page) is drawn only then. */
export const autopilotOn = (): boolean => pageAddonOn('autopilot');

/** Whether the improvement add-on is on: a ticket is approved or rejected from the page only then (a ticket's record stays readable either way). */
export const improvementOn = (): boolean => pageAddonOn('improvement');

export { addonPageAt, addonSections, addonTabs, rendererFor } from './registry.ts';

/** What a card autopilot took shows (tag, option, note), or null while the autopilot add-on is off (the card then shows only its own outcome). */
export const takenByAutopilot: typeof takenBy = (item, takes) => (pageAddonOn('autopilot') ? takenBy(item, takes) : null);
