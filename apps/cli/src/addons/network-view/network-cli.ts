// The network view's CLI body (the `network-view` add-on; daemon.ts is the entry and loads this only while the add-on is on, through
// apps/cli/src/addons/installed.ts): `daemon.ts network on|off|mode|rotate|url` and the `--network` flag of start, up and restart. The user's own
// on/off setting (packages/core/src/integrations/network-view.ts) works exactly as before; the add-on switch only decides whether this exists.
// specs/addons/network-view.md, specs/core/routes-and-security.md, "The network view".

import { type MachineServerIdentity, NETWORK_VIEW_DEFAULT_PORT, type NetworkViewMode, addressInterface, isNetworkPort, isPrivateLanAddress, machineAddresses, networkHostProblem, networkViewAddress, networkViewOnFor, networkViewUrl, readNetworkToken, readNetworkViewSetting, rotateNetworkToken, setNetworkViewMode, turnNetworkViewOff, turnNetworkViewOn } from '@agent-planner/core/integrations/network-view.ts';
import { probeHealth } from '@agent-planner/core/integrations/daemon.ts';
import { machinePort, readMachineInfo } from '@agent-planner/core/integrations/machine-server.ts';
import { appendTraceEvent } from '@agent-planner/core/domain/trace.ts';
import { requireCaller } from '../../cli-caller.ts';

export interface NetworkCliDeps {
	command: string | undefined;
	args: string[];
	caller: Parameters<typeof requireCaller>[0];
	networkRequest: { asked: boolean; host: string | null; port: number; mode: NetworkViewMode; allowPublic: boolean };
	portFlag: { value: string | undefined };
	stateDir: string;
}

export interface NetworkCli {
	networkCommand(): Promise<boolean>;
	networkOn(ids: { session: string; trace: string }): Promise<void>;
	networkOnNow(): Promise<boolean>;
	networkStatus(running: boolean): Promise<{ on: boolean; url: string | null; mode: string | null; problem: string | null }>;
	NETWORK_OFF_LINE: string;
}

export function createNetworkCli({ command, args, caller, networkRequest, portFlag, stateDir }: NetworkCliDeps): NetworkCli {
	// --- the network view (the machine server's; specs/core/routes-and-security.md, "The network view") -------------------------------------------

	const NETWORK_OFF_LINE = 'the network view is off now (a server start never restores it): turn it back on with daemon.ts network on --trace new';
	const NETWORK_WARNING = 'warning: plain HTTP, so use it on a trusted network only; anyone with this link controls your Claude sessions from that network (daemon.ts network rotate logs every browser out)';

	/** The machine server's pid and start nonce (server.json) while it answers, or null. */
	async function runningMachine(): Promise<MachineServerIdentity | null> {
		if (!(await probeHealth(machinePort(), 1500)).machine) return null;
		const info = readMachineInfo();
		return info ? { pid: info.pid, nonce: info.nonce ?? null } : null;
	}

	/** Whether the running machine server has the network view turned on. */
	async function networkOnNow(): Promise<boolean> {
		return networkViewOnFor(readNetworkViewSetting(), await runningMachine());
	}

	/** The network view as the running machine server reports it (GET /api/network-view on loopback), or as the setting says when it does not answer. */
	async function networkStatus(running: boolean): Promise<{ on: boolean; url: string | null; mode: string | null; problem: string | null }> {
		if (running) {
			try {
				const res = await fetch(`http://127.0.0.1:${machinePort()}/api/network-view`, { signal: AbortSignal.timeout(1500), redirect: 'error' });
				const reply = (await res.json()) as { network?: { on: boolean; url: string | null; mode: string | null; problem: string | null } | null };
				if (reply.network) return reply.network;
			} catch {
				// an older server without the route: fall through to the setting
			}
		}
		return { on: false, url: null, mode: null, problem: running ? null : 'the machine server is not running' };
	}

	/** Turns the network view on for the running machine server and prints its link, then waits for the server to say whether it listens. */
	async function networkOn({ session, trace }: { session: string; trace: string }): Promise<void> {
		if (!isNetworkPort(networkRequest.port)) throw new Error(`--port must be a port from 1024 to 65535 (got ${portFlag.value})`);
		if (networkRequest.port === machinePort()) throw new Error(`--port ${networkRequest.port} is the machine server's own port: pick another (the default is ${NETWORK_VIEW_DEFAULT_PORT})`);
		const { allowPublic } = networkRequest;
		const hostProblem = networkRequest.host === null ? null : networkHostProblem(networkRequest.host, { allowPublic });
		if (hostProblem) throw new Error(hostProblem);
		// The address before anything is written: with no --host, the first private LAN address (or, with --allow-public, the first other one).
		const address = networkViewAddress({ on: true, host: networkRequest.host, port: networkRequest.port, mode: networkRequest.mode, allowPublic, serverPid: null, serverNonce: null });
		if (!address) {
			const others = machineAddresses().external.map((ip) => `${ip} (${addressInterface(ip) ?? '?'})`);
			throw new Error(`this machine has no private LAN address to serve on${others.length ? `; its other addresses: ${others.join(', ')}: name one with --host <ip> --allow-public if you mean it` : ': name one with --host <ip>'}`);
		}
		const server = await runningMachine();
		if (server?.pid == null) throw new Error('the machine server is not running: start it with the view on, daemon.ts start --network --trace new');
		if (!server.nonce) throw new Error('the machine server was started before the network view needed its start nonce: restart it (daemon.ts restart --network --trace new)');
		const { setting, token } = turnNetworkViewOn({ host: networkRequest.host, port: networkRequest.port, mode: networkRequest.mode, allowPublic, server: { pid: server.pid, nonce: server.nonce } });
		appendTraceEvent(stateDir, { trace, plan: null, actor: 'agent', session, action: 'daemon.network', target: 'network-view', detail: `on ${setting.mode} ${address.host}:${address.port}${allowPublic ? ' allow-public' : ''}` });
		console.log(NETWORK_WARNING);
		console.log(`binds ${address.host}:${address.port} on interface ${addressInterface(address.host) ?? 'unknown'} (${isPrivateLanAddress(address.host) ? 'a private LAN address' : machineAddresses().loopback.includes(address.host) ? 'loopback: no other device reaches it' : 'not a private LAN address: allowed by --allow-public'})`);
		for (let attempt = 0; attempt < 40; attempt += 1) {
			const status = await networkStatus(true);
			if (status.on) return void console.log(`network view on (${setting.mode}): ${networkViewUrl(address, token)}  (trace ${trace})`);
			if (status.problem && status.problem !== 'starting') throw new Error(`the network view did not start: ${status.problem}`);
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
		throw new Error('the machine server did not open the network view within 10 seconds: see its log, or run daemon.ts status');
	}

	/** daemon.ts network on|off|rotate|url. -> whether the command was one of them. */
	async function networkCommand(): Promise<boolean> {
		if (command !== 'network') return false;
		const [action] = args;
		if (action === 'url') {
			const setting = readNetworkViewSetting();
			const token = readNetworkToken();
			const address = networkViewOnFor(setting, await runningMachine()) ? networkViewAddress(setting) : null;
			if (!address || !token) {
				console.log('the network view is off: turn it on with daemon.ts network on --trace new');
				return true;
			}
			console.log(NETWORK_WARNING);
			console.log(networkViewUrl(address, token));
			return true;
		}
		const modeValue = args[1];
		if ((action !== 'on' && action !== 'off' && action !== 'rotate' && action !== 'mode') || (action === 'mode' && modeValue !== 'full' && modeValue !== 'read-only')) {
			console.error('usage: daemon.ts network on [--read-only] [--host <ip>] [--allow-public] [--port <port>] | off | rotate | mode full|read-only --trace new, or daemon.ts network url');
			process.exit(2);
		}
		const ids = requireCaller(caller);
		if (action === 'on') await networkOn(ids);
		else if (action === 'mode') {
			const mode: NetworkViewMode = modeValue === 'read-only' ? 'read-only' : 'full';
			if (!networkViewOnFor(readNetworkViewSetting(), await runningMachine())) throw new Error(`the network view is off: turn it on in that mode with daemon.ts network on${mode === 'read-only' ? ' --read-only' : ''} --trace new`);
			setNetworkViewMode(mode);
			appendTraceEvent(stateDir, { trace: ids.trace, plan: null, actor: 'agent', session: ids.session, action: 'daemon.network', target: 'network-view', detail: `mode ${mode}` });
			console.log(`network view mode: ${mode}; the machine server reopens it within seconds, and open network pages reconnect  (trace ${ids.trace})`);
		}
		else if (action === 'off') {
			const wasOn = turnNetworkViewOff();
			appendTraceEvent(stateDir, { trace: ids.trace, plan: null, actor: 'agent', session: ids.session, action: 'daemon.network', target: 'network-view', detail: 'off' });
			console.log(`${wasOn ? 'network view off' : 'the network view was already off'}: the machine server closes it within seconds; the token is kept for the next on (daemon.ts network rotate makes a new one)  (trace ${ids.trace})`);
		} else {
			const token = rotateNetworkToken();
			appendTraceEvent(stateDir, { trace: ids.trace, plan: null, actor: 'agent', session: ids.session, action: 'daemon.network', target: 'network-view', detail: 'rotate' });
			const setting = readNetworkViewSetting();
			const address = networkViewOnFor(setting, await runningMachine()) ? networkViewAddress(setting) : null;
			console.log(`new token: every network browser is logged out within seconds${address ? `; the new link: ${networkViewUrl(address, token)}` : '; the next daemon.ts network on uses it'}  (trace ${ids.trace})`);
		}
		return true;
	}

	return { networkCommand, networkOn, networkOnNow, networkStatus, NETWORK_OFF_LINE };
}
