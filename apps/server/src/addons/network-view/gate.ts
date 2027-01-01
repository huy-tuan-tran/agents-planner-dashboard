// The network view's gate (the user's request, 2026-12-03; specs/core/routes-and-security.md, "The network view"). The machine server's second
// listener, on the Mac's LAN address, serves the dashboard 1:1 with the loopback listener (mode `full`), or only its pages and read routes
// (mode `read-only`). Before
// any route it checks, in order: the Host header is the listener's own ip:port, a present Origin is its own origin, a cookie holding the
// token passes; otherwise the address must not be locked out for token guesses, and the first visit's ?token= becomes an HttpOnly
// SameSite=Strict cookie and a redirect to the clean URL. Then networkRefusal decides, in one place: a route NETWORK_ROUTES does
// not list is refused, a write only in read-only mode. A write that passes still meets the POST guard of every route (same Origin, the
// x-dashboard header) and its rate limits, as on localhost.

import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { NetworkViewMode } from '@agent-planner/core/integrations/network-view.ts';
import { sendText } from '../../http.ts';
import { NETWORK_LOCAL_ONLY, type NetworkGate, type Refusal } from '../../listener.ts';

export { NETWORK_LOCAL_ONLY };

/** A route of the router as the network listener sees it: `read` (GET, HEAD) or `write` (POST: input, a session started or controlled). */
export type NetworkRouteKind = 'read' | 'write';

/** One route of the router: the path inside a dashboard (or the machine server's own, unprefixed), exact or as a prefix. */
export interface NetworkRoute {
	path: string;
	match: 'exact' | 'prefix';
	kind: NetworkRouteKind;
}

const read = (path: string, match: 'exact' | 'prefix' = 'exact'): NetworkRoute => ({ path, match, kind: 'read' });
const write = (path: string, match: 'exact' | 'prefix' = 'exact'): NetworkRoute => ({ path, match, kind: 'write' });

/**
 * Every route the router (router.ts, ws.ts) has, each a read the network listener serves or a write it refuses. A GET path that is in no
 * entry is refused too (default deny), so a new route stays off the network until it is listed here; apps/server/test/core/network-routes.test.ts
 * fails when the router has a route this table does not list.
 */
export const NETWORK_ROUTES: readonly NetworkRoute[] = [
	// Pages and the static files the shells load.
	read('/'),
	read('/index.html'),
	read('/plan/', 'prefix'),
	read('/project/', 'prefix'),
	read('/plan-page.html'),
	read('/library'),
	read('/app.js'),
	read('/app.css'),
	read('/style.css'),
	read('/vendor/mermaid.js'),
	read('/vendor/chart.js'),
	read('/favicon.ico'),
	// The read API.
	read('/api/health'),
	read('/api/addons'),
	read('/api/dashboards'),
	read('/api/storage'),
	read('/api/handoff'),
	read('/api/network-view'),
	read('/api/projects/found'),
	read('/api/plans'),
	read('/api/projects'),
	read('/api/project'),
	read('/api/autopilot'),
	read('/api/archive'),
	read('/api/task-trail'),
	read('/api/plans/footprint'),
	read('/api/state'),
	read('/events'),
	read('/ws'),
	read('/api/attachments/', 'prefix'),
	read('/api/comment-images/', 'prefix'),
	read('/api/assets/', 'prefix'),
	read('/api/chat-images/', 'prefix'),
	read('/chat-visual/', 'prefix'),
	read('/api/chat'),
	read('/api/review-diff'),
	read('/api/chat-diff'),
	read('/api/commit-diff'),
	read('/api/chat-agent'),
	read('/api/chat/commands'),
	read('/api/chat/conversations'),
	read('/api/chat/screen'),
	read('/api/ask'),
	read('/api/library'),
	read('/api/library/item'),
	read('/api/library/search'),
	// Every write, and every route that sends input to a session or starts or controls one.
	write('/api/comments'),
	write('/api/comments/direct'),
	write('/api/comments/edit'),
	write('/api/comment-images?', 'prefix'),
	write('/api/pickup/nudge'),
	write('/api/chat/send'),
	write('/api/chat/key'),
	write('/api/chat/prompt'),
	write('/api/chat/start'),
	write('/api/chat/control'),
	write('/api/chat/attach?', 'prefix'),
	write('/api/chat/image?', 'prefix'),
	write('/api/chat/clear'),
	write('/api/chat/resume-conversation'),
	write('/api/ask/start'),
	write('/api/ask/answer'),
	write('/api/ask/chat'),
	write('/api/ask/save'),
	write('/api/ask/control'),
	write('/api/ask/main'),
	write('/api/peers/show'),
	write('/api/pending/move'),
	write('/api/pending/click-proof'),
	write('/api/handoff/start'),
	write('/api/pending/complete-session'),
	write('/api/brainstorm/add'),
	write('/api/brainstorm/move'),
	write('/api/brainstorm/transform'),
	write('/api/brainstorm/delete'),
	write('/api/brainstorm/ready'),
	write('/api/data/prune'),
	write('/api/autopilot'),
	write('/api/autopilot/extend'),
	write('/api/plans/status'),
	write('/api/plans/verify-choice'),
	write('/api/plans/delete'),
	write('/api/projects/setup'),
	write('/api/projects/manage'),
	write('/api/session/start'),
	write('/api/session/stop'),
];

/**
 * The path the router will act on: without the query, with `.` and `..` segments resolved the way `new URL` resolves them for the router's GET
 * routes, so `/plan/../api/ask` is checked as `/api/ask` and never matches the `/plan/` prefix.
 */
const routedPath = (target: string): string => {
	try {
		return new URL(target, 'http://network-view.invalid').pathname;
	} catch {
		return target.split(/[?#]/)[0] ?? '';
	}
};

// A `.` or `..` segment, spelled out or percent-encoded (%2e), an encoded slash (%2f) or backslash (%5c), or a raw backslash.
const DOT_SEGMENT_RE = /(^|\/)\.{1,2}(\/|$)|%2e|%2f|%5c|\\/i;

/**
 * Whether the raw path of a request (before its query) holds a dot segment, or an encoded form a later decoder could turn into one: the
 * network listener refuses it outright, so no prefix entry of the table (such as `/plan/`) can stand in for the route the router resolves.
 */
export const hasDotSegment = (target: string): boolean => DOT_SEGMENT_RE.test(target.split(/[?#]/)[0] ?? '');

const matches = (route: NetworkRoute, pathname: string): boolean => (route.match === 'exact' ? pathname === route.path : pathname.startsWith(route.path));

/** The route entry a path falls under, or undefined. `target` is the request's path inside its dashboard, with or without its query. */
export const networkRouteOf = (target: string, kind: NetworkRouteKind): NetworkRoute | undefined => {
	const pathname = kind === 'write' ? target : routedPath(target);
	return NETWORK_ROUTES.find((route) => route.kind === kind && matches(route, pathname));
};

/**
 * Why the network listener refuses a request (method, the path inside its dashboard with its query), or null when it serves it: the one place
 * the network view's refusal is decided. A route not listed is refused in either mode; a write is refused in read-only mode.
 */
export function networkRefusal(method: string | undefined, target: string, mode: NetworkViewMode): string | null {
	if (hasDotSegment(target)) return 'Not served on the network view: a path with a dot segment, or an encoded one';
	if (NETWORK_LOCAL_ONLY.includes(routedPath(target)) || NETWORK_LOCAL_ONLY.includes(target.split(/[?#]/)[0] ?? '')) return 'Only on this Mac: not served on the network view';
	if (method === 'GET' || method === 'HEAD') return networkRouteOf(target, 'read') ? null : 'Not served on the network view';
	if (mode === 'read-only') return 'The network view is read-only';
	return method === 'POST' && networkRouteOf(target, 'write') ? null : 'Not served on the network view';
}

/** The cookie that carries the token after the first visit. */
export const NETWORK_COOKIE = 'apd_network_view';
/** Token guesses (a wrong cookie or ?token=) an address may make in a window before its guesses are answered 429 until the window ends. */
export const NETWORK_FAILURES_MAX = 10;
export const NETWORK_FAILURE_WINDOW_MS = 60_000;
const MAX_TRACKED_ADDRESSES = 1024;

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();
/** Constant-time: both sides are hashed to the same length first, so neither the length nor a prefix of the token leaks through timing. */
export const tokenMatches = (candidate: string, token: string): boolean => timingSafeEqual(digest(candidate), digest(token));

/** The value of one cookie in a Cookie header, or null. */
export function cookieValue(header: string | undefined, name: string): string | null {
	for (const part of (header ?? '').split(';')) {
		const at = part.indexOf('=');
		if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
	}
	return null;
}

export function createNetworkGate({ host, port, token, now = Date.now }: { host: string; port: number; token: string; now?: () => number }): NetworkGate {
	const hostHeader = `${host}:${port}`;
	const origin = `http://${hostHeader}`;
	const failures = new Map<string, { count: number; since: number }>();

	const addressOf = (req: IncomingMessage): string => req.socket.remoteAddress ?? 'unknown';
	const lockedOut = (address: string): boolean => {
		const entry = failures.get(address);
		if (!entry) return false;
		if (now() - entry.since > NETWORK_FAILURE_WINDOW_MS) {
			failures.delete(address);
			return false;
		}
		return entry.count >= NETWORK_FAILURES_MAX;
	};
	const recordFailure = (address: string): void => {
		if (failures.size >= MAX_TRACKED_ADDRESSES && !failures.has(address)) {
			for (const [known, entry] of failures) if (now() - entry.since > NETWORK_FAILURE_WINDOW_MS) failures.delete(known);
			// Still full: forget the oldest, so the map stays bounded.
			if (failures.size >= MAX_TRACKED_ADDRESSES) failures.delete(failures.keys().next().value ?? '');
		}
		const entry = failures.get(address) ?? { count: 0, since: now() };
		entry.count += 1;
		failures.set(address, entry);
	};

	/**
	 * Host and Origin; then a cookie holding the token passes, before the lockout, so a browser that holds it is never locked out by a guesser
	 * behind the same NAT. Otherwise the lockout, which only ever counts token guesses (a wrong cookie or a wrong ?token=). -> the refusal, 'cookie',
	 * or whether the request offered a wrong cookie (a guess) or none.
	 */
	const precheck = (req: IncomingMessage): Refusal | 'cookie' | 'wrong-cookie' | 'no-cookie' => {
		if (req.headers.host !== hostHeader) return { ok: false, status: 400, message: 'Invalid host' };
		if (req.headers.origin !== undefined && req.headers.origin !== origin) return { ok: false, status: 403, message: 'Cross-origin request refused' };
		const cookie = cookieValue(req.headers.cookie, NETWORK_COOKIE);
		if (cookie !== null && tokenMatches(cookie, token)) return 'cookie';
		if (lockedOut(addressOf(req))) return { ok: false, status: 429, message: 'Too many failed attempts: try again later' };
		return cookie !== null ? 'wrong-cookie' : 'no-cookie';
	};

	return {
		origin,
		admit(req, res) {
			const checked = precheck(req);
			if (checked === 'cookie') return true;
			if (typeof checked === 'object') {
				if (checked.status === 429) res.setHeader('retry-after', String(Math.ceil(NETWORK_FAILURE_WINDOW_MS / 1000)));
				sendText(res, checked.status, checked.message);
				return false;
			}
			// The first visit: ?token= on a GET becomes the cookie, and the browser is sent to the same URL without it (so it stays out of the
			// history and of a copied link).
			let url: URL | null = null;
			try {
				url = new URL(req.url ?? '/', origin);
			} catch {
				url = null;
			}
			const offered = url?.searchParams.get('token') ?? null;
			if (url && offered && (req.method === 'GET' || req.method === 'HEAD') && /^\/(?!\/)/.test(req.url ?? '') && tokenMatches(offered, token)) {
				url.searchParams.delete('token');
				res.writeHead(302, { location: `${url.pathname}${url.search}`, 'set-cookie': `${NETWORK_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`, 'cache-control': 'no-store' });
				res.end();
				return false;
			}
			// A guess: a wrong cookie, or a ?token= that did not pass. A request that offers neither (a page load without the link) is not one.
			if (checked === 'wrong-cookie' || offered !== null) recordFailure(addressOf(req));
			sendText(res, 401, 'The network view needs the link with its token: run daemon.ts network url on the Mac that serves it');
			return false;
		},
		admitUpgrade(req) {
			const checked = precheck(req);
			if (checked === 'cookie') return { ok: true };
			if (typeof checked === 'object') return checked;
			if (checked === 'wrong-cookie') recordFailure(addressOf(req));
			return { ok: false, status: 401, message: 'Unauthorized' };
		},
	};
}
