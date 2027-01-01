// The network-view add-on off (specs/addons/network-view.md, "The add-on and its off state"): the server serves nothing on the LAN. A network
// listener whose add-on is off refuses every request before its gate (not even the gate's 401 or the first visit's cookie), also one that
// holds the token's cookie, every method, and a WebSocket upgrade; createNetworkView opens no listener whatever the user's own setting says.
// The user's own setting and every other gate stay as they are: with the add-on on, the same listener serves as before, and the Brainstorm session's
// routes stay refused there. The listener runs in this process on a loopback address (the network view accepts a loopback --host for tests).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { readNetworkToken, turnNetworkViewOn } from '@agent-planner/core/integrations/network-view.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';

const loopbackPort = await freePort();
process.env.DASHBOARD_PORT = String(loopbackPort);
// config.ts reads the port once, for the first test file of the process; this file's own port is allowed explicitly so the order of files never matters.
const { ALLOWED_HOSTS } = await import('../../src/config.ts');
ALLOWED_HOSTS.add(`127.0.0.1:${loopbackPort}`).add(`localhost:${loopbackPort}`);
const { createDashboardContext } = await import('../../src/context.ts');
const { createDashboardServer } = await import('../../src/http-server.ts');
const { createRegistry } = await import('../../src/registry.ts');
const { NETWORK_COOKIE, createNetworkGate } = await import('../../src/addons/network-view/gate.ts');
const { createNetworkView } = await import('../../src/addons/network-view/listener.ts');
const { networkViewAllowed, refreshNetworkViewVerdict } = await import('../../src/listener.ts');

const root = mkdtempSync(path.join(os.tmpdir(), 'network-view-off-'));
const dataDir = path.join(root, '.agents', 'dashboard');
mkdirSync(dataDir, { recursive: true });
const registry = createRegistry();
const TOKEN = 'b'.repeat(64);
const networkPort = await freePort();
const origin = `http://127.0.0.1:${networkPort}`;
const cookie = `${NETWORK_COOKIE}=${TOKEN}`;
let server: Server;

beforeAll(async () => {
	registry.add(createDashboardContext({ name: 'a', dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot: root }), { watchRoot: null, pollGit: false });
	refreshNetworkViewVerdict(registry);
	const gate = createNetworkGate({ host: '127.0.0.1', port: networkPort, token: TOKEN });
	server = createDashboardServer(registry, 'machine', { kind: 'network', gate, mode: 'full' }).server;
	await new Promise<void>((resolve) => server.listen(networkPort, '127.0.0.1', resolve));
});

/** The add-on's switch, and the verdict the listener's poll would store from it. */
const setAddon = (on: boolean | null): boolean => {
	overrideAddonForTests('network-view', on);
	return refreshNetworkViewVerdict(registry);
};

afterEach(() => setAddon(null));

afterAll(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	registry.disposeAll();
	rmSync(root, { recursive: true, force: true });
});

const REFUSED = 'Not served on the network view';

describe('the network listener while the add-on is off', () => {
	test('the stored verdict follows the switch only when the poll refreshes it, fails closed, and requests never read files', async () => {
		assert.equal(networkViewAllowed(), true);
		overrideAddonForTests('network-view', false);
		assert.equal(networkViewAllowed(), true, 'a request reads the stored flag, not the switch');
		assert.equal(refreshNetworkViewVerdict(registry), false);
		assert.equal(networkViewAllowed(), false);
		overrideAddonForTests('network-view', null);
		assert.equal(refreshNetworkViewVerdict({ list: () => { throw new Error('unreadable'); } }), false, 'a read error closes it');
		assert.equal(networkViewAllowed(), false);
		// Many LAN requests (no token) cause no read of any dashboard: the registry is asked only by the poll.
		let reads = 0;
		const counting = { ...registry, list: () => { reads += 1; return registry.list(); } };
		assert.equal(refreshNetworkViewVerdict(counting), true);
		assert.equal(reads, 1);
		for (let i = 0; i < 25; i += 1) await fetch(`${origin}/api/health`);
		assert.equal(reads, 1, 'the add-on switch files are not read per request');
	});

	test('every request is refused 403, with the token cookie or without it, whatever the method and path', async () => {
		setAddon(false);
		for (const target of ['/', '/api/health', '/d/a/api/health', '/d/a/api/plans', '/api/dashboards', '/events', '/d/a/api/ask?project=p', '/nowhere']) {
			for (const headers of [{ cookie }, {}, { cookie: `${NETWORK_COOKIE}=wrong` }] as Record<string, string>[]) {
				const res = await fetch(`${origin}${target}`, { headers, redirect: 'manual' });
				assert.equal(res.status, 403, `GET ${target} ${JSON.stringify(headers)}`);
				assert.equal(await res.text(), REFUSED);
				assert.equal(res.headers.get('set-cookie'), null);
			}
		}
		for (const method of ['POST', 'PUT', 'DELETE']) {
			const res = await fetch(`${origin}/d/a/api/comments`, { method, headers: { cookie, origin, 'x-dashboard': 'a', 'content-type': 'application/json' }, body: '{}' });
			assert.equal(res.status, 403, method);
			assert.equal(await res.text(), REFUSED);
		}
	});

	test('the first visit with ?token= gets no cookie and no redirect', async () => {
		setAddon(false);
		const res = await fetch(`${origin}/?token=${TOKEN}`, { redirect: 'manual' });
		assert.equal(res.status, 403);
		assert.equal(res.headers.get('set-cookie'), null);
		assert.equal(res.headers.get('location'), null);
	});

	test('a WebSocket upgrade is refused 403, with the token cookie', async () => {
		setAddon(false);
		const reply = await new Promise<string>((resolve, reject) => {
			const socket = net.connect(networkPort, '127.0.0.1', () => {
				socket.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${networkPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\n`);
			});
			let received = '';
			socket.on('data', (chunk) => {
				received += chunk.toString();
				if (received.includes('\r\n')) socket.destroy();
			});
			socket.on('close', () => resolve(received));
			socket.on('error', reject);
		});
		assert.match(reply, /^HTTP\/1\.1 403/);
		assert.doesNotMatch(reply, /101/);
	});

	test('the same listener serves again once the add-on is on, and the ask routes stay refused there', async () => {
		assert.equal((await fetch(`${origin}/api/health`, { headers: { cookie } })).status, 200);
		assert.equal((await fetch(`${origin}/api/health`)).status, 401, "the gate's own answer without the cookie");
		const ask = await fetch(`${origin}/d/a/api/ask?project=p`, { headers: { cookie } });
		assert.equal(ask.status, 403);
		assert.match(await ask.text(), /Only on this Mac/);
	});
});

describe('createNetworkView while the add-on is off', () => {
	const settingEnv = (): NodeJS.ProcessEnv => ({ AGENT_PLANNER_REGISTRY: path.join(root, `m${Math.random().toString(36).slice(2)}`, 'dashboards.json') });
	const SERVER = { pid: process.pid, nonce: 'c'.repeat(32) };

	test('opens no listener although the user turned the view on; opens it when the add-on is on', async () => {
		const env = settingEnv();
		const port = await freePort();
		turnNetworkViewOn({ host: '127.0.0.1', port, mode: 'full', allowPublic: false, server: SERVER }, env);
		assert.ok(readNetworkToken(env));
		let allowed = false;
		const quiet = { log: () => undefined, error: () => undefined };
		const view = createNetworkView({ registry, loopbackPort, nonce: SERVER.nonce, allowed: () => allowed, createServer: createDashboardServer, env, pid: SERVER.pid, log: quiet });
		view.reload();
		assert.equal(view.status().on, false);
		await assert.rejects(fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) }));
		allowed = true;
		view.reload();
		for (let attempt = 0; attempt < 40 && !view.status().on; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(view.status().on, true);
		assert.equal((await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual' })).status, 401);
		allowed = false;
		view.reload();
		assert.equal(view.status().on, false, 'switching the add-on off closes an open listener on the next poll');
		await assert.rejects(fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) }));
		view.close();
	});
});
