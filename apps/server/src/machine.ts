// The machine server (plan j-one-port): one process on one port for every dashboard on the machine's list (dashboard-list.ts). It reads the
// list, follows changes to it while it runs (init.ts and dashboards.ts write it), and loads a dashboard when a request names it or a main
// session of it is alive; one nobody uses (no page open, no live main session) for a while is unloaded and comes back on the next request
// (decision D5: lazy, kept while used). Each dashboard's folders come from its list entry, never from this process's environment.

import path from 'node:path';
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { hasLiveMainSession } from '@agent-planner/core/integrations/machine-server.ts';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';
import { createDashboardContext, type DashboardContext } from './context.ts';
import { createRegistry, type DashboardRegistry, type StartOptions } from './registry.ts';
import { FOLDER_VARIABLES } from './switches.ts';

/**
 * Variables a server of one data folder reads that must not reach the machine server: the folders of the project whose hook started it, and the
 * test-only default plan (single mode's alone).
 */
export const MACHINE_SCRUBBED = [...FOLDER_VARIABLES.filter((name) => name !== 'DASHBOARD_PORT'), 'AGENT_PLANNER_PLAN', 'DASHBOARD_ROOT', 'DASHBOARD_DB_PATH', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN_TITLE'] as const;

/** Removes MACHINE_SCRUBBED from `env` (this process's at start): nothing in the server can then find a folder there. */
export function scrubMachineEnv(env: NodeJS.ProcessEnv = process.env): void {
	for (const name of MACHINE_SCRUBBED) delete env[name];
}

/** The machine registry: the list's dashboards, loaded on demand. */
export interface MachineRegistry extends DashboardRegistry {
	/** Every dashboard the list holds, loaded or not. */
	listed(): DashboardEntry[];
	/** Reads the list again: drops (and closes the pages of) a dashboard it no longer holds, or holds for another folder. */
	reloadList(): void;
	/** Loads every listed dashboard with a live main session, and unloads one nobody has used for `idleMs`. */
	keepAlive(now?: number): void;
}

const contextOf = (entry: DashboardEntry): DashboardContext => createDashboardContext({ name: entry.name, dataDir: entry.dataDir, stateDir: path.join(entry.dataDir, '.runtime'), repoRoot: entry.projectRoot });

export function createMachineRegistry({ env = process.env, startOptions, idleMs = 10 * 60_000 }: { env?: NodeJS.ProcessEnv; startOptions: (ctx: DashboardContext) => StartOptions; idleMs?: number }): MachineRegistry {
	const loaded = createRegistry();
	let entries = new Map<string, DashboardEntry>();
	const lastUsed = new Map<string, number>();

	const load = (entry: DashboardEntry): DashboardContext => {
		let ctx = loaded.get(entry.name);
		if (!ctx) {
			const fresh = contextOf(entry);
			ctx = loaded.add(fresh, startOptions(fresh));
		}
		lastUsed.set(entry.name, Date.now());
		return ctx;
	};

	const machine: MachineRegistry = {
		get(name) {
			const entry = entries.get(name);
			return entry ? load(entry) : undefined;
		},
		list: () => loaded.list(),
		add: (ctx, options) => loaded.add(ctx, options),
		remove(name) {
			lastUsed.delete(name);
			return loaded.remove(name);
		},
		disposeAll: () => loaded.disposeAll(),
		listed: () => [...entries.values()],
		reloadList() {
			const next = new Map(readDashboards(env).entries.map((entry) => [entry.name, entry]));
			for (const ctx of loaded.list()) {
				const entry = next.get(ctx.name);
				if (!entry || path.resolve(entry.dataDir) !== path.resolve(ctx.dataDir)) machine.remove(ctx.name);
			}
			entries = next;
		},
		keepAlive(now = Date.now()) {
			for (const entry of entries.values()) {
				const ctx = loaded.get(entry.name);
				const live = hasLiveMainSession(path.join(entry.dataDir, '.runtime'));
				if (!ctx) {
					if (live) load(entry);
					continue;
				}
				if (live || ctx.sseClients.size > 0 || ctx.wsClients.size > 0) lastUsed.set(entry.name, now);
				else if (now - (lastUsed.get(entry.name) ?? now) > idleMs) unload(ctx);
			}
		},
	};

	/** Out of memory but still listed (no page was open to close): the next request loads it again. */
	const unload = (ctx: DashboardContext) => {
		lastUsed.delete(ctx.name);
		loaded.remove(ctx.name);
	};
	machine.reloadList();
	return machine;
}
