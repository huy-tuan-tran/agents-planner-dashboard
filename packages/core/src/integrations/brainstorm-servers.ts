// The processes the Brainstorm session leaves running in its Brainstorm workspace: the throwaway dashboards it starts from a clone (`brainstorm-workspace.ts serve`) and,
// for a `run` that left a process behind, any process still carrying the workspace's marker. Records live in `<data>/projects/<id>/brainstorm/runtime/servers/`, a folder next to
// the workspace that the session's tools and sandboxed commands cannot write, so a record is the wrapper's own word. The chat host stops all of them when the session ends
// (apps/server/src/addons/chat-engine/chat-host/host.ts), and the wrapper's supervisor stops each at its time limit (specs/addons/chat-engine.md, "The Brainstorm workspace").

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

export interface ServerRecord {
	/** The clone folder's name: one server per clone. */
	name: string;
	port: number;
	supervisorPid: number;
	serverPid: number;
	startedAt: string;
	expiresAt: string;
}

/** `<data>/projects/<id>/brainstorm/runtime/`: the wrapper's own folder, beside the workspace (`.../brainstorm/temp`), never inside it. */
export const runtimeFolderOf = (workspace: string): string => path.join(path.dirname(path.resolve(workspace)), 'runtime');
const serversFolder = (workspace: string): string => path.join(runtimeFolderOf(workspace), 'servers');
export const serverRecordFile = (workspace: string, name: string): string => path.join(serversFolder(workspace), `${name}.json`);

/** The name of the environment variable every process of a workspace's commands carries, with the workspace's own value (so a stray can be found by `ps`). */
export const WORKSPACE_MARKER_NAME = 'APD_BRAINSTORM_WORKSPACE';
export const workspaceMarker = (workspace: string): string => createHash('sha1').update(path.resolve(workspace)).digest('hex').slice(0, 12);
/** `NAME=value` for every process of a workspace. */
export const workspaceMarkerEntry = (workspace: string): string => `${WORKSPACE_MARKER_NAME}=${workspaceMarker(workspace)}`;

export const processAlive = (pid: number): boolean => {
	if (!Number.isInteger(pid) || pid <= 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
};

export function writeServerRecord(workspace: string, record: ServerRecord): void {
	mkdirSync(serversFolder(workspace), { recursive: true, mode: 0o700 });
	writeFileSync(serverRecordFile(workspace, record.name), JSON.stringify(record), { mode: 0o600 });
}

/** The records of the throwaway dashboards that still run (a record whose supervisor is gone is removed). */
export function readServerRecords(workspace: string): ServerRecord[] {
	let names: string[] = [];
	try {
		names = readdirSync(serversFolder(workspace)).filter((file) => file.endsWith('.json'));
	} catch {
		return [];
	}
	const live: ServerRecord[] = [];
	for (const file of names) {
		const where = path.join(serversFolder(workspace), file);
		try {
			const record = JSON.parse(readFileSync(where, 'utf8')) as ServerRecord;
			if (typeof record.port === 'number' && processAlive(record.supervisorPid)) live.push(record);
			else rmSync(where, { force: true });
		} catch {
			rmSync(where, { force: true });
		}
	}
	return live;
}

const killGroup = (pid: number, signal: NodeJS.Signals): void => {
	for (const target of [-pid, pid]) {
		try {
			process.kill(target, signal);
		} catch {
			// already gone
		}
	}
};

/** Stops the named throwaway dashboard (all of them with no name): the supervisor first (it stops its server), then the server's group by force. Returns the names stopped. */
export function stopServers(workspace: string, name?: string): string[] {
	const stopped: string[] = [];
	for (const record of readServerRecords(workspace)) {
		if (name !== undefined && record.name !== name) continue;
		if (processAlive(record.supervisorPid)) killGroup(record.supervisorPid, 'SIGTERM');
		killGroup(record.serverPid, 'SIGKILL');
		rmSync(serverRecordFile(workspace, record.name), { force: true });
		stopped.push(record.name);
	}
	return stopped;
}

/** The environment entry that marks every process of one `run`, so its leftovers can be found when it ends. */
export const RUN_MARKER_NAME = 'APD_BRAINSTORM_RUN';

/** Kills every process whose environment holds `marker` (`NAME=value`: a run's leftovers, or all of a workspace's processes); returns how many. `ps` shows only the user's own processes' environments. */
export function reapMarked(marker: string): number {
	const listing = spawnSync('/bin/ps', ['-axeww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	if (listing.status !== 0) return 0;
	let killed = 0;
	for (const line of listing.stdout.split('\n')) {
		if (!line.includes(` ${marker}`)) continue;
		const pid = Number(line.trim().split(/\s+/)[0]);
		if (!Number.isInteger(pid) || pid === process.pid || pid === process.ppid) continue;
		killGroup(pid, 'SIGKILL');
		killed++;
	}
	return killed;
}

/** The bytes under a folder (`du`, symlinks not followed), or null when it cannot be added up. */
export function workspaceBytes(folder: string, timeoutMs = 15_000): number | null {
	const result = spawnSync('/usr/bin/du', ['-sk', folder], { encoding: 'utf8', timeout: timeoutMs });
	if (result.status !== 0 && !result.stdout) return null;
	const kilobytes = Number.parseInt(result.stdout.split(/\s/)[0] ?? '', 10);
	return Number.isFinite(kilobytes) ? kilobytes * 1024 : null;
}
