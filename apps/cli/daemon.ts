#!/usr/bin/env bun
// Control the dashboard daemon. It is not a system service: it lives with the main Claude session
// (the SessionStart hook starts it, the main session's SessionEnd hook stops it).
//
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts status
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts up          (the full start: install deps and build the UI if missing, then start;
//                                                          with DASHBOARD_HEADLESS=on or `set headless on` it also installs the chat engine's Agent SDK)
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts start | stop | restart
//   up | start | restart take --transport auto|orca|tmux (how the dashboard reaches the main session's
//                                                          terminal; see specs/core/terminal-and-chat.md "Terminal transports")
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts set transport auto|orca|tmux --trace new   (the default for later starts)
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts set auto-nudge on|off --trace new   (type "pick up" into the main
//                                                          session by itself when an item reaches pickup)
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts set open-browser on|off --trace new (open the UI when it starts)
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts set headless|chat|nudge|session-start on|off, claude-bin <path>, peer-poll-ms <ms> --trace new
//     (this dashboard's own switches on the machine server, plan j-one-port D7; a server of one data folder reads them from its environment)
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts network on [--read-only] [--host <ip>] [--allow-public] [--port <port>] --trace new
//                                                          (the machine server's network view, on the Mac's private LAN address: off by
//                                                          default, on only when asked, never restored by a restart; a public, CGNAT or VPN
//                                                          address only with --allow-public; specs/core/routes-and-security.md, "The network view")
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts network off | rotate --trace new     (rotate: a new token, every network browser logged out)
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts network mode full|read-only --trace new (read-only: the server refuses every write and input)
//   bun $AGENT_PLANNER_HOME/apps/cli/daemon.ts network url                          (the link with its token)
//   start | up | restart take --network [--read-only] [--host <ip>] [--allow-public] [--port <port>] (turn it on once the machine server runs;
//                                                          needs --trace new)
// DASHBOARD_PORT, DASHBOARD_HOOK_STATE_DIR override the port and the folder holding daemon.json.
// A repo on the machine's list of dashboards is served by the machine server (one port for every listed dashboard, plan j-one-port): status,
// up, start, stop and restart act on it (its record and log next to the list; AGENT_PLANNER_SERVER_PORT moves its port), and stop and
// restart are refused while another listed dashboard has a live main session, unless --force. A repo not on the list keeps its own server.

import { spawnSync } from 'node:child_process';
import { DEFAULT_PORT, SETTING_NAMES, SETTING_USAGE, TRANSPORT_VALUES, daemonPaths, ensureRunning, isTransportMode, probeHealth, processAlive, readDaemonInfo, readSettings, serverUp, setupSteps, stopServer, writeSetting } from '@agent-planner/core/integrations/daemon.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { ensureMachineServer, listedEntryOf, machineDashboardUrl, machinePaths, machinePort, readMachineInfo, stopMachineServer } from '@agent-planner/core/integrations/machine-server.ts';
import { NETWORK_VIEW_DEFAULT_PORT, type NetworkViewMode } from '@agent-planner/core/integrations/network-view.ts';
import { networkViewRefusal, runNetworkViewCli } from './src/addons/installed.ts';
import { linkedWorktreeRefusal } from './src/main-checkout-guard.ts';
import { requireCaller } from './src/cli-caller.ts';
import { appendTraceEvent, parseCaller } from '@agent-planner/core/domain/trace.ts';

const dashboardDir = HOME_DIR;
const stateDir = runtimeDir();
const port = Number(process.env.DASHBOARD_PORT || DEFAULT_PORT);
const [command, ...rawArgs] = process.argv.slice(2);
const caller = parseCaller(rawArgs);
const transportAt = caller.args.indexOf('--transport');
const transport = transportAt === -1 ? undefined : caller.args[transportAt + 1];
if (transport !== undefined && !isTransportMode(transport)) {
	console.error(`--transport must be one of ${TRANSPORT_VALUES.join(', ')}`);
	process.exit(2);
}
const withoutTransport = transportAt === -1 ? caller.args : caller.args.filter((_, index) => index !== transportAt && index !== transportAt + 1);
const force = withoutTransport.includes('--force');
/** A flag with a value (`--host <ip>`), taken out of the arguments. */
const takeValue = (list: string[], flag: string): { value: string | undefined; rest: string[] } => {
	const at = list.indexOf(flag);
	if (at === -1) return { value: undefined, rest: list };
	const value = list[at + 1];
	if (value === undefined || value.startsWith('--')) {
		console.error(`${flag} needs a value`);
		process.exit(2);
	}
	return { value, rest: list.filter((_, index) => index !== at && index !== at + 1) };
};
const hostFlag = takeValue(withoutTransport, '--host');
const portFlag = takeValue(hostFlag.rest, '--port');
const networkRequest = {
	asked: portFlag.rest.includes('--network'),
	host: hostFlag.value ?? null,
	port: portFlag.value === undefined ? NETWORK_VIEW_DEFAULT_PORT : Number(portFlag.value),
	mode: (portFlag.rest.includes('--read-only') ? 'read-only' : 'full') as NetworkViewMode,
	allowPublic: portFlag.rest.includes('--allow-public'),
};
const args = portFlag.rest.filter((arg) => !['--force', '--network', '--read-only', '--allow-public'].includes(arg));
// The network view is the `network-view` add-on: off, `network` and `--network` exit 3 with the one off line before anything is touched. `network off`
// stays (it only clears the user's own setting, so a later switch-on never restores a view they had turned on).
// restart runs the server from the checkout it is in: a linked worktree is refused (exit 2) before anything is stopped.
const worktreeRefusal = command === 'restart' ? linkedWorktreeRefusal(process.cwd(), 'daemon.ts', [command, ...rawArgs]) : null;
if (worktreeRefusal) {
	console.error(worktreeRefusal);
	process.exit(2);
}
const networkOffLine = networkViewRefusal('daemon.ts network');
if (networkOffLine !== null && ((command === 'network' && args[0] !== 'off') || networkRequest.asked)) {
	console.error(networkOffLine);
	process.exit(3);
}
const networkCli = networkOffLine === null || command === 'network' ? await runNetworkViewCli({ command, args, caller, networkRequest, portFlag, stateDir }) : null;
const networkOnNow = async (): Promise<boolean> => (networkCli ? networkCli.networkOnNow() : false);
const networkOnFor = async (ids: { session: string; trace: string }): Promise<void> => void (await networkCli?.networkOn(ids));
const NETWORK_OFF_ADDON = { on: false, url: null, mode: null, problem: 'the network-view add-on is off' };
const listed = (() => {
	try {
		return listedEntryOf(dataDir());
	} catch {
		return undefined;
	}
})();

/** The machine server's commands, for a repo on the list. -> whether the command was one of them. */
async function machineCommand(entry: NonNullable<typeof listed>): Promise<boolean> {
	if (!['status', 'up', 'start', 'stop', 'restart'].includes(command ?? '')) return false;
	if (transport !== undefined) throw new Error('on the machine server each dashboard keeps its own transport: daemon.ts set transport <mode> --trace new');
	const url = () => machineDashboardUrl(machinePort(), entry.name);
	const stop = async (): Promise<boolean> => {
		const stopped = await stopMachineServer({ force, exceptDataDir: entry.dataDir });
		if ('inUse' in stopped) throw new Error(`not stopped: the machine server also serves ${stopped.inUse.join(', ')}, whose main session${stopped.inUse.length === 1 ? ' is' : 's are'} alive (stopping it closes their pages and chat too): run it again with --force to stop it anyway`);
		return stopped.stopped;
	};
	if (command === 'status') {
		const info = readMachineInfo();
		const running = (await probeHealth(machinePort(), 1500)).machine;
		console.log(JSON.stringify({ mode: 'machine', running, url: url(), pid: info?.pid ?? null, pidAlive: info?.pid ? processAlive(info.pid) : false, startedBy: info?.startedBy ?? null, startedAt: info?.startedAt ?? null, network: networkCli && networkOffLine === null ? await networkCli.networkStatus(running) : NETWORK_OFF_ADDON, settings: readSettings(stateDir), log: machinePaths().log }, null, 2));
	} else if (command === 'up' || command === 'start') {
		const ids = networkRequest.asked ? requireCaller(caller) : null;
		if (command === 'up') runSetupSteps();
		const result = await ensureMachineServer({ startedBy: 'cli' });
		console.log(result.started ? `started the machine server (pid ${result.pid}): ${url()}` : `the machine server is already running: ${url()}`);
		if (ids) await networkOnFor(ids);
	} else if (command === 'stop') {
		const wasOn = await networkOnNow();
		const stopped = await stop();
		console.log(stopped ? 'stopped the machine server' : 'nothing to stop (no machine server was started by this tool)');
		if (stopped && wasOn && networkCli) console.log(networkCli.NETWORK_OFF_LINE);
	} else {
		const ids = networkRequest.asked ? requireCaller(caller) : null;
		const wasOn = await networkOnNow();
		await stop();
		const result = await ensureMachineServer({ startedBy: 'cli' });
		console.log(`restarted the machine server (pid ${result.pid}): ${url()}`);
		if (ids) await networkOnFor(ids);
		else if (wasOn && networkCli) console.log(networkCli.NETWORK_OFF_LINE);
	}
	return true;
}

/** First run or any run: make sure dependencies (and, with headless on, the Agent SDK) and the Svelte build exist. */
function runSetupSteps(): void {
	// The SDK is optional: when its install fails the server still starts, and the chat engine says why it is off.
	for (const step of setupSteps({ dashboardDir, stateDir })) {
		console.log(`${step.label}...`);
		const result = spawnSync(process.execPath, step.args, { cwd: dashboardDir, stdio: 'inherit' });
		if (result.status === 0) continue;
		if (!step.optional) throw new Error(`"bun ${step.args.join(' ')}" failed`);
		console.error(`"bun ${step.args.join(' ')}" failed: going on without it`);
	}
}

async function status(): Promise<void> {
	const info = readDaemonInfo(stateDir);
	console.log(JSON.stringify({ running: await serverUp(port), url: `http://127.0.0.1:${port}`, pid: info?.pid ?? null, pidAlive: info?.pid ? processAlive(info.pid) : false, startedBy: info?.startedBy ?? null, startedAt: info?.startedAt ?? null, transport: info?.transport ?? null, settings: readSettings(stateDir), log: daemonPaths(stateDir).log }, null, 2));
}

try {
	if (networkCli && (await networkCli.networkCommand())) {
		// done: the network view's command
	} else if (listed && (await machineCommand(listed))) {
		// done: the machine server's command
	} else if (networkRequest.asked) {
		throw new Error('--network is the machine server\'s: this repo is not on the machine\'s list of dashboards (dashboards.ts add), so its own server has no network view');
	} else if (command === 'status') {
		await status();
	} else if (command === 'up') {
		runSetupSteps();
		const result = await ensureRunning({ stateDir, port, startedBy: 'cli', transport });
		console.log(`${result.started ? 'started' : 'already running'}: http://127.0.0.1:${port}`);
	} else if (command === 'start') {
		const result = await ensureRunning({ stateDir, port, startedBy: 'cli', transport });
		console.log(result.started ? `started on http://127.0.0.1:${port} (pid ${result.pid})` : `already running on http://127.0.0.1:${port}`);
	} else if (command === 'stop') {
		console.log((await stopServer(stateDir)) ? 'stopped' : 'nothing to stop (no server was started by this tool)');
	} else if (command === 'restart') {
		await stopServer(stateDir);
		const result = await ensureRunning({ stateDir, port, startedBy: 'cli', transport });
		console.log(`restarted on http://127.0.0.1:${port} (pid ${result.pid})`);
	} else if (command === 'set') {
		const [name, value] = args;
		if (name === undefined || value === undefined || !SETTING_NAMES.some((known) => known === name)) {
			console.error(`usage: daemon.ts set ${SETTING_USAGE}   --trace new [--session <id>]`);
			process.exit(2);
		}
		const { session, trace } = requireCaller(caller);
		try {
			writeSetting(stateDir, name, name === 'auto-nudge' || name === 'open-browser' ? value === 'on' : value);
		} catch (err) {
			console.error(errorMessage(err));
			process.exit(2);
		}
		appendTraceEvent(stateDir, { trace, plan: null, actor: 'agent', session, action: 'daemon.setting', target: name, detail: value });
		console.log(`${name}: ${value}  (trace ${trace}); the running server reads it within seconds${name === 'transport' ? ' (the transport is read at start: run daemon.ts restart)' : ''}`);
	} else {
		console.error(`usage: daemon.ts status | up | start | stop | restart [--transport auto|orca|tmux] [--force] [--network [--read-only] [--host <ip>] [--allow-public] [--port <port>]] | set ${SETTING_USAGE} | network on|off|rotate|url  (set, network and --network need --trace new)`);
		process.exit(2);
	}
} catch (err) {
	console.error(errorMessage(err));
	process.exit(1);
}
