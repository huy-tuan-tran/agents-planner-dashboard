// How a request names the dashboard it is for: the path prefix /d/<name>/ in front of every route a dashboard has (its pages, /api, /events,
// /ws, /chat-visual), with <name> one of the machine list's names (DASHBOARD_NAME_RE, so it never escapes the path). A server started for one
// data folder (single mode) serves its one dashboard unprefixed, as before; the machine server needs the prefix, and serves only the shared
// static files (the page app, its stylesheet, the vendor libraries) and its home page without one.

import type { IncomingMessage } from 'node:http';
import { DASHBOARD_NAME_RE } from '@agent-planner/core/storage/dashboard-list.ts';
import type { DashboardContext } from './context.ts';
import type { DashboardRegistry } from './registry.ts';

/** single: one dashboard, named '', unprefixed routes. machine: one dashboard per listed data folder, each under /d/<name>/. */
export type ServerMode = 'single' | 'machine';

/** What a request is for: one dashboard, the machine server itself (an unprefixed request in machine mode), or no dashboard served here. */
export type RequestTarget = { kind: 'dashboard'; ctx: DashboardContext } | { kind: 'machine' } | { kind: 'unknown' };

const PREFIX_RE = /^\/d\/([^/?#]*)(.*)$/s;

/** The path a dashboard's own URLs start with: /d/<name>, or '' for single mode's dashboard. */
export const dashboardBase = (ctx: DashboardContext): string => (ctx.name ? `/d/${ctx.name}` : '');

/**
 * Finds the dashboard a request names and, for a prefixed one, rewrites `req.url` to the route inside it (/d/a/api/plans -> /api/plans, /d/a ->
 * /), so the routes never see the prefix. A prefix in single mode, or a name the server does not serve, is `unknown` (the caller answers 404).
 */
export function resolveDashboard(registry: DashboardRegistry, mode: ServerMode, req: IncomingMessage): RequestTarget {
	const match = PREFIX_RE.exec(req.url ?? '');
	if (!match) {
		if (mode === 'machine') return { kind: 'machine' };
		const single = registry.get('');
		return single ? { kind: 'dashboard', ctx: single } : { kind: 'unknown' };
	}
	const [, name = '', rest = ''] = match;
	const ctx = mode === 'machine' && DASHBOARD_NAME_RE.test(name) ? registry.get(name) : undefined;
	if (!ctx) return { kind: 'unknown' };
	req.url = rest.startsWith('/') ? rest : `/${rest}`;
	return { kind: 'dashboard', ctx };
}

/**
 * A POST may name its dashboard in the `x-dashboard` header (the guard in http.ts accepts `1` or a name): a name that is not the dashboard of the
 * path is refused, so a stale tab or a script cannot write into another dashboard by a mistaken prefix. Not a security boundary (one origin
 * serves every dashboard); the Origin check is.
 */
export const headerNamesOtherDashboard = (req: IncomingMessage, ctx: DashboardContext): boolean => {
	const named = req.headers['x-dashboard'];
	return typeof named === 'string' && named !== '1' && named !== ctx.name;
};
