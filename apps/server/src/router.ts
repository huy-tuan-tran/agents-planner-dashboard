// The request router: the checks every request passes, then the route table (route-table.ts), then the static files. POST routes check
// the guards in http.ts; GET routes are read-only. On the network view's listener the gate (addons/network-view/gate.ts) has checked the request before it gets
// here, and networkRefusal below decides which routes it serves.
// While the network-view add-on is off it serves nothing (listener.ts, networkViewAllowed).

import { STATIC_FILES, isAllowedHost, sendJson, sendText, staticBody } from './http.ts';
import { type ServerMode, dashboardBase, headerNamesOtherDashboard, resolveDashboard } from './dashboard-path.ts';
import type { DashboardRegistry } from './registry.ts';
import { DASHBOARD_ROUTES, MACHINE_ROUTES, machineRouteFor, offAddonRouteAt, readRouteFor, writeRouteFor } from './route-table.ts';
import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DashboardContext } from './context.ts';
import { networkRefusal } from './addons/installed.ts';
import { LOOPBACK_ONLY, type Listener, networkViewAllowed } from './listener.ts';
import { appendTraceEvent, withTraceSource } from '@agent-planner/core/domain/trace.ts';

export type { NetworkViewReply } from './route-table.ts';

export async function route(registry: DashboardRegistry, mode: ServerMode, req: IncomingMessage, res: ServerResponse, listener: Listener = LOOPBACK_ONLY): Promise<void> {
	// Host-header check first: the loopback listener is never meant to be reached through a proxy, a DNS-rebinding page, or another vhost.
	// The network view's gate has checked its own Host (its ip:port) already.
	if (listener.kind === 'loopback' && !isAllowedHost(req)) {
		res.writeHead(400, { 'content-type': 'text/plain' });
		res.end('Invalid host');
		return;
	}
	// The network-view add-on off: nothing is served on the network listener, before any route (the core's guard, never the add-on's code).
	if (listener.kind === 'network' && !networkViewAllowed()) return sendText(res, 403, 'Not served on the network view');
	// Then the dashboard the request names (/d/<name>/..., apps/server/src/dashboard-path.ts); the routes below see the path inside it.
	const target = resolveDashboard(registry, mode, req);
	if (target.kind === 'unknown') return sendText(res, 404, 'Unknown dashboard');
	// The network view serves only what networkRefusal lets through (one place, addons/network-view/gate.ts).
	if (listener.kind === 'network') {
		const refused = networkRefusal(req.method, req.url ?? '', listener.mode);
		if (refused) return sendText(res, 403, refused);
	}
	if (target.kind === 'machine') return routeMachine(registry, req, res, listener);
	const { ctx } = target;
	// A write from the network view: one line in the dashboard's own trace, and every line its route writes marked with where it came from.
	if (listener.kind === 'network' && req.method === 'POST') {
		traceNetworkAction(ctx, req);
		return withTraceSource(`network ${req.socket.remoteAddress ?? 'unknown'}`, () => routeDashboard(registry, mode, ctx, req, res, listener));
	}
	return routeDashboard(registry, mode, ctx, req, res, listener);
}

/** A request for one dashboard, its prefix already taken off `req.url`. */
async function routeDashboard(registry: DashboardRegistry, mode: ServerMode, ctx: DashboardContext, req: IncomingMessage, res: ServerResponse, listener: Listener): Promise<void> {
	if (req.method === 'POST' && headerNamesOtherDashboard(req, ctx)) return sendJson(res, 403, { error: 'x-dashboard names another dashboard than the path' });
	const base = dashboardBase(ctx);

	const write = req.method === 'POST' ? writeRouteFor(DASHBOARD_ROUTES, req.url, ctx.dataDir) : undefined;
	if (write) return write.handle({ registry, mode, ctx, req, res, listener });

	// A route of an add-on that is off is not there: any other method of it answers the plain 404 a read of it gets, never a 405.
	if (req.method !== 'GET' && req.method !== 'HEAD' && offAddonRouteAt(DASHBOARD_ROUTES, req.url, ctx.dataDir)) return sendText(res, 404, 'Not found');
	if (req.method !== 'GET' && req.method !== 'HEAD') {
		res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain' });
		res.end('Method not allowed');
		return;
	}

	// A cross-site page must not be able to read dashboard data either: browsers attach Origin to
	// cross-origin (CORS-mode) reads, so a present Origin that is not our own is refused. Same-origin
	// page loads and plain tools (no Origin header) pass. Reads are otherwise blocked only by the
	// browser's same-origin policy, which we no longer rely on alone.
	if (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`) return sendText(res, 403, 'Cross-origin request refused');

	// Origin-form targets only ("//host/x" would parse as a different authority), and the path must decode.
	const requestUrl = req.url ?? '';
	if (!/^\/(?!\/)/.test(requestUrl)) return sendText(res, 400, 'Bad request');
	const url = new URL(requestUrl, `http://${req.headers.host}`);
	try {
		decodeURIComponent(url.pathname);
	} catch {
		return sendText(res, 400, 'Bad request');
	}

	const read = readRouteFor(DASHBOARD_ROUTES, url, ctx.dataDir);
	if (read) {
		await read.entry.handle({ registry, mode, ctx, req, res, listener, url, base, params: read.params });
		return;
	}

	if (await sendStatic(req, res, url.pathname)) return;
	res.writeHead(404, { 'content-type': 'text/plain' });
	res.end('Not found');
}

/** A file of the static map (a page shell, the page app, its stylesheet, a vendor library). -> whether the path is one. */
async function sendStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
	const staticEntry = STATIC_FILES[pathname];
	if (!staticEntry) return false;
	try {
		const body = await staticBody(staticEntry);
		// no-cache: the browser revalidates every time, so a rebuilt app.js can never be mixed with an
		// older app.css from the browser's heuristic cache (that mix breaks the page after an update).
		res.writeHead(200, { 'content-type': staticEntry.type, 'cache-control': staticEntry.cache ?? 'no-cache' });
		res.end(req.method === 'HEAD' ? undefined : body);
	} catch {
		res.writeHead(500, { 'content-type': 'text/plain' });
		res.end('Failed to read static asset');
	}
	return true;
}

/**
 * An unprefixed request on the machine server: only reads, and only the shared static files (the page shells load /app.js, /app.css and
 * /style.css from the root whichever dashboard they show) and the home page; everything a dashboard has is under /d/<name>/.
 */
async function routeMachine(registry: DashboardRegistry, req: IncomingMessage, res: ServerResponse, listener: Listener): Promise<void> {
	if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 404, 'Not found: name the dashboard (/d/<name>/)');
	if (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`) return sendText(res, 403, 'Cross-origin request refused');
	const pathname = (req.url ?? '').split(/[?#]/)[0] ?? '';
	const machineRoute = machineRouteFor(MACHINE_ROUTES, pathname);
	if (machineRoute) return machineRoute.handle({ registry, req, res, listener });
	if (await sendStatic(req, res, pathname)) return;
	sendText(res, 404, 'Not found: name the dashboard (/d/<name>/)');
}

/**
 * Every write the network view lets through leaves a trace line with the address it came from (before its route runs, so one its route
 * refuses shows too), so the user can see what was done from another device. The path only, never the query or the body.
 */
function traceNetworkAction(ctx: DashboardContext, req: IncomingMessage): void {
	const pathname = (req.url ?? '').split(/[?#]/)[0] ?? '';
	mkdirSync(ctx.stateDir, { recursive: true });
	appendTraceEvent(ctx.stateDir, { trace: 'tr_network', plan: null, actor: 'user', session: null, action: 'network.request', target: pathname.slice(0, 120), detail: `${req.method ?? ''} from ${req.socket.remoteAddress ?? 'unknown'}` });
}
