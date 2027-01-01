// The route table (apps/server/src/route-table.ts) holds exactly the routes the old if-chain in router.ts matched, in its order, with the
// same kind of match; each POST names the body guard its handler runs and each read the router's read guard; every entry names its owner.
// router.ts itself matches no path outside its pre-checks, so a route added there by hand fails here.
// What the routes answer is covered by the e2e suite (e2e/core/hardening.test.ts and the feature tests), which this change leaves as it was.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'bun:test';
import { DASHBOARD_ROUTES, MACHINE_ROUTES, type DashboardRoute, type RouteOwner, readRouteFor, writeRouteFor } from '../../src/route-table.ts';

/** The old chain of routeDashboard, in order: [method, match, path] (a `pattern` route by its page path). */
const OLD_DASHBOARD_CHAIN: readonly (readonly [string, string, string])[] = [
	['POST', 'exact', '/api/comments/direct'],
	['POST', 'exact', '/api/comments'],
	['POST', 'exact', '/api/comments/edit'],
	['POST', 'prefix', '/api/comment-images?'],
	['POST', 'exact', '/api/pickup/nudge'],
	['POST', 'exact', '/api/chat/send'],
	['POST', 'exact', '/api/chat/key'],
	['POST', 'exact', '/api/chat/prompt'],
	['POST', 'exact', '/api/chat/start'],
	['POST', 'exact', '/api/chat/control'],
	['POST', 'prefix', '/api/chat/image?'],
	['POST', 'prefix', '/api/chat/attach?'],
	['POST', 'exact', '/api/chat/clear'],
	['POST', 'exact', '/api/chat/resume-conversation'],
	['POST', 'exact', '/api/ask/start'],
	['POST', 'exact', '/api/ask/answer'],
	['POST', 'exact', '/api/ask/chat'],
	['POST', 'exact', '/api/ask/save'],
	['POST', 'exact', '/api/ask/control'],
	['POST', 'exact', '/api/ask/main'],
	['POST', 'exact', '/api/peers/show'],
	['POST', 'exact', '/api/pending/move'],
	['POST', 'exact', '/api/handoff/start'],
	['POST', 'exact', '/api/pending/click-proof'],
	['POST', 'exact', '/api/pending/complete-session'],
	['POST', 'exact', '/api/data/prune'],
	['POST', 'exact', '/api/brainstorm/add'],
	['POST', 'exact', '/api/brainstorm/move'],
	['POST', 'exact', '/api/brainstorm/transform'],
	['POST', 'exact', '/api/brainstorm/delete'],
	['POST', 'exact', '/api/brainstorm/ready'],
	['POST', 'exact', '/api/autopilot'],
	['POST', 'exact', '/api/autopilot/extend'],
	['POST', 'exact', '/api/plans/status'],
	['POST', 'exact', '/api/plans/verify-choice'],
	['POST', 'exact', '/api/plans/delete'],
	['POST', 'exact', '/api/projects/setup'],
	['POST', 'exact', '/api/projects/manage'],
	['POST', 'exact', '/api/session/start'],
	['POST', 'exact', '/api/session/stop'],
	['GET', 'exact', '/'],
	['GET', 'exact', '/index.html'],
	['GET', 'pattern', '/plan/<id>'],
	['GET', 'pattern', '/project/<id>'],
	['GET', 'exact', '/api/health'],
	['GET', 'exact', '/api/addons'],
	['GET', 'exact', '/api/network-view'],
	['GET', 'exact', '/api/dashboards'],
	['GET', 'exact', '/api/storage'],
	['GET', 'exact', '/api/projects/found'],
	['GET', 'exact', '/api/plans'],
	['GET', 'exact', '/api/projects'],
	['GET', 'exact', '/api/project'],
	['GET', 'exact', '/api/autopilot'],
	['GET', 'exact', '/api/archive'],
	['GET', 'exact', '/api/handoff'],
	['GET', 'exact', '/api/task-trail'],
	['GET', 'exact', '/api/plans/footprint'],
	['GET', 'exact', '/events'],
	['GET', 'exact', '/favicon.ico'],
	['GET', 'exact', '/api/state'],
	['GET', 'prefix', '/api/attachments/'],
	['GET', 'prefix', '/api/comment-images/'],
	['GET', 'prefix', '/api/assets/'],
	['GET', 'prefix', '/api/chat-images/'],
	['GET', 'prefix', '/chat-visual/'],
	['GET', 'exact', '/api/chat'],
	['GET', 'exact', '/api/review-diff'],
	['GET', 'exact', '/api/chat-diff'],
	['GET', 'exact', '/api/commit-diff'],
	['GET', 'exact', '/api/chat-agent'],
	['GET', 'exact', '/api/ask'],
	['GET', 'exact', '/api/chat/commands'],
	['GET', 'exact', '/api/chat/conversations'],
	['GET', 'exact', '/api/chat/screen'],
	// The library's page, moved from the static map to its add-on's route (plan q-addons, q-library).
	['GET', 'exact', '/library'],
	['GET', 'exact', '/api/library'],
	['GET', 'exact', '/api/library/item'],
	['GET', 'exact', '/api/library/search'],
];

/** The old chain of routeMachine, in order (exact pathnames, reads only). */
const OLD_MACHINE_CHAIN = ['/api/health', '/api/network-view', '/api/dashboards', '/api/plans', '/api/library', '/favicon.ico'];

/** The two uploads read raw image bytes (guardedImageBody); every other POST a JSON body (guardedJsonBody). */
const IMAGE_POSTS = ['/api/comment-images?', '/api/chat/attach?', '/api/chat/image?'];

/** The owners by the W8 proposal's inventory; any route not listed is core. */
const ADD_ON_OWNERS: Readonly<Record<string, RouteOwner>> = {
	'POST /api/comments/direct': 'core',
	'POST /api/pickup/nudge': 'core',
	'POST /api/chat/send': 'core',
	'POST /api/chat/key': 'core',
	'POST /api/chat/prompt': 'chat-engine',
	'POST /api/chat/start': 'chat-engine',
	'POST /api/chat/control': 'chat-engine',
	'POST /api/chat/image?': 'core',
	'POST /api/chat/attach?': 'chat-engine',
	'POST /api/chat/clear': 'chat-engine',
	'POST /api/chat/resume-conversation': 'chat-engine',
	'POST /api/ask/start': 'chat-engine',
	'POST /api/ask/answer': 'chat-engine',
	'POST /api/ask/chat': 'chat-engine',
	'POST /api/ask/save': 'chat-engine',
	'POST /api/ask/control': 'chat-engine',
	'POST /api/ask/main': 'chat-engine',
	'POST /api/session/start': 'core',
	'POST /api/session/stop': 'core',
	'POST /api/peers/show': 'peers',
	'POST /api/autopilot': 'autopilot',
	'POST /api/autopilot/extend': 'autopilot',
	'GET /api/autopilot': 'autopilot',
	'GET /api/archive': 'core',
	'POST /api/data/prune': 'core',
	'GET /api/task-trail': 'autopilot',
	'GET /api/network-view': 'network-view',
	'GET /api/chat-images/': 'chat-visuals',
	'GET /chat-visual/': 'chat-visuals',
	'GET /api/chat': 'core',
	'GET /api/chat-agent': 'core',
	'GET /api/ask': 'chat-engine',
	'GET /api/chat/commands': 'core',
	'GET /api/chat/conversations': 'chat-engine',
	'GET /api/chat/screen': 'core',
	'GET /api/review-diff': 'core',
	'GET /api/chat-diff': 'core',
	'GET /api/commit-diff': 'core',
	'GET /library': 'library',
	'GET /api/library': 'library',
	'GET /api/library/item': 'library',
	'GET /api/library/search': 'library',
};

const url = (target: string): URL => new URL(target, 'http://127.0.0.1');
const keyOf = (entry: { method: string; path: string }): string => `${entry.method} ${entry.path}`;

describe('the route table', () => {
	test('the dashboard table is the old chain: the same routes, the same order, the same kind of match', () => {
		assert.deepEqual(
			DASHBOARD_ROUTES.map((entry) => [entry.method, entry.match, entry.path]),
			OLD_DASHBOARD_CHAIN.map((entry) => [...entry]),
		);
	});

	test('the machine table is the old machine chain', () => {
		assert.deepEqual(MACHINE_ROUTES.map((entry) => entry.path), OLD_MACHINE_CHAIN);
		for (const entry of MACHINE_ROUTES) assert.equal(entry.match, 'exact', entry.path);
	});

	test('every POST names the body guard its handler runs, every read the read guard', () => {
		for (const entry of DASHBOARD_ROUTES) {
			const guard = entry.method === 'GET' ? 'read' : IMAGE_POSTS.includes(entry.path) ? 'image-body' : 'json-body';
			assert.equal(entry.guard, guard, keyOf(entry));
		}
		for (const entry of MACHINE_ROUTES) assert.equal(entry.guard, 'read', entry.path);
	});

	test('every entry names its owner: core, or its add-on by the W8 inventory', () => {
		for (const entry of DASHBOARD_ROUTES) assert.equal(entry.owner, ADD_ON_OWNERS[keyOf(entry)] ?? 'core', keyOf(entry));
		const machineOwners = Object.fromEntries(MACHINE_ROUTES.map((entry) => [entry.path, entry.owner]));
		assert.deepEqual(machineOwners, { '/api/health': 'core', '/api/network-view': 'network-view', '/api/dashboards': 'core', '/api/plans': 'core', '/api/library': 'library', '/favicon.ico': 'core' });
	});
});

describe('matching, as the old chain matched', () => {
	const path = (entry: DashboardRoute | undefined): string | undefined => entry?.path;

	test('a POST matches the raw target: exact routes only without a query, the uploads by their prefix', () => {
		for (const [method, match, target] of OLD_DASHBOARD_CHAIN) {
			if (method !== 'POST') continue;
			const sent = match === 'prefix' ? `${target}plan=a` : target;
			assert.equal(path(writeRouteFor(DASHBOARD_ROUTES, sent)), target, sent);
		}
		assert.equal(writeRouteFor(DASHBOARD_ROUTES, '/api/comments?x=1'), undefined, 'the old chain compared req.url as a whole');
		assert.equal(writeRouteFor(DASHBOARD_ROUTES, '/api/comment-images'), undefined, 'the upload prefix includes its `?`');
		assert.equal(writeRouteFor(DASHBOARD_ROUTES, '/api/state'), undefined, 'a read is never a write');
		assert.equal(writeRouteFor(DASHBOARD_ROUTES, undefined), undefined);
	});

	test('a read matches the pathname: exact, prefix, or a page pattern; never a POST route', () => {
		for (const [method, match, target] of OLD_DASHBOARD_CHAIN) {
			if (method !== 'GET' || target === '/') continue;
			const sent = match === 'prefix' ? `${target}a/b` : match === 'pattern' ? target.replace('<id>', 'some-id') : `${target}?plan=a`;
			assert.equal(readRouteFor(DASHBOARD_ROUTES, url(sent))?.entry.path, target, sent);
		}
		assert.equal(readRouteFor(DASHBOARD_ROUTES, url('/plan/some-id/'))?.params?.[1], 'some-id', 'the pattern keeps its capture and a trailing slash');
		assert.equal(readRouteFor(DASHBOARD_ROUTES, url('/plan/a/b')), undefined);
		assert.equal(readRouteFor(DASHBOARD_ROUTES, url('/api/comments')), undefined, 'a POST-only path has no read');
		assert.equal(readRouteFor(DASHBOARD_ROUTES, url('/api/chat/send')), undefined);
	});

	test('/ redirects only with ?plan=; without it the static map serves the page', () => {
		assert.equal(readRouteFor(DASHBOARD_ROUTES, url('/?plan=a'))?.entry.path, '/');
		assert.equal(readRouteFor(DASHBOARD_ROUTES, url('/')), undefined);
		assert.equal(readRouteFor(DASHBOARD_ROUTES, url('/?other=1')), undefined);
	});
});

const routerSource = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'router.ts'), 'utf8');

/**
 * The lines of a router source that match a path themselves: a string starting with `/`, a regex on a path, a startsWith or exec, or the
 * request's url or pathname compared with something. Comment lines are left out.
 */
function handMatchedLines(source: string): string[] {
	const code = source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('//'));
	const matchesAPath = [/['"`]\//, /\/\^\\\//, /\.startsWith\(/, /\.exec\(/, /\b(?:url\.pathname|pathname|req\.url|requestUrl)\s*[!=]==|[!=]==\s*(?:url\.pathname|pathname|req\.url|requestUrl)\b/];
	return code.filter((line) => matchesAPath.some((pattern) => pattern.test(line)));
}

/** The pre-checks router.ts keeps outside the table, each by its whole line. */
const ROUTER_PRE_CHECKS = [
	// The read guard: an origin-form target only.
	"if (!/^\\/(?!\\/)/.test(requestUrl)) return sendText(res, 400, 'Bad request');",
	// The machine server's lookup in its own table.
	'const machineRoute = MACHINE_ROUTES.find((entry) => entry.path === pathname);',
	// The static fallback on the machine server: /library is a dashboard's page, never the home's.
	"if (pathname !== '/library' && (await sendStatic(req, res, pathname))) return;",
];

describe('router.ts matches no route itself', () => {
	test('every line that matches a path is one of its pre-checks: a new route goes in the table', () => {
		for (const line of handMatchedLines(routerSource)) assert.ok(ROUTER_PRE_CHECKS.includes(line), `router.ts matches a path outside the route table: ${line}`);
	});

	test('a route added by hand is caught, in each form', () => {
		const added = [
			"if (req.method === 'POST' && req.url === '/api/new') return handleNew(ctx, req, res);",
			"if (url.pathname === '/api/new') return sendJson(res, 200, {});",
			"if (url.pathname.startsWith('/api/new/')) return sendJson(res, 200, {});",
			'const id = /^\\/thing\\/([^/]+)$/.exec(url.pathname)?.[1];',
			'if (pathname === NEW_PATH) return;',
		];
		for (const line of added) {
			const source = routerSource.replace('\tconst read = readRouteFor(', `\t${line}\n\tconst read = readRouteFor(`);
			assert.notEqual(source, routerSource, 'the scratch copy took the added line');
			const caught = handMatchedLines(source).filter((found) => !ROUTER_PRE_CHECKS.includes(found));
			assert.deepEqual(caught, [line]);
		}
	});
});
