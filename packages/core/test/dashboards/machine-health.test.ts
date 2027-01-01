// Health checks on a shared port (packages/core/src/integrations/daemon.ts): on the machine server every listed dashboard answers its own id at
// /d/<name>/api/health and the port's own /api/health says `machine`; probeHealth asks either, and dashboardServer tells, for each of three
// entries on one port, whether the machine server serves it (running), serves another folder under its name (port-taken) or not at all (stopped).
// A server of one data folder (single mode) still answers as before.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { dashboardId, dashboardServer, probeHealth } from '../../src/integrations/daemon.ts';

const root = mkdtempSync(path.join(tmpdir(), 'machine-health-'));
const folderOf = (name: string) => path.join(root, name, '.agents', 'dashboard');
const servers: ReturnType<typeof Bun.serve>[] = [];
afterAll(() => {
	for (const server of servers) server.stop(true);
	rmSync(root, { recursive: true, force: true });
});

/** A stand-in machine server: `served` maps each name it serves to the data folder it serves under that name. */
function machineServer(served: Readonly<Record<string, string>>): number {
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		fetch(request) {
			const { pathname } = new URL(request.url);
			if (pathname === '/api/health') return Response.json({ ok: true, machine: true });
			const name = /^\/d\/([^/]+)\/api\/health$/.exec(pathname)?.[1];
			const dataDir = name === undefined ? undefined : served[name];
			return dataDir ? Response.json({ ok: true, id: dashboardId(dataDir) }) : new Response('Unknown dashboard', { status: 404 });
		},
	});
	servers.push(server);
	return server.port ?? 0;
}

/** A server of one data folder: its id at /api/health, and a prefix refused, as apps/server answers in single mode. */
function singleServer(dataDir: string): number {
	const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => (new URL(request.url).pathname === '/api/health' ? Response.json({ ok: true, id: dashboardId(dataDir) }) : new Response('Unknown dashboard', { status: 404 })) });
	servers.push(server);
	return server.port ?? 0;
}

test('probeHealth asks the port or one dashboard on it, and says which kind of server answered', async () => {
	const port = machineServer({ shop: folderOf('shop') });
	assert.deepEqual(await probeHealth(port), { answered: true, id: null, machine: true });
	assert.deepEqual(await probeHealth(port, 500, 'shop'), { answered: true, id: dashboardId(folderOf('shop')), machine: false });
	assert.deepEqual(await probeHealth(port, 500, 'blog'), { answered: false, id: null, machine: false }, 'a name the server does not serve');
	assert.deepEqual(await probeHealth(port, 500, '../x'), { answered: false, id: null, machine: false }, 'not a dashboard name: nothing is asked');
	const single = singleServer(folderOf('solo'));
	assert.deepEqual(await probeHealth(single), { answered: true, id: dashboardId(folderOf('solo')), machine: false });
});

test('dashboardServer: three entries on one machine port are running, port-taken and stopped', async () => {
	const port = machineServer({ shop: folderOf('shop'), blog: folderOf('someone-else') });
	const entry = (name: string) => ({ name, dataDir: folderOf(name), port });
	assert.equal(await dashboardServer(entry('shop')), 'running', 'served under its name with its own id');
	assert.equal(await dashboardServer(entry('blog')), 'port-taken', 'its name serves another folder');
	assert.equal(await dashboardServer(entry('docs')), 'stopped', 'listed, but the machine server does not serve it');
});

test('dashboardServer on a server of one data folder: its own id is running, another is port-taken, nothing is stopped', async () => {
	const single = singleServer(folderOf('solo'));
	assert.equal(await dashboardServer({ name: 'solo', dataDir: folderOf('solo'), port: single }), 'running');
	assert.equal(await dashboardServer({ name: 'other', dataDir: folderOf('other'), port: single }), 'port-taken');
	const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('x') });
	const closed = server.port ?? 0;
	server.stop(true);
	assert.equal(await dashboardServer({ name: 'solo', dataDir: folderOf('solo'), port: closed }), 'stopped');
});
