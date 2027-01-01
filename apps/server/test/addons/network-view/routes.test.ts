// The network view's route table (apps/server/src/addons/network-view/gate.ts): every route the router and the WebSocket have is in NETWORK_ROUTES, as a
// read or a write, so none reaches the network listener unlisted; and networkRefusal, the one place the refusal is decided, serves every read
// in both modes, every write in full mode only, and nothing it does not list. e2e/core/network-view.test.ts walks the same table on a live
// network listener.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'bun:test';
import { STATIC_FILES } from '../../../src/http.ts';
import { DASHBOARD_ROUTES, MACHINE_ROUTES } from '../../../src/route-table.ts';
import { NETWORK_LOCAL_ONLY, NETWORK_ROUTES, networkRefusal, networkRouteOf } from '../../../src/addons/network-view/gate.ts';

/** The entries the network view serves: all but the loopback-only Brainstorm session's. */
const SERVED = NETWORK_ROUTES.filter((entry) => !NETWORK_LOCAL_ONLY.includes(entry.path));

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src');
const ws = readFileSync(path.join(src, 'ws.ts'), 'utf8');

/** Every route path the router answers: the route table's POST targets, reads and machine reads (a page pattern as a sample page), the
 * WebSocket's path and the static map. */
function routedPaths(): { reads: string[]; writes: string[] } {
	const writes = DASHBOARD_ROUTES.flatMap((entry) => (entry.method === 'POST' ? [entry.path] : []));
	const reads = [
		...DASHBOARD_ROUTES.flatMap((entry) => (entry.method === 'GET' ? [entry.match === 'pattern' ? entry.path.replace('<id>', 'x') : entry.path] : [])),
		...MACHINE_ROUTES.map((entry) => entry.path),
		...[...ws.matchAll(/upgradeUrl\.pathname !== '([^']+)'/g)].map((match) => match[1] ?? ''),
		...Object.keys(STATIC_FILES),
	];
	return { reads: [...new Set(reads)], writes: [...new Set(writes)] };
}

describe('the network route table', () => {
	test('the route table and the WebSocket were read', () => {
		const { reads, writes } = routedPaths();
		assert.ok(writes.length >= 20, `POST routes found: ${writes.length}`);
		assert.ok(reads.length >= 30, `GET routes found: ${reads.length}`);
		for (const page of ['/plan/x', '/project/x', '/ws', '/api/chat/screen', '/api/network-view']) assert.ok(reads.includes(page), page);
	});

	test('every route the router has is in the table: a read or a write, never neither', () => {
		const { reads, writes } = routedPaths();
		for (const route of reads) assert.ok(networkRouteOf(route, 'read'), `GET ${route} is not in NETWORK_ROUTES: list it as a read (or a write)`);
		for (const route of writes) assert.ok(networkRouteOf(route, 'write'), `POST ${route} is not in NETWORK_ROUTES: list it as a write`);
	});

	test('every table entry is a route the router has (no stale entry)', () => {
		const { reads, writes } = routedPaths();
		for (const entry of NETWORK_ROUTES) {
			const known = entry.kind === 'read' ? reads : writes;
			assert.ok(known.some((route) => (entry.match === 'exact' ? route === entry.path : route.startsWith(entry.path))), `${entry.kind} ${entry.path} is not a route of the router`);
		}
	});
});

/** A request target for an entry (a prefix gets a tail). */
const targetOf = (entry: (typeof NETWORK_ROUTES)[number]): string => (entry.match === 'prefix' ? `${entry.path}x` : entry.path);

describe('networkRefusal, in both modes', () => {
	test('full: every read and every write in the table is served', () => {
		for (const entry of SERVED) {
			const method = entry.kind === 'read' ? 'GET' : 'POST';
			assert.equal(networkRefusal(method, targetOf(entry), 'full'), null, `${method} ${entry.path}`);
		}
		assert.equal(networkRefusal('HEAD', '/api/state?plan=a', 'full'), null);
	});

	test('read-only: every read is served, every write refused', () => {
		for (const entry of SERVED) {
			if (entry.kind === 'read') assert.equal(networkRefusal('GET', targetOf(entry), 'read-only'), null, `GET ${entry.path}`);
			else assert.equal(networkRefusal('POST', targetOf(entry), 'read-only'), 'The network view is read-only', `POST ${entry.path}`);
		}
	});

	test('the Brainstorm session (loopback only) is refused in both modes, with or without a query', () => {
		assert.deepEqual([...NETWORK_LOCAL_ONLY].sort(), ['/api/ask', '/api/ask/answer', '/api/ask/chat', '/api/ask/control', '/api/ask/main', '/api/ask/save', '/api/ask/start', '/api/brainstorm/delete', '/api/brainstorm/ready', '/api/brainstorm/transform', '/api/data/prune', '/api/handoff/start', '/api/pending/click-proof', '/api/pending/complete-session']);
		for (const mode of ['full', 'read-only'] as const) {
			for (const route of NETWORK_LOCAL_ONLY) assert.match(networkRefusal(route === '/api/ask' ? 'GET' : 'POST', route, mode) ?? '', /Only on this Mac/, `${mode} ${route}`);
			assert.match(networkRefusal('GET', '/api/ask?project=apd', mode) ?? '', /Only on this Mac/);
		}
	});

	test('a path with a dot segment or an encoded one is refused over the network in both modes, whatever route it would reach', () => {
		const dotted = ['/plan/../api/ask?project=apd', '/project/x/../../api/ask', '/api/./ask', '/plan/%2e%2e/api/ask', '/plan/%2E%2E/api/ask', '/plan/.%2e/api/ask', '/plan/%2e./api/ask', '/plan/..%2fapi/ask', '/plan/..%2Fapi%2Fask', '/plan/..%5capi/ask', '/plan/..\\api\\ask', '/plan/../api/state?plan=a', '/project/x/./', '/plan/..'];
		for (const mode of ['full', 'read-only'] as const) {
			for (const target of dotted) {
				assert.match(networkRefusal('GET', target, mode) ?? '', /dot segment/, `${mode} GET ${target}`);
				assert.match(networkRefusal('POST', target, mode) ?? '', /dot segment/, `${mode} POST ${target}`);
			}
			assert.equal(networkRefusal('GET', '/plan/a.b/x?q=../y', mode), null, 'a dot inside a name, or in the query, is no segment');
		}
	});

	test('anything not listed is refused in both modes: an unknown path, a GET-only path posted, another method', () => {
		for (const mode of ['full', 'read-only'] as const) {
			assert.match(networkRefusal('GET', '/api/secret-new-route', mode) ?? '', /Not served/);
			assert.ok(networkRefusal('POST', '/api/state', mode));
			assert.ok(networkRefusal('PUT', '/api/comments', mode));
			assert.ok(networkRefusal('DELETE', '/api/plans', mode));
			assert.ok(networkRefusal('OPTIONS', '/', mode));
		}
		assert.equal(networkRefusal('GET', '/api/state?plan=a#x', 'read-only'), null, 'a read is matched without its query');
	});
});
