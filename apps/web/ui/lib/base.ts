// The dashboard a page belongs to, and every URL it builds. On the machine server (one port for every dashboard, plan j-one-port) a page lives
// under /d/<name>/ and every route it calls, page it links and stream it opens carries that prefix; a server of one data folder serves its pages
// unprefixed. Every route URL in ui/ goes through url() (apps/web/test/core/dashboard-urls.test.ts); shared files (/app.js, /app.css,
// /style.css, /vendor/*) stay at the root, where the shells load them.

const DASHBOARD_PREFIX_RE = /^\/d\/([a-z0-9][a-z0-9._-]{0,39})(?=\/|$)/;

/** The dashboard prefix of a path (/d/<name>), or '' for an unprefixed one. */
export const dashboardBaseOf = (pathname: string): string => DASHBOARD_PREFIX_RE.exec(pathname)?.[0] ?? '';

/** The dashboard's name in a path, or '' (single mode). */
export const dashboardNameOf = (pathname: string): string => DASHBOARD_PREFIX_RE.exec(pathname)?.[1] ?? '';

/** The page's path inside its dashboard: /d/shop/plan/x -> /plan/x, /d/shop -> /. */
export const pagePathOf = (pathname: string): string => pathname.slice(dashboardBaseOf(pathname).length) || '/';

const here = typeof location === 'undefined' ? '' : location.pathname;

/** This page's dashboard prefix ('' in single mode, and in the unit tests, which have no location). */
export const dashboardBase = dashboardBaseOf(here);
export const dashboardName = dashboardNameOf(here);

/** A route of this page's dashboard: `path` is root-absolute inside it (/api/..., /plan/<id>, /events?...). */
export const url = (path: string): string => `${dashboardBase}${path}`;

/** A link of this page's dashboard (an href url() built) moved into another dashboard of the machine server: its base `/d/<name>` instead. */
export const inDashboard = (base: string, href: string): string => `${base}${href.startsWith(dashboardBase) ? href.slice(dashboardBase.length) : href}`;

/** The machine server's own home: every dashboard it serves. */
export const MACHINE_HOME = '/';

/** The home of another dashboard of the machine server. */
export const dashboardHome = (name: string): string => `/d/${encodeURIComponent(name)}/`;

/** A localStorage key kept apart per dashboard (they share one origin on the machine server); single mode keeps the key as it was. */
export const perDashboardKey = (key: string): string => (dashboardName ? `${key}@${dashboardName}` : key);
