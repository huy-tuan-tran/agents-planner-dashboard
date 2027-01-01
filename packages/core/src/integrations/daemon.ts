// The dashboard "daemon": not a system service. It lives with the main Claude session: the
// SessionStart hook makes sure the server is running (starting it detached if not), and the
// SessionEnd hook of the registered main session stops it again when it was started by a hook.
// Bookkeeping (pid, who started it) is .runtime/daemon.json; behaviour switches (auto-nudge, opening
// the browser) are .runtime/daemon-settings.json, changed with `daemon.ts set`.
// The chat engine's pieces that more than one app needs live here too: the optional Agent SDK (its pin, whether it is installed, the
// install `daemon.ts up` runs) and the chat hosts' sockets, which the server and the hooks probe to tell a live host from a dead one.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { errorCode, readJsonCapped, readJsonFile, writeFileAtomic, realOrResolved } from '../storage/fs-safe.ts';
import { jsonObject, objectFields } from '../storage/json-fields.ts';
import { DASHBOARD_NAME_RE } from '../storage/dashboard-list.ts';
import { HOME_DIR, dataDir } from '../storage/locations.ts';
import { readRegistry, updateRegistry } from '../storage/sessions.ts';
import type { DashboardEntry, DashboardServerState } from '../types/dashboards.ts';
import type { DaemonInfo, DaemonSettings, DaemonStart, DashboardSwitches, MainSessionOwner, SettingName, TransportMode } from '../types/sessions.ts';

export const DASHBOARD_DIR = HOME_DIR;
export const DEFAULT_PORT = 4173;

/**
 * Why a server must not bind `port` for this environment, or null. A data folder under the OS temp folder is a test's (packages/test-support/setup.ts
 * makes one per test process), and a test's server on the real default port 4173 once outlived its test and kept the real dashboard from restarting.
 * Checked before every server start (ensureRunning, ensureMachineServer) and by the server itself (apps/server/server.ts).
 */
export function testServerOnRealPort(port: number, env: NodeJS.ProcessEnv = process.env): string | null {
	const data = env.AGENT_PLANNER_DATA;
	if (port !== DEFAULT_PORT || !data) return null;
	const inside = (folder: string, root: string) => folder === root || folder.startsWith(root + path.sep);
	// Both spellings (macOS /var is /private/var), as a data folder that does not exist yet cannot be resolved.
	const under = [path.resolve(data), realOrResolved(data)].some((folder) => [path.resolve(tmpdir()), realOrResolved(tmpdir())].some((root) => inside(folder, root)));
	if (!under) return null;
	return `refusing to start a dashboard server on the real port ${DEFAULT_PORT} for a data folder under the temp folder (${data}): a test must give its server its own DASHBOARD_PORT`;
}
export const SETTING_NAMES: readonly SettingName[] = ['auto-nudge', 'open-browser', 'transport', 'headless', 'chat', 'nudge', 'session-start', 'claude-bin', 'peer-poll-ms'];
// How the dashboard reaches the main session's terminal: auto = Orca first, then tmux (see packages/core/src/integrations/transports.ts).
export const TRANSPORT_VALUES: readonly TransportMode[] = ['auto', 'orca', 'tmux', 'herdr'];
export const isTransportMode = (value: unknown): value is TransportMode => TRANSPORT_VALUES.some((mode) => mode === value);

const readJson = readJsonFile;

export const daemonPaths = (stateDir: string): { info: string; settings: string; log: string } => ({ info: path.join(stateDir, 'daemon.json'), settings: path.join(stateDir, 'daemon-settings.json'), log: path.join(stateDir, '.daemon.log') });

export function readDaemonInfo(stateDir: string): DaemonInfo | null {
	const info = readJson(daemonPaths(stateDir).info, null);
	// daemon.json is written only by ensureRunning below, so an object is one it wrote; anything else reads like no file.
	return jsonObject(info) ? (info as DaemonInfo) : null;
}

/** Each switch: its key in daemon-settings.json's `switches`, the variable it stands for, and the values `daemon.ts set` takes. */
const SWITCHES = {
	headless: { key: 'headless', variable: 'DASHBOARD_HEADLESS', values: 'on|off' },
	chat: { key: 'chat', variable: 'DASHBOARD_CHAT', values: 'on|off' },
	nudge: { key: 'nudge', variable: 'DASHBOARD_NUDGE', values: 'on|off' },
	'session-start': { key: 'sessionStart', variable: 'DASHBOARD_SESSION_START', values: 'on|off' },
	'claude-bin': { key: 'claudeBin', variable: 'DASHBOARD_CLAUDE_BIN', values: '<absolute path>' },
	'peer-poll-ms': { key: 'peerPollMs', variable: 'DASHBOARD_PEER_POLL_MS', values: '<1000-600000>' },
} as const satisfies Record<string, { key: keyof DashboardSwitches; variable: string; values: string }>;
type SwitchName = keyof typeof SWITCHES;
const isSwitchName = (name: string): name is SwitchName => Object.hasOwn(SWITCHES, name);

/** The variables a dashboard's switches stand for, DASHBOARD_TRANSPORT included (its value is the `transport` setting). */
export const SWITCH_VARIABLES: readonly string[] = [...Object.values(SWITCHES).map((entry) => entry.variable), 'DASHBOARD_TRANSPORT'];

const onOff = (value: unknown): 'on' | 'off' | undefined => (value === 'on' || value === 'off' ? value : undefined);
const PEER_POLL_RANGE = { min: 1000, max: 600_000 };

function readSwitches(saved: Record<string, unknown> | null): DashboardSwitches {
	const switches: DashboardSwitches = {};
	for (const key of ['headless', 'chat', 'nudge', 'sessionStart'] as const) {
		const value = onOff(saved?.[key]);
		if (value) switches[key] = value;
	}
	if (typeof saved?.claudeBin === 'string' && path.isAbsolute(saved.claudeBin)) switches.claudeBin = saved.claudeBin;
	const poll = saved?.peerPollMs;
	if (typeof poll === 'number' && Number.isInteger(poll) && poll >= PEER_POLL_RANGE.min && poll <= PEER_POLL_RANGE.max) switches.peerPollMs = poll;
	return switches;
}

export function readSettings(stateDir: string): DaemonSettings {
	// Each field is checked here; a file that holds no object (JSON null, a number) gives the defaults, like a missing one.
	const saved = objectFields(readJson(daemonPaths(stateDir).settings, {})) ?? {};
	return { autoNudge: saved.autoNudge === true, openBrowser: saved.openBrowser === true, transport: isTransportMode(saved.transport) ? saved.transport : 'auto', switches: readSwitches(objectFields(saved.switches)) };
}

/** What `daemon.ts set <name>` takes, for its usage line: every setting with its values. */
export const SETTING_USAGE = ['auto-nudge|open-browser on|off', `transport ${TRANSPORT_VALUES.join('|')}`, ...Object.entries(SWITCHES).map(([name, entry]) => `${name} ${entry.values}`)].join('  |  ');

/** A switch's value as `daemon.ts set` gives it, checked: the stored value, or the reason it is refused. */
function switchValue(name: SwitchName, value: string): { value: string | number } | { refused: string } {
	if (SWITCHES[name].values === 'on|off') return onOff(value) ? { value } : { refused: `${name} must be on or off` };
	if (name === 'claude-bin') return path.isAbsolute(value) ? { value } : { refused: 'claude-bin must be an absolute path' };
	const ms = Number(value);
	return Number.isInteger(ms) && ms >= PEER_POLL_RANGE.min && ms <= PEER_POLL_RANGE.max ? { value: ms } : { refused: `peer-poll-ms must be a whole number from ${PEER_POLL_RANGE.min} to ${PEER_POLL_RANGE.max}` };
}

export function writeSetting(stateDir: string, name: string, value: string | boolean): void {
	const current = readSettings(stateDir);
	let next: DaemonSettings;
	if (isSwitchName(name)) {
		const checked = switchValue(name, value === true ? 'on' : value === false ? 'off' : value);
		if ('refused' in checked) throw new Error(checked.refused);
		next = { ...current, switches: { ...current.switches, [SWITCHES[name].key]: checked.value } };
	} else {
		const key = name === 'auto-nudge' ? 'autoNudge' : name === 'open-browser' ? 'openBrowser' : name === 'transport' ? 'transport' : null;
		if (!key) throw new Error(`unknown setting "${name}" (known: ${SETTING_NAMES.join(', ')})`);
		if (key === 'transport' && !isTransportMode(value)) throw new Error(`transport must be one of ${TRANSPORT_VALUES.join(', ')}`);
		next = { ...current, [key]: key === 'transport' ? value : Boolean(value) };
	}
	mkdirSync(stateDir, { recursive: true });
	writeFileAtomic(daemonPaths(stateDir).settings, `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * The environment a dashboard's switches make on the machine server: `env` with every switch variable replaced by what the dashboard's own
 * settings say (an unset switch: no variable, its default). A server of one data folder reads its own environment instead.
 */
export function withDashboardSwitches(env: NodeJS.ProcessEnv, settings: DaemonSettings): NodeJS.ProcessEnv {
	const next: NodeJS.ProcessEnv = { ...env };
	for (const variable of SWITCH_VARIABLES) delete next[variable];
	for (const entry of Object.values(SWITCHES)) {
		const value = settings.switches[entry.key];
		if (value !== undefined) next[entry.variable] = String(value);
	}
	next.DASHBOARD_TRANSPORT = settings.transport;
	return next;
}

export function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return errorCode(err) === 'EPERM';
	}
}

export async function serverUp(port: number): Promise<boolean> {
	return (await probeHealth(port, 1500)).answered;
}

/**
 * A dashboard's id: the first 16 hex characters of sha256 of its data folder's real path. GET /api/health answers it, so a client can tell this
 * repo's server from another repo's on the same port.
 */
export function dashboardId(dataDir: string): string {
	return createHash('sha256').update(realPathOfMaybeMissing(dataDir)).digest('hex').slice(0, 16);
}

/** The real path of a folder that may not exist yet: its nearest existing ancestor resolved, the rest appended (so it hashes the same before and after the folder is made). */
function realPathOfMaybeMissing(folder: string): string {
	const missing: string[] = [];
	for (let current = path.resolve(folder); ; current = path.dirname(current)) {
		try {
			return path.join(realpathSync(current), ...missing.reverse());
		} catch {
			if (path.dirname(current) === current) return path.resolve(folder);
			missing.push(path.basename(current));
		}
	}
}

const DASHBOARD_ID_RE = /^[0-9a-f]{16}$/;
const HEALTH_REPLY_MAX_BYTES = 1024;

/**
 * What a health check on a loopback port said: whether a dashboard answered, its id (null for a server from before ids, and for the machine
 * server's own unprefixed check), and whether it is the machine server (one port for every listed dashboard, plan j-one-port).
 */
export interface HealthProbe {
	answered: boolean;
	id: string | null;
	machine: boolean;
}

const NO_ANSWER: HealthProbe = { answered: false, id: null, machine: false };

/**
 * One GET of http://127.0.0.1:<port>/api/health, or with `name` of /d/<name>/api/health (that dashboard on the machine server), within
 * `timeoutMs`, reading at most 1 KB of the reply.
 */
export async function probeHealth(port: number, timeoutMs = 500, name?: string): Promise<HealthProbe> {
	if (name !== undefined && !DASHBOARD_NAME_RE.test(name)) return NO_ANSWER;
	try {
		const res = await fetch(`http://127.0.0.1:${port}${name === undefined ? '' : `/d/${name}`}/api/health`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
		if (!res.ok || !res.body) {
			await res.body?.cancel();
			return NO_ANSWER;
		}
		const reader = res.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > HEALTH_REPLY_MAX_BYTES) {
				await reader.cancel();
				return { answered: true, id: null, machine: false };
			}
			chunks.push(value);
		}
		let reply: Record<string, unknown> | null = null;
		try {
			reply = objectFields(JSON.parse(Buffer.concat(chunks).toString('utf8')));
		} catch {
			// not JSON: something answered that is not a dashboard
		}
		const id = reply?.id;
		return { answered: true, id: typeof id === 'string' && DASHBOARD_ID_RE.test(id) ? id : null, machine: reply?.machine === true };
	} catch {
		return NO_ANSWER;
	}
}

/** The data folder a server started with `env` serves, as dataDir() finds it; the state folder's parent when none is configured. */
function servedDataDir(stateDir: string, env: NodeJS.ProcessEnv): string {
	try {
		return dataDir(env);
	} catch {
		return path.dirname(stateDir);
	}
}

/**
 * Starts the server detached unless this repo's own one already answers on `port`. `transport` (auto|orca|tmux) wins over DASHBOARD_TRANSPORT
 * and the saved setting. A server that answers with another repo's id is refused (throws why); one from before ids is this repo's old server
 * when daemon.json names it, and is restarted; otherwise it is refused too. -> { started, pid, port }
 */
export async function ensureRunning({ stateDir, port = DEFAULT_PORT, startedBy = 'cli', env = process.env, waitMs = 6000, transport }: { stateDir: string; port?: number; startedBy?: string; env?: NodeJS.ProcessEnv; waitMs?: number; transport?: string }): Promise<DaemonStart> {
	const refused = testServerOnRealPort(port, env);
	if (refused) throw new Error(refused);
	const ownId = dashboardId(servedDataDir(stateDir, env));
	const found = await probeHealth(port, 1500);
	if (found.answered && found.id === ownId) return { started: false, pid: readDaemonInfo(stateDir)?.pid ?? null, port };
	if (found.answered && found.id !== null) throw new Error(`port ${port} is taken by another repo's dashboard (id ${found.id}; this repo's is ${ownId}): give this repo its own port (DASHBOARD_PORT in .claude/settings.local.json, or init.ts --port <n>)`);
	if (found.answered) {
		const info = readDaemonInfo(stateDir);
		const ownOldServer = info?.port === port && typeof info.pid === 'number' && processAlive(info.pid);
		if (!ownOldServer) throw new Error(`port ${port} is taken by a dashboard from before dashboard ids that this repo did not start: stop it from the repo that started it (daemon.ts stop), or give this repo its own port`);
		await stopServer(stateDir);
		for (let attempt = 0; attempt < 30 && (await serverUp(port)); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
	}
	mkdirSync(stateDir, { recursive: true });
	const chosen = [transport, env.DASHBOARD_TRANSPORT, readSettings(stateDir).transport].find(isTransportMode) ?? 'auto';
	const log = openSync(daemonPaths(stateDir).log, 'a');
	const child = spawn(process.execPath, [path.join(DASHBOARD_DIR, 'apps', 'server', 'server.ts')], { cwd: DASHBOARD_DIR, env: { ...env, DASHBOARD_PORT: String(port), DASHBOARD_TRANSPORT: chosen }, detached: true, stdio: ['ignore', log, log] });
	child.unref();
	closeSync(log);
	writeFileAtomic(daemonPaths(stateDir).info, `${JSON.stringify({ pid: child.pid, port, startedBy, transport: chosen, startedAt: new Date().toISOString() })}\n`);
	const deadline = Date.now() + waitMs;
	while (Date.now() < deadline) {
		if ((await probeHealth(port, 1500)).id === ownId) return { started: true, pid: child.pid, port };
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`the dashboard server did not come up on port ${port} (see ${daemonPaths(stateDir).log})`);
}

/**
 * A listed dashboard's server as the plans page shows it. On the machine server (several entries on one port) it asks for the entry by name:
 * `running` when /d/<name>/ answers the entry's own id, `port-taken` when that name answers another folder's id. Otherwise the port's own check:
 * `running` when a server of this folder alone answers its id (or, from before ids, its daemon.json names a live process on that port),
 * `stopped` when nothing answers or the machine server is up without serving the entry, `port-taken` when something else answers. `probe: false`
 * (the CLIs, which make no network request) reads daemon.json only and never says `port-taken`.
 */
export async function dashboardServer(entry: Pick<DashboardEntry, 'name' | 'dataDir' | 'port'>, { probe = true, timeoutMs = 500 }: { probe?: boolean; timeoutMs?: number } = {}): Promise<DashboardServerState> {
	const info = objectFields(readJsonCapped(daemonPaths(path.join(entry.dataDir, '.runtime')).info, 4096).value);
	const pidAlive = info?.port === entry.port && typeof info.pid === 'number' && Number.isInteger(info.pid) && info.pid > 0 && processAlive(info.pid);
	if (!probe) return pidAlive ? 'running' : 'stopped';
	const ownId = dashboardId(entry.dataDir);
	const named = await probeHealth(entry.port, timeoutMs, entry.name);
	if (named.answered) return named.id === ownId ? 'running' : 'port-taken';
	const found = await probeHealth(entry.port, timeoutMs);
	if (!found.answered || found.machine) return 'stopped';
	if (found.id === ownId) return 'running';
	return found.id === null && pidAlive ? 'running' : 'port-taken';
}

/** Stops the server this module started (by pid file); never kills anything else. -> boolean */
export async function stopServer(stateDir: string): Promise<boolean> {
	const info = readDaemonInfo(stateDir);
	if (!info?.pid || !processAlive(info.pid)) {
		rmSync(daemonPaths(stateDir).info, { force: true });
		return false;
	}
	process.kill(info.pid, 'SIGTERM');
	for (let attempt = 0; attempt < 50 && processAlive(info.pid); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
	rmSync(daemonPaths(stateDir).info, { force: true });
	return true;
}

// --- the chat engine's Agent SDK (optional) ------------------------------------------------------------------------------
// The server starts without the SDK. Its exact version is pinned in apps/server/package.json under `chatEngineDependencies`, a field package
// managers ignore, so a plain `bun install` never pulls it (nor its 320 MB native binary). `daemon.ts up` installs it only with
// DASHBOARD_HEADLESS=on, with --no-save so package.json and bun.lock stay as they are in git.

export const AGENT_SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';
const VERSION_RE = /^\d+\.\d+\.\d+$/;

/** The exact SDK version apps/server/package.json pins, or null when it pins none. */
export function agentSdkPin(dashboardDir: string = DASHBOARD_DIR): string | null {
	const manifest = objectFields(readJson(path.join(dashboardDir, 'apps', 'server', 'package.json'), null));
	const pinned = objectFields(manifest?.chatEngineDependencies)?.[AGENT_SDK_PACKAGE];
	return typeof pinned === 'string' && VERSION_RE.test(pinned) ? pinned : null;
}

/** The installed SDK as the server would import it: its folder, version and entry file, and the `claude` version it was built with. */
export interface InstalledAgentSdk {
	dir: string;
	version: string;
	entry: string;
	claudeCodeVersion: string | null;
}

/** The SDK found where apps/server resolves packages (its own node_modules, then the root's), or null when it is not installed. */
export function installedAgentSdk(dashboardDir: string = DASHBOARD_DIR): InstalledAgentSdk | null {
	for (const modules of [path.join(dashboardDir, 'apps', 'server', 'node_modules'), path.join(dashboardDir, 'node_modules')]) {
		const dir = path.join(modules, ...AGENT_SDK_PACKAGE.split('/'));
		const manifest = objectFields(readJson(path.join(dir, 'package.json'), null));
		if (typeof manifest?.version !== 'string') continue;
		const rootExport = objectFields(objectFields(manifest.exports)?.['.']);
		const entry = typeof rootExport?.default === 'string' ? rootExport.default : typeof manifest.main === 'string' ? manifest.main : 'sdk.mjs';
		return { dir, version: manifest.version, entry: path.join(dir, entry), claudeCodeVersion: typeof manifest.claudeCodeVersion === 'string' && VERSION_RE.test(manifest.claudeCodeVersion) ? manifest.claudeCodeVersion : null };
	}
	return null;
}

/**
 * The one command that installs the pinned SDK (what an engine-off reason and `bun run test:chat-engine` tell the user to run). `needsVariable`
 * false is for a dashboard whose own headless setting is on (`daemon.ts set headless on`): `up` reads it, so the variable is left out.
 */
export const agentSdkInstallCommand = (dashboardDir: string = DASHBOARD_DIR, { needsVariable = true }: { needsVariable?: boolean } = {}): string =>
	`${needsVariable ? 'DASHBOARD_HEADLESS=on ' : ''}bun ${path.join(dashboardDir, 'apps', 'cli', 'daemon.ts')} up`;

/** `bun add` without the native binaries (optional) and the peers `query()` does not need (Step 0a), leaving package.json and bun.lock alone. */
export const agentSdkInstallArgs = (version: string): string[] => ['add', '--no-save', '--exact', '--omit=optional', '--omit=peer', `${AGENT_SDK_PACKAGE}@${version}`];

/** One thing `daemon.ts up` runs before it starts the server. An optional step that fails is reported and skipped. */
export interface SetupStep {
	label: string;
	args: string[];
	optional: boolean;
}

/**
 * What `daemon.ts up` runs, in order: the dependencies, the Agent SDK (only when headless is on: DASHBOARD_HEADLESS=on, or, with a `stateDir`,
 * the dashboard's own setting in its daemon-settings.json), the UI build. The build runs when the app bundle is missing, or the vendor bundle
 * (dist/vendor/, the chat frames' libraries) is missing while its build config exists.
 */
export function setupSteps({ dashboardDir = DASHBOARD_DIR, env = process.env, exists = existsSync, stateDir }: { dashboardDir?: string; env?: NodeJS.ProcessEnv; exists?: (file: string) => boolean; stateDir?: string } = {}): SetupStep[] {
	const steps: SetupStep[] = [];
	if (!exists(path.join(dashboardDir, 'node_modules', 'ws'))) steps.push({ label: 'installing dependencies', args: ['install'], optional: false });
	const headlessOn = env.DASHBOARD_HEADLESS === 'on' || (stateDir !== undefined && readSettings(stateDir).switches.headless === 'on');
	const pin = headlessOn ? agentSdkPin(dashboardDir) : null;
	if (pin && installedAgentSdk(dashboardDir)?.version !== pin) steps.push({ label: `installing the Agent SDK ${pin} for the chat engine`, args: agentSdkInstallArgs(pin), optional: true });
	const web = path.join(dashboardDir, 'apps', 'web');
	const dist = path.join(web, 'public', 'dist');
	const vendorMissing = exists(path.join(web, 'vite.vendor.config.ts')) && !exists(path.join(dist, 'vendor'));
	if (!exists(path.join(dist, 'app.js')) || vendorMissing) steps.push({ label: 'building the UI', args: ['run', 'build'], optional: false });
	return steps;
}

// --- chat hosts ----------------------------------------------------------------------------------------------------------

// A chat host is keyed by its owner, the plan or project whose main session it runs: `plan:<id>` or `project:<id>`. The key is the file stem of
// its record, socket and log in chat-hosts/. A host started before hosts had owners is keyed by its root plan id alone (`<id>.sock`); the colon
// keeps the two apart, since no plan id holds one. Such a host is still found (legacyChatHostKey) until it stops.
export const chatHostsDir = (stateDir: string): string => path.join(stateDir, 'chat-hosts');
export const chatHostSocket = (stateDir: string, key: string): string => path.join(chatHostsDir(stateDir), `${key}.sock`);

const CHAT_HOST_KEY_RE = /^(plan|project):([a-z0-9][a-z0-9-]{1,39})$/;

/** The key of the host that runs this owner's main session. */
export const chatHostKey = (owner: MainSessionOwner): string => `${owner.kind}:${owner.id}`;

/** The owner a host key names, or null for anything that is not `plan:<id>` or `project:<id>`. */
export function chatHostOwner(key: unknown): MainSessionOwner | null {
	const match = CHAT_HOST_KEY_RE.exec(String(key ?? ''));
	return match?.[1] === 'plan' || match?.[1] === 'project' ? { kind: match[1], id: match[2] ?? '' } : null;
}

/** The key a host of this owner had before hosts had owners: the plan id for a plan, none for a project (projects came later). */
export const legacyChatHostKey = (owner: MainSessionOwner): string | null => (owner.kind === 'plan' ? owner.id : null);

/** Whether the owner's host listens: on its own socket, or (a plan's) on the socket of a host started before hosts had owners. */
export async function chatHostAccepts(stateDir: string, owner: MainSessionOwner): Promise<boolean> {
	if (await socketAccepts(chatHostSocket(stateDir, chatHostKey(owner)))) return true;
	const legacy = legacyChatHostKey(owner);
	return legacy !== null && socketAccepts(chatHostSocket(stateDir, legacy));
}

/**
 * Whether the owner's host is surely gone: every socket it could listen on is refused, missing or not a socket. A connect that fails any other way (a
 * sandbox blocking the socket, a permission error, a timeout) says nothing about the host, so it is never called dead.
 */
export async function chatHostDead(stateDir: string, owner: MainSessionOwner): Promise<boolean> {
	if ((await socketState(chatHostSocket(stateDir, chatHostKey(owner)))) !== 'dead') return false;
	const legacy = legacyChatHostKey(owner);
	return legacy === null || (await socketState(chatHostSocket(stateDir, legacy))) === 'dead';
}

const LEGACY_SOCKET_RE = /^([a-z0-9][a-z0-9-]{1,39})\.sock$/;

/**
 * Why a project's main session may not be registered now, or null. A chat host started before projects existed (keyed by its bare plan id,
 * legacyChatHostKey) still runs that code: its registry writes (parking on stop, putting its pid back) keep only `plans` and `workers`, so
 * they would drop every project's main session. While one listens, every way of registering a project's main session refuses with this:
 * `remind.ts --register-main --project`, a project's chat session, a project's tmux session.
 */
export async function legacyChatHostRefusal(stateDir: string): Promise<string | null> {
	let names: string[] = [];
	try {
		names = readdirSync(chatHostsDir(stateDir));
	} catch {
		return null;
	}
	for (const name of names.sort()) {
		const plan = LEGACY_SOCKET_RE.exec(name)?.[1];
		if (plan && (await socketAccepts(chatHostSocket(stateDir, plan)))) {
			return `plan "${plan}" has a chat session started before projects existed: its host would drop every project's main session from the registry. Stop that chat session first (Stop on plan ${plan}'s page, or Continue in terminal), then try again`;
		}
	}
	return null;
}

/** Whether something listens on the Unix socket: a refused or missing socket is false, as is no answer within `timeoutMs`. */
export async function socketAccepts(socketPath: string, timeoutMs = 1000): Promise<boolean> {
	return (await socketState(socketPath, timeoutMs)) === 'accepts';
}

export type SocketState = 'accepts' | 'dead' | 'unknown';

// Only these mean nobody listens: the socket file is gone, it refuses, or the path holds a file that is no socket (a leftover). A connect a
// sandbox blocks fails with EPERM or EACCES although the host may be alive (a must-fix of the chat sandbox), and a timeout may be a busy host.
const DEAD_SOCKET_CODES = new Set(['ECONNREFUSED', 'ENOENT', 'ENOTSOCK']);

/** A Unix socket's state: it accepts a connection, nobody listens on it (refused or missing), or the connect failed in a way that says neither. */
export function socketState(socketPath: string, timeoutMs = 1000): Promise<SocketState> {
	return new Promise((resolve) => {
		const socket = net.connect({ path: socketPath });
		const done = (state: SocketState) => {
			clearTimeout(timer);
			socket.destroy();
			resolve(state);
		};
		const timer = setTimeout(() => done('unknown'), timeoutMs);
		socket.once('connect', () => done('accepts'));
		socket.once('error', (err: NodeJS.ErrnoException) => done(DEAD_SOCKET_CODES.has(err.code ?? '') ? 'dead' : 'unknown'));
	});
}

/**
 * A crashed chat host leaves its `hostPid` in the registry, and a reused pid could keep that dead host "alive". Every `hostPid` whose host is
 * surely gone (`chatHostDead`: its sockets refused or missing, never merely unreachable) is cleared, under the registry lock and only if the entry still names that pid, for a plan's session and a project's
 * alike. -> what it cleared: the plan ids, and `project:<id>` for projects.
 */
export async function clearStaleChatHosts(stateDir: string): Promise<string[]> {
	const registry = readRegistry(stateDir);
	const candidates = [...Object.entries(registry.plans).map(([id, entry]) => ({ owner: { kind: 'plan' as const, id }, entry })), ...Object.entries(registry.projects).map(([id, entry]) => ({ owner: { kind: 'project' as const, id }, entry }))];
	const stale: { owner: MainSessionOwner; hostPid: number }[] = [];
	for (const { owner, entry } of candidates) {
		if (entry.engine === 'chat' && entry.hostPid != null && (await chatHostDead(stateDir, owner))) stale.push({ owner, hostPid: entry.hostPid });
	}
	if (stale.length === 0) return [];
	const cleared: string[] = [];
	updateRegistry(stateDir, (current) => {
		const plans = { ...current.plans };
		const projects = { ...current.projects };
		for (const { owner, hostPid } of stale) {
			const entries = owner.kind === 'plan' ? plans : projects;
			const entry = entries[owner.id];
			if (entry?.engine !== 'chat' || entry.hostPid !== hostPid) continue;
			const { hostPid: _dead, ...parked } = entry;
			entries[owner.id] = parked;
			cleared.push(owner.kind === 'plan' ? owner.id : chatHostKey(owner));
		}
		return cleared.length ? { ...current, plans, projects } : null;
	});
	return cleared;
}
