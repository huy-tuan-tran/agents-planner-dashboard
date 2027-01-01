// Where a dashboard's server answers, for the CLIs that call its loopback routes (brainstorm.ts, merge.ts --approved).

import { DEFAULT_PORT, readDaemonInfo } from '@agent-planner/core/integrations/daemon.ts';
import { listedEntryOf, machinePort } from '@agent-planner/core/integrations/machine-server.ts';

/** Where a dashboard's server answers: the machine server's `/d/<name>` for a listed dashboard, else the port of a server of this folder alone. */
export interface ServerTarget {
	port: number;
	/** `/d/<name>` on the machine server, '' on a server of one folder. */
	prefix: string;
	/** The x-dashboard header: the dashboard's name under a prefix, else `1`. */
	header: string;
}

export function serverTarget(dataDir: string, stateDir: string, env: NodeJS.ProcessEnv = process.env): ServerTarget {
	const entry = listedEntryOf(dataDir, env);
	if (entry) return { port: machinePort(env), prefix: `/d/${entry.name}`, header: entry.name };
	const configured = Number(env.DASHBOARD_PORT);
	return { port: Number.isInteger(configured) && configured > 0 ? configured : (readDaemonInfo(stateDir)?.port ?? DEFAULT_PORT), prefix: '', header: '1' };
}
