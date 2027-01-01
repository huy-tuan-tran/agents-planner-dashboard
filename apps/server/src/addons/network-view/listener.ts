// The machine server's network listener, started, moved and stopped from the setting `daemon.ts network` writes (packages/core/src/integrations/network-view.ts):
// read on every poll, so turning it on, off, moving it or rotating its token takes effect within seconds. The setting is on only for this
// process's pid and start nonce (machine-server.ts, SERVER_NONCE_ENV), so a server that starts (a restart included, also one that gets the
// old pid) serves no network view until the user turns it on again. A change
// closes the old listener and every connection it holds (pages, event streams, WebSockets), so a rotated token logs every browser out.
// `createServer` is http-server.ts's createDashboardServer, handed in by server.ts (http-server.ts reaches this folder through the gateway, so importing it here would be a cycle, and would make every test that loads the gateway reach http-server.ts in test selection).
// What the listener serves is gate.ts. While the network-view add-on is off (listener.ts, refreshNetworkViewVerdict, called by `allowed` on each poll) it is closed.

import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import { networkHostProblem, networkViewAddress, networkViewOnFor, networkViewUrl, readNetworkToken, readNetworkViewSetting } from '@agent-planner/core/integrations/network-view.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { type Listener, NETWORK_OFF, type NetworkStatus } from '../../listener.ts';
import type { DashboardRegistry } from '../../registry.ts';
import { createNetworkGate } from './gate.ts';

export interface NetworkView {
	status(): NetworkStatus;
	/** Reads the setting again and opens, moves or closes the listener to match. */
	reload(): void;
	close(): void;
}

interface Running {
	key: string;
	server: Server;
	sockets: Set<Socket>;
	status: NetworkStatus;
	dispose: () => void;
}

/** The network view of a machine server on `loopbackPort` (the network port may not be that one). */
export function createNetworkView({ registry, loopbackPort, nonce, allowed, createServer, env = process.env, pid = process.pid, log = console }: { registry: DashboardRegistry; loopbackPort: number; nonce: string | null; allowed: () => boolean; createServer: (registry: DashboardRegistry, mode: 'machine', listener: Listener) => { server: Server; dispose: () => void }; env?: NodeJS.ProcessEnv; pid?: number; log?: Pick<Console, 'log' | 'error'> }): NetworkView {
	let running: Running | null = null;
	let lastKey = '';
	let problem: string | null = null;

	const stop = () => {
		if (!running) return;
		const { server, sockets, dispose } = running;
		running = null;
		dispose();
		server.close();
		for (const socket of sockets) socket.destroy();
	};

	const view: NetworkView = {
		status: () => running?.status ?? { ...NETWORK_OFF, problem },
		reload() {
			const stored = readNetworkViewSetting(env);
			// The add-on switch first: off, the listener is closed whatever the user's own `daemon.ts network` setting says.
			const setting = { ...stored, on: allowed() && networkViewOnFor(stored, { pid, nonce }) };
			const token = readNetworkToken(env);
			const address = networkViewAddress(setting);
			const wanted = !setting.on ? null : !token ? 'no token: turn the network view on again (daemon.ts network on)' : !address ? 'this machine has no private LAN address (a public, CGNAT or VPN one needs --allow-public)' : (networkHostProblem(address.host, { allowPublic: setting.allowPublic }) ?? (address.port === loopbackPort ? `port ${address.port} is the loopback port` : null));
			const key = setting.on && token && address ? `${address.host}:${address.port}:${setting.mode}:${setting.allowPublic}:${createHash('sha256').update(token).digest('hex')}` : `off:${wanted ?? ''}`;
			// The same setting, address and token as the last attempt: nothing to do (a failed bind is not retried until something changes).
			if (key === lastKey) return;
			lastKey = key;
			stop();
			problem = setting.on ? wanted : null;
			if (!setting.on || wanted !== null || !token || !address) return;
			const gate = createNetworkGate({ host: address.host, port: address.port, token });
			const { server, dispose } = createServer(registry, 'machine', { kind: 'network', gate, mode: setting.mode });
			const sockets = new Set<Socket>();
			server.on('connection', (socket: Socket) => {
				sockets.add(socket);
				socket.on('close', () => sockets.delete(socket));
			});
			const current: Running = { key, server, sockets, dispose, status: { on: false, url: null, mode: setting.mode, problem: 'starting' } };
			running = current;
			server.on('error', (err) => {
				if (running !== current) return;
				problem = `cannot listen on ${address.host}:${address.port}: ${errorMessage(err)}`;
				log.error(`[dashboard] network view: ${problem}`);
				stop();
			});
			server.listen(address.port, address.host, () => {
				if (running !== current) return;
				current.status = { on: true, url: networkViewUrl(address), mode: setting.mode, problem: null };
				// The address only: the token never goes to a log.
				log.log(`[dashboard] network view ${networkViewUrl(address)} (${setting.mode})`);
			});
		},
		close: stop,
	};
	return view;
}
