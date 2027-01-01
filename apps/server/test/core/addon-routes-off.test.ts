// A route of an add-on that is off is not served (route-table.ts, specs/addons/README.md), shown with the library's (specs/addons/library.md,
// "The add-on and its off state"): while it is on, its page and its read routes answer as before; while it is off (overrideAddonForTests),
// each of them, and the machine server's own /api/library, answers the router's plain 404, and the core routes beside them still answer.
// Any other method of an off add-on's route (a POST, a DELETE) is the same plain 404, never a 405. The server runs in this process
// (createDashboardServer, the factory server.ts uses).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';

// The Host allowlist is read from DASHBOARD_PORT when config.ts loads, so the port is chosen before the server's modules are imported.
const port = await freePort();
process.env.DASHBOARD_PORT = String(port);
// config.ts reads the port once, for the first test file of the process; this file's own port is allowed explicitly so the order of files never matters.
const { ALLOWED_HOSTS } = await import('../../src/config.ts');
ALLOWED_HOSTS.add(`127.0.0.1:${port}`).add(`localhost:${port}`);
const { createDashboardContext } = await import('../../src/context.ts');
const { createDashboardServer } = await import('../../src/http-server.ts');
const { createRegistry } = await import('../../src/registry.ts');

const origin = `http://127.0.0.1:${port}`;
const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'library-addon-off-'));
const dataDir = path.join(repoRoot, '.agents', 'dashboard');
mkdirSync(dataDir, { recursive: true });
const registry = createRegistry();
let server: Server;

const LIBRARY_PATHS = ['/d/a/library', '/d/a/api/library', '/d/a/api/library/item?id=n-x', '/d/a/api/library/search?q=retry', '/api/library'];

beforeAll(async () => {
	registry.add(createDashboardContext({ name: 'a', dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot }), { watchRoot: null, pollGit: false });
	server = createDashboardServer(registry, 'machine').server;
	await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
});

afterEach(() => {
	overrideAddonForTests('library', null);
	overrideAddonForTests('autopilot', null);
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	registry.disposeAll();
	rmSync(repoRoot, { recursive: true, force: true });
});

test('with the library on, its page and routes answer as before', async () => {
	const page = await fetch(`${origin}/d/a/library`);
	assert.equal(page.status, 200);
	assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
	const list = await fetch(`${origin}/d/a/api/library`);
	assert.equal(list.status, 200);
	assert.equal(((await list.json()) as { library: boolean }).library, false, 'no library folder yet');
	assert.equal((await fetch(`${origin}/api/library`)).status, 200, "the machine server's notice");
});

test('with the library off, its page, every read route and the machine route answer 404; the core routes still answer', async () => {
	overrideAddonForTests('library', false);
	for (const target of LIBRARY_PATHS) {
		const response = await fetch(`${origin}${target}`);
		assert.equal(response.status, 404, target);
		assert.match(await response.text(), /^Not found/, target);
	}
	assert.equal((await fetch(`${origin}/d/a/api/health`)).status, 200);
	assert.equal((await fetch(`${origin}/d/a/`)).status, 200);
});

test('with an add-on off, every other method of its routes answers the plain 404 too, never a 405; while on they keep their answer', async () => {
	const post = (target: string) => fetch(`${origin}${target}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' });
	assert.equal((await post('/d/a/api/library')).status, 405, 'on: a POST to a read route is a 405, as before');
	assert.notEqual((await post('/d/a/api/autopilot')).status, 404, "on: autopilot's POST route is there");

	overrideAddonForTests('library', false);
	overrideAddonForTests('autopilot', false);
	for (const target of ['/d/a/api/library', '/d/a/api/library/search?q=x', '/d/a/library', '/d/a/api/autopilot']) {
		const response = await post(target);
		assert.equal(response.status, 404, target);
		assert.match(await response.text(), /^Not found/, target);
	}
	assert.equal((await fetch(`${origin}/d/a/api/library`, { method: 'DELETE', headers: { origin } })).status, 404, 'any method');
	assert.equal((await post('/d/a/api/state')).status, 405, 'a core read route keeps its 405');
});
