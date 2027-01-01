// The line the SessionStart hook adds when the machine's list of dashboards holds projects besides this one: a session belongs to the repo it
// started in, so work in another project starts a session there (`dashboards.ts open <name>`). It only informs; nothing here starts anything.

import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';

const MAX_NAMES = 5;

/** The line naming the listed projects other than `ownName`, or null when there are none. `openCommand` is the `dashboards.ts open` command prefix. */
export function otherProjectsLine(entries: readonly DashboardEntry[], ownName: string | undefined, openCommand: string): string | null {
	const others = entries.map((entry) => entry.name).filter((name) => name !== ownName);
	if (others.length === 0) return null;
	const shown = others.slice(0, MAX_NAMES).join(', ');
	const more = others.length > MAX_NAMES ? ` and ${others.length - MAX_NAMES} more` : '';
	return `[dashboard] Other projects on this machine: ${shown}${more}. To work in one, start a session there: ${openCommand} <name>`;
}
