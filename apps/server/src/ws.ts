// WebSocket (/ws?plan=<id> for a plan page, /ws?project=<id> for a project page, each under its dashboard's /d/<name>/ on the machine server): a
// one-way push channel, same Host/Origin rules as the HTTP side (on the network view's listener, its gate: addons/network-view/gate.ts). It takes no input
// but `ping`.

import { createRequire } from 'node:module';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocketServer } from 'ws';
import { errorCode } from '@agent-planner/core/storage/fs-safe.ts';
import type { WsClient } from './types.ts';
import { pageFromQuery } from './page-ref.ts';
import type { DashboardContext } from './context.ts';
import { MAX_WS_CLIENTS } from './config.ts';
import { composePayload, composeProjectPayload } from './payload.ts';

import type { Admission } from './listener.ts';

/**
 * `admit` checks an upgrade before anything else (the loopback Host check, or the network view's gate); `dashboardOf` names the dashboard it
 * is for (null: none, refused 404); `readOnly` marks its sockets as the read-only network view's (chat pushes then carry no card ids).
 * -> what stops the ping timer (the network view's listener closes and reopens).
 */
export function attachWebSocket(server: Server, { admit, dashboardOf, readOnly }: { admit: (req: IncomingMessage) => Admission; dashboardOf: (req: IncomingMessage) => DashboardContext | null; readOnly: boolean }): () => void {
	// This server's own sockets: its ping touches only these (each listener pings its own).
	const sockets = new Set<WsClient>();
	const wss = ((): WebSocketServer | null => {
		try {
			// `ws` is optional (realtime falls back to SSE without it), so it is required at run time instead of imported.
			const wsModule: typeof import('ws') = createRequire(import.meta.url)('ws');
			return new wsModule.WebSocketServer({ noServer: true, maxPayload: 256, perMessageDeflate: false });
		} catch (err) {
			if (errorCode(err) !== 'MODULE_NOT_FOUND') throw err;
			console.error('[dashboard] ws not installed; realtime falls back to SSE');
			return null;
		}
	})();

	function refuseUpgrade(socket: Duplex, status: string): void {
		socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
		socket.destroy();
	}

	server.on('upgrade', (req, socket, head) => {
		if (!wss) return refuseUpgrade(socket, '404 Not Found');
		const admission = admit(req);
		if (!admission.ok) return refuseUpgrade(socket, `${admission.status} ${admission.message}`);
		// The dashboard first: for /d/<name>/ws it rewrites req.url to /ws.
		const ctx = dashboardOf(req);
		if (!ctx) return refuseUpgrade(socket, '404 Not Found');
		let upgradeUrl: URL;
		try {
			upgradeUrl = new URL(req.url ?? '', `http://${req.headers.host}`);
		} catch {
			return refuseUpgrade(socket, '400 Bad Request');
		}
		if (upgradeUrl.pathname !== '/ws') return refuseUpgrade(socket, '404 Not Found');
		const plan = pageFromQuery(ctx, upgradeUrl.searchParams);
		if (!plan) return refuseUpgrade(socket, '404 Not Found');
		if (req.headers.origin !== `http://${req.headers.host}`) return refuseUpgrade(socket, '403 Forbidden');
		if (ctx.wsClients.size >= MAX_WS_CLIENTS) return refuseUpgrade(socket, '503 Service Unavailable');
		wss.handleUpgrade(req, socket, head, (socketOpened) => {
			const ws: WsClient = Object.assign(socketOpened, { planId: plan.id, isAlive: true, readOnly });
			ctx.wsClients.add(ws);
			sockets.add(ws);
			ws.on('pong', () => {
				ws.isAlive = true;
			});
			ws.on('message', (data, isBinary) => {
				if (!isBinary && data.toString() === 'ping') ws.send('pong');
			});
			const forget = () => {
				ctx.wsClients.delete(ws);
				sockets.delete(ws);
			};
			ws.on('close', forget);
			ws.on('error', forget);
			ws.send(JSON.stringify(plan.project ? { type: 'project', payload: composeProjectPayload(plan) } : { type: 'snapshot', payload: composePayload(plan) }));
		});
	});

	// Protocol-level ping every 15s; a socket that missed the previous one is dropped (its close event takes it off its dashboard).
	const ping = setInterval(() => {
		for (const ws of sockets) {
			if (!ws.isAlive) {
				ws.terminate();
				sockets.delete(ws);
				continue;
			}
			ws.isAlive = false;
			ws.ping();
		}
	}, 15000);
	ping.unref();
	return () => clearInterval(ping);
}
