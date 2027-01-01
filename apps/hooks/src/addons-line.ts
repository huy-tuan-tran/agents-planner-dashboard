// The line the SessionStart hook adds so a session on a dashboard with an add-on off skips that add-on's sections of the agent-planner skill
// (each is marked <!-- addon:<id> --> in skills/agent-planner). It reads this dashboard's own switch (addons.json in its data folder), so another
// dashboard's switch never changes it. It only informs: it gates nothing, and an off add-on never weakens a guard (specs/addons/README.md, "The switch").

import { addonStates } from '@agent-planner/core/domain/addon-switch.ts';

/** The line for the dashboard whose data folder is `dataDir`, or null while every add-on is on (the common case prints nothing). */
export function addonsLine(dataDir: string): string | null {
	const off = addonStates(dataDir).addons.filter((addon) => !addon.on).map((addon) => addon.name);
	if (off.length === 0) return null;
	return `[dashboard] Add-ons off on this dashboard: ${off.join(', ')}. Skip the agent-planner skill's sections marked <!-- addon:<id> --> for them; their commands, routes and hook lines are not there.`;
}
