// The port of a list entry (init.ts, dashboards.ts add): `--port` checked.
// Every listed dashboard is served by the machine server on its one port (plan j-one-port, D2), so an entry's port is a leftover kept only for
// a server of one data folder.

import { MAX_DASHBOARD_PORT, isDashboardPort } from '@agent-planner/core/storage/dashboard-list.ts';

/** `--port`'s value as a port, or the reason it is not one. */
export function parsePort(text: string): { port: number } | { problem: string } {
	const port = Number(text);
	return /^\d+$/.test(text) && isDashboardPort(port) ? { port } : { problem: `--port must be a whole number from 1024 to ${MAX_DASHBOARD_PORT}, not "${text}"` };
}

