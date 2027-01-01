// The dashboard servers an attempt's sessions left running. A session's SessionStart hook asks the stand-in's /api/health (stand-in.ts); when
// that probe goes unanswered, ensureRunning (core's daemon.ts) starts a real server from the harness export. Attempts run at once (--jobs) in
// one process that also serves every stand-in, and a sandbox build runs git and init.ts synchronously, so a 1.3 build can hold the stand-ins
// past the probe's timeout. The server it starts cannot bind the stand-in's port, lives on with no port, and points at a sandbox that is
// deleted when the attempt ends. After every attempt the runner stops each one (attempt.ts) and the self-test fails when there was any.
// A session can write its data folder, so the pid a daemon.json names is never trusted alone: only a process whose command runs the export's
// own server.ts is stopped. A repo on the sandbox's list is served by the machine server (plan j-one-port), whose record (server.json) sits
// beside the sandbox's list file: it is read the same way, and its process runs the export's server.ts --machine.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { daemonPaths, processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { machinePaths } from '@agent-planner/core/integrations/machine-server.ts';
import { readJsonCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { isInside, repoFolders } from './sandbox.ts';
import type { Sandbox } from './sandbox.ts';

/** A server found in one of the sandbox's data folders, and whether it is gone now. */
export interface StrayServer {
	pid: number;
	/** The data folder whose daemon.json named it. */
	dataDir: string;
	stopped: boolean;
}

const DAEMON_INFO_MAX_BYTES = 4096;
const STOP_WAIT_MS = 3000;
const POLL_MS = 100;

const realOrSelf = (file: string): string => {
	try {
		return realpathSync(file);
	} catch {
		return file;
	}
};

/** The data folders a session of this sandbox can have started a server for: the sandbox's own, the working folder's and each repo's. */
export function sandboxDataFolders(sandbox: Sandbox): string[] {
	const folders = [sandbox.dataDir, ...[sandbox.project, ...repoFolders(sandbox)].map((folder) => path.join(folder, '.agents', 'dashboard'))];
	return [...new Set(folders)];
}

/** True when `command` (a `ps` command line) runs the server.ts of the harness export `exportDir` (or its machine server, `--machine`), under either spelling of its path. */
export function runsExportServer(command: string, exportDir: string): boolean {
	const scripts = [...new Set([exportDir, realOrSelf(exportDir)])].map((root) => path.join(root, 'apps', 'server', 'server.ts'));
	const trimmed = command.trim().replace(/ --machine$/, '');
	return scripts.some((script) => trimmed.endsWith(` ${script}`));
}

/** The pid named by the daemon.json of `dataDir`, when that file is a regular file inside the sandbox; else null. */
const recordedPid = (dataDir: string, sandboxRoot: string): number | null => pidIn(daemonPaths(path.join(dataDir, '.runtime')).info, sandboxRoot);

/** The pid a server record (daemon.json, or the machine server's server.json) names, when the file really lies inside the sandbox; else null. */
function pidIn(file: string, sandboxRoot: string): number | null {
	// A symlinked .runtime or data folder could aim the read at another dashboard's record: only a file that really lies in the sandbox counts.
	if (!isInside(path.join(realOrSelf(path.dirname(file)), path.basename(file)), realOrSelf(sandboxRoot))) return null;
	const { value } = readJsonCapped(file, DAEMON_INFO_MAX_BYTES);
	const pid = value !== null && typeof value === 'object' ? (value as { pid?: unknown }).pid : undefined;
	return typeof pid === 'number' && Number.isInteger(pid) && pid > 1 ? pid : null;
}

const commandOf = (pid: number): string => {
	const result = spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
	return result.status === 0 ? (result.stdout ?? '') : '';
};

async function stop(pid: number): Promise<boolean> {
	const signal = (name: NodeJS.Signals) => {
		try {
			process.kill(pid, name);
		} catch {
			// gone already
		}
	};
	signal('SIGTERM');
	for (let waited = 0; waited < STOP_WAIT_MS && processAlive(pid); waited += POLL_MS) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	if (processAlive(pid)) signal('SIGKILL');
	for (let waited = 0; waited < STOP_WAIT_MS && processAlive(pid); waited += POLL_MS) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
	return !processAlive(pid);
}

/** Stops every live server of the export that a daemon.json in the sandbox's data folders names, and lists them (empty when none was left). */
export async function stopStrayServers(sandbox: Sandbox, exportDir: string): Promise<StrayServer[]> {
	const found: StrayServer[] = [];
	const machineRecord = machinePaths({ AGENT_PLANNER_REGISTRY: sandbox.registry }).info;
	const records = [...sandboxDataFolders(sandbox).map((dataDir) => ({ dataDir, pid: recordedPid(dataDir, sandbox.root) })), { dataDir: path.dirname(machineRecord), pid: pidIn(machineRecord, sandbox.root) }];
	for (const { dataDir, pid } of records) {
		if (pid === null || found.some((server) => server.pid === pid) || !processAlive(pid)) continue;
		if (!runsExportServer(commandOf(pid), exportDir)) continue;
		found.push({ pid, dataDir, stopped: await stop(pid) });
	}
	return found;
}
