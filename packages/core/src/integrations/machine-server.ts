// The machine server's ownership (plan j-one-port): one dashboard server on one port for every dashboard on the machine's list. Its record
// (server.json: pid, port, who started it) and its log sit next to the list file (dashboardsFile), so a test's or the harness eval's list
// (AGENT_PLANNER_REGISTRY) moves them into its own folder and never meets the real one. Starting it is locked, so two hooks at once start one;
// stopping it is refused while another listed dashboard has a live main session (its page and chat would go too), unless forced.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, rmSync, rmdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { errorCode, readJsonCapped, writeFileAtomic, realOrResolved, sleepAsync } from '../storage/fs-safe.ts';
import { objectFields } from '../storage/json-fields.ts';
import { dashboardsFile, readDashboards } from '../storage/dashboard-list.ts';
import { mainSessionLiveness, readRegistry } from '../storage/sessions.ts';
import type { DashboardEntry } from '../types/dashboards.ts';
import type { DaemonInfo, DaemonStart } from '../types/sessions.ts';
import { DASHBOARD_DIR, DEFAULT_PORT, dashboardId, processAlive, probeHealth, readDaemonInfo, stopServer, testServerOnRealPort } from './daemon.ts';

/** The machine server's record, log and start lock, next to the list file. */
export function machinePaths(env: NodeJS.ProcessEnv = process.env): { info: string; log: string; lock: string } {
	const dir = path.dirname(dashboardsFile(env));
	return { info: path.join(dir, 'server.json'), log: path.join(dir, '.server.log'), lock: path.join(dir, '.server.lock') };
}

/**
 * The variable that hands the machine server its start nonce (16 random bytes, hex), also written to server.json: the network view is on only
 * for the pid and the nonce it was turned on for, so a server started again that the OS gave the same pid finds it off. The server reads it
 * once and removes it from its environment, so nothing it starts inherits it.
 */
export const SERVER_NONCE_ENV = 'AGENT_PLANNER_SERVER_NONCE';

/** server.json as the last start wrote it, or null (none, or not an object with a pid and a port). */
export function readMachineInfo(env: NodeJS.ProcessEnv = process.env): DaemonInfo | null {
	const info = objectFields(readJsonCapped(machinePaths(env).info, 4096).value);
	return info && typeof info.pid === 'number' && typeof info.port === 'number' ? (info as unknown as DaemonInfo) : null;
}

const isPort = (value: number) => Number.isInteger(value) && value >= 1024 && value <= 65535;

/** The machine port (D4): AGENT_PLANNER_SERVER_PORT, else the port the record names, else 4173. */
export function machinePort(env: NodeJS.ProcessEnv = process.env): number {
	const configured = Number(env.AGENT_PLANNER_SERVER_PORT);
	if (isPort(configured)) return configured;
	const recorded = readMachineInfo(env)?.port;
	return recorded !== undefined && isPort(recorded) ? recorded : DEFAULT_PORT;
}

/** The list entry of a data folder (D6: one on the list is served by the machine server, one off it by a server of its own), or undefined. */
export function listedEntryOf(dataDir: string, env: NodeJS.ProcessEnv = process.env): DashboardEntry | undefined {
	const target = realOrResolved(dataDir);
	return readDashboards(env).entries.find((entry) => realOrResolved(entry.dataDir) === target);
}

/** The runtime folder of each dashboard on the machine's list (where its session registry is), real paths, each once. */
export function listedRuntimeDirs(env: NodeJS.ProcessEnv = process.env): string[] {
	return [...new Set(readDashboards(env).entries.map((entry) => path.join(realOrResolved(entry.dataDir), '.runtime')))];
}

/** Whether a dashboard's registry names a main session (a plan's or a project's) that is alive. */
export function hasLiveMainSession(stateDir: string): boolean {
	const registry = readRegistry(stateDir);
	return [...Object.values(registry.plans), ...Object.values(registry.projects)].some((entry) => Boolean(entry.sessionId) && mainSessionLiveness(entry) === 'alive');
}

/** The listed dashboards, other than the one at `exceptDataDir`, with a live main session: what stopping the machine server would cut off. */
export function dashboardsInUse(env: NodeJS.ProcessEnv = process.env, exceptDataDir?: string): string[] {
	const except = exceptDataDir === undefined ? null : realOrResolved(exceptDataDir);
	return readDashboards(env)
		.entries.filter((entry) => realOrResolved(entry.dataDir) !== except && hasLiveMainSession(path.join(entry.dataDir, '.runtime')))
		.map((entry) => entry.name);
}

/** Runs `work` holding the start lock (a folder: made atomically, taken over when older than `staleMs`, left by a holder that died). */
async function withStartLock<T>(lock: string, work: () => Promise<T>, { timeoutMs = 20000, staleMs = 30000 } = {}): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch (err) {
			if (errorCode(err) !== 'EEXIST') throw err;
			try {
				if (Date.now() - statSync(lock).mtimeMs > staleMs) rmdirSync(lock);
			} catch {
				// released meanwhile
			}
			if (Date.now() > deadline) throw new Error('another start of the machine server is still running: try again');
			await sleepAsync(50);
		}
	}
	try {
		return await work();
	} finally {
		rmdirSync(lock);
	}
}

/**
 * A server of one data folder that answers on the machine port (from before the machine server): when it is a listed dashboard's own (its
 * daemon.json names a live process on that port), it is stopped so the machine server can take the port; otherwise the port is refused with
 * the reason, as ensureRunning refused a port taken by another repo's dashboard.
 */
async function freePortFromOldServer(port: number, id: string | null, env: NodeJS.ProcessEnv): Promise<void> {
	const owner = readDashboards(env).entries.find((entry) => {
		const info = readDaemonInfo(path.join(entry.dataDir, '.runtime'));
		const ownServer = info?.port === port && typeof info.pid === 'number' && processAlive(info.pid);
		return ownServer && (id === null || id === dashboardId(entry.dataDir));
	});
	if (!owner) {
		throw new Error(
			id === null
				? `port ${port} is taken by a dashboard from before dashboard ids that no listed repo started: stop it from the repo that started it (daemon.ts stop), or move the machine server with AGENT_PLANNER_SERVER_PORT`
				: `port ${port} is taken by another repo's dashboard (id ${id}): stop it from the repo that started it (daemon.ts stop), or move the machine server with AGENT_PLANNER_SERVER_PORT`,
		);
	}
	await stopServer(path.join(owner.dataDir, '.runtime'));
	for (let attempt = 0; attempt < 30 && (await probeHealth(port, 500)).answered; attempt += 1) await sleepAsync(100);
}

/**
 * Starts the machine server detached unless one already answers on the machine port; two calls at once start one (the start lock). The record
 * goes next to the list. -> { started, pid, port }
 */
export async function ensureMachineServer({ env = process.env, startedBy = 'cli', waitMs = 8000 }: { env?: NodeJS.ProcessEnv; startedBy?: string; waitMs?: number } = {}): Promise<DaemonStart> {
	const paths = machinePaths(env);
	mkdirSync(path.dirname(paths.info), { recursive: true });
	return withStartLock(paths.lock, async () => {
		const port = machinePort(env);
		const refused = testServerOnRealPort(port, env);
		if (refused) throw new Error(refused);
		const found = await probeHealth(port, 1500);
		if (found.machine) return { started: false, pid: readMachineInfo(env)?.pid ?? null, port };
		if (found.answered) await freePortFromOldServer(port, found.id, env);
		const log = openSync(paths.log, 'a');
		const nonce = randomBytes(16).toString('hex');
		const child = spawn(process.execPath, [path.join(DASHBOARD_DIR, 'apps', 'server', 'server.ts'), '--machine'], { cwd: DASHBOARD_DIR, env: { ...env, DASHBOARD_PORT: String(port), [SERVER_NONCE_ENV]: nonce }, detached: true, stdio: ['ignore', log, log] });
		child.unref();
		closeSync(log);
		writeFileAtomic(paths.info, `${JSON.stringify({ pid: child.pid, port, startedBy, startedAt: new Date().toISOString(), nonce })}\n`);
		const deadline = Date.now() + waitMs;
		while (Date.now() < deadline) {
			if ((await probeHealth(port, 1500)).machine) return { started: true, pid: child.pid, port };
			await sleepAsync(100);
		}
		throw new Error(`the machine server did not come up on port ${port} (see ${paths.log})`);
	});
}

/** The machine server stopped, or the dashboards whose live main sessions refused it. */
export type MachineStop = { stopped: boolean } | { inUse: string[] };

/**
 * Stops the machine server (by its record's pid; never anything else). Refused while a listed dashboard other than `exceptDataDir` (the caller's
 * own) has a live main session, unless `force`.
 */
export async function stopMachineServer({ env = process.env, force = false, exceptDataDir }: { env?: NodeJS.ProcessEnv; force?: boolean; exceptDataDir?: string } = {}): Promise<MachineStop> {
	const inUse = dashboardsInUse(env, exceptDataDir);
	if (inUse.length && !force) return { inUse };
	const info = readMachineInfo(env);
	if (!info || !processAlive(info.pid)) {
		rmSync(machinePaths(env).info, { force: true });
		return { stopped: false };
	}
	process.kill(info.pid, 'SIGTERM');
	for (let attempt = 0; attempt < 50 && processAlive(info.pid); attempt += 1) await sleepAsync(100);
	rmSync(machinePaths(env).info, { force: true });
	return { stopped: true };
}

/** The URL of one dashboard on the machine server. */
export const machineDashboardUrl = (port: number, name: string): string => `http://127.0.0.1:${port}/d/${name}/`;

