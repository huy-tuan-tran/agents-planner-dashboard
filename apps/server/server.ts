#!/usr/bin/env bun
// The dashboard server's entry point: it creates the HTTP server, wires the routes (src/router.ts), the realtime push (WebSocket at
// /ws, SSE at /events as the fallback), and the dashboards it serves (src/registry.ts: their plan and git polling, repo watch and daemon tick), and binds
// 127.0.0.1 only. What each route may read or write, and why, is in specs/core/routes-and-security.md; what the page shows and where it
// comes from is in specs/core/overview.md, and every switch this process reads is listed there ("Switches"). The machine server also runs the
// network view the user turns on (daemon.ts network; src/addons/network-view/listener.ts): a second listener on the Mac's LAN address, never 0.0.0.0.

import { DOCS_POLL_MS, HOST, PORT } from './src/config.ts';
import { createMachineRegistry, scrubMachineEnv } from './src/machine.ts';
import { singleModeContext } from './src/context.ts';
import { createDashboardServer } from './src/http-server.ts';
import { createNetworkView } from './src/addons/installed.ts';
import { refreshNetworkViewVerdict } from './src/listener.ts';
import { broadcastAll, refreshUiBuild } from './src/payload.ts';
import { createRegistry, startOptionsFromEnv } from './src/registry.ts';
import { transportModeOf } from './src/switches.ts';
import { DELEGATED_ENV } from '@agent-planner/core/domain/delegate-guard.ts';
import { AGENT_DRIVEN_ENV } from '@agent-planner/core/integrations/claude-env.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { testServerOnRealPort } from '@agent-planner/core/integrations/daemon.ts';
import { SERVER_NONCE_ENV } from '@agent-planner/core/integrations/machine-server.ts';

// Single mode (the default): one dashboard, its folders from the environment, loaded and started at once. --machine: the machine server, one
// port for every dashboard on the machine's list (src/machine.ts), with the starting project's folders scrubbed from the environment first.
const refusedPort = testServerOnRealPort(PORT);
if (refusedPort) {
	console.error(`[dashboard] ${refusedPort}`);
	process.exit(1);
}
const machineMode = process.argv.includes('--machine');
// The start nonce the CLI wrote to server.json beside this pid (machine-server.ts): read once, and kept from every process this server starts.
const serverNonce = process.env[SERVER_NONCE_ENV] ?? null;
delete process.env[SERVER_NONCE_ENV];
// A delegated session's hook or daemon.ts may have started this server; the sessions it starts are not that delegate's, nor agent-driven.
if (process.env[DELEGATED_ENV]) for (const name of [DELEGATED_ENV, AGENT_DRIVEN_ENV, 'CLAUDE_CODE_SESSION_ID']) delete process.env[name];
if (machineMode) scrubMachineEnv();
const machine = machineMode ? createMachineRegistry({ startOptions: startOptionsFromEnv }) : null;
const registry = machine ?? createRegistry();
const singleContext = machine ? null : singleModeContext();
const single = singleContext ? registry.add(singleContext, startOptionsFromEnv(singleContext)) : null;

const networkView = machine ? createNetworkView({ registry: machine, loopbackPort: PORT, nonce: serverNonce, allowed: () => refreshNetworkViewVerdict(machine), createServer: createDashboardServer }) : null;
const { server } = createDashboardServer(registry, machineMode ? 'machine' : 'single', networkView ? { kind: 'loopback', networkStatus: () => networkView.status() } : undefined);
if (machine) {
	setInterval(() => machine.reloadList(), DOCS_POLL_MS);
	setInterval(() => machine.keepAlive(), DOCS_POLL_MS);
	machine.keepAlive();
}

process.on('unhandledRejection', (reason) => console.error('[dashboard] unhandled rejection:', reason));
process.on('uncaughtException', (err) => console.error('[dashboard] uncaught exception:', err));

// A server that cannot bind its port serves nothing: it exits, so its daemon.json never names a live process with no port (EADDRINUSE when
// another dashboard or the harness eval's stand-in holds it). The uncaughtException handler above would otherwise keep it alive.
let listening = false;
server.on('error', (err) => {
	if (listening) return void console.error('[dashboard] server error:', err);
	console.error(`[dashboard] cannot listen on ${HOST}:${PORT}: ${errorMessage(err)}`);
	process.exit(1);
});
server.listen(PORT, HOST, () => {
	listening = true;
	// The network view opens once the loopback port is ours, and follows its setting on the poll.
	if (networkView) {
		networkView.reload();
		setInterval(() => networkView.reload(), DOCS_POLL_MS);
	}
	console.log(single ? `[dashboard] http://${HOST}:${PORT} (repo: ${single.repoRoot}, terminal transport: ${transportModeOf(single)})` : `[dashboard] machine server http://${HOST}:${PORT} (${machine?.listed().length ?? 0} dashboards listed)`);
});

refreshUiBuild();
// Open pages only hear from the server when data changes, so a new build is pushed to every dashboard's pages.
setInterval(() => {
	if (refreshUiBuild()) for (const dashboard of registry.list()) broadcastAll(dashboard);
}, 2000);
