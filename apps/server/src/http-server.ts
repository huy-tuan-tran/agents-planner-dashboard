// The HTTP server of the dashboards one process serves: every request goes through the router with the registry and the mode (single: one
// dashboard, unprefixed; machine: /d/<name>/), the WebSocket upgrade finds its dashboard the same way, and the security headers go on every reply.
// The loopback listener checks its Host in the router; the network view's listener (addons/network-view/listener.ts) puts its gate (addons/network-view/gate.ts) in
// front of the router and of the upgrade.

import { type Server, createServer } from 'node:http';
import { errorCode } from '@agent-planner/core/storage/fs-safe.ts';
import { type ServerMode, resolveDashboard } from './dashboard-path.ts';
import { SECURITY_HEADERS, isAllowedHost, securityHeaders, sendText } from './http.ts';
import { LOOPBACK_ONLY, type Listener, networkViewAllowed } from './listener.ts';
import type { DashboardRegistry } from './registry.ts';
import { route } from './router.ts';
import { attachWebSocket } from './ws.ts';

/** The server, and what stops its timers (the WebSocket ping) when it closes. */
export function createDashboardServer(registry: DashboardRegistry, mode: ServerMode, listener: Listener = LOOPBACK_ONLY): { server: Server; dispose: () => void } {
	const headers = listener.kind === 'network' ? securityHeaders([`ws://${listener.gate.origin.slice('http://'.length)}`]) : SECURITY_HEADERS;
	const server = createServer(async (req, res) => {
		for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
		try {
			// The network-view add-on off: the network listener answers nothing, not even the gate's own 401 or its first-visit cookie.
			if (listener.kind === 'network' && !networkViewAllowed()) return sendText(res, 403, 'Not served on the network view');
			if (listener.kind === 'network' && !listener.gate.admit(req, res)) return;
			await route(registry, mode, req, res, listener);
		} catch (err) {
			// Never echo err.message or a stack: a malformed URL is the client's fault, anything else is ours.
			const malformed = err instanceof TypeError && errorCode(err) === 'ERR_INVALID_URL';
			if (!malformed) console.error('[dashboard] request failed:', err);
			if (res.headersSent) return void res.destroy();
			res.writeHead(malformed ? 400 : 500, { 'content-type': 'text/plain' });
			res.end(malformed ? 'Bad request' : 'Internal server error');
		}
	});
	const dispose = attachWebSocket(server, {
		admit: (req) => {
			if (listener.kind === 'network') return networkViewAllowed() ? listener.gate.admitUpgrade(req) : { ok: false, status: 403, message: 'Not served on the network view' };
			return isAllowedHost(req) ? { ok: true } : { ok: false, status: 404, message: 'Not Found' };
		},
		dashboardOf: (req) => {
			const target = resolveDashboard(registry, mode, req);
			return target.kind === 'dashboard' ? target.ctx : null;
		},
		readOnly: listener.kind === 'network' && listener.mode === 'read-only',
	});
	return { server, dispose };
}
