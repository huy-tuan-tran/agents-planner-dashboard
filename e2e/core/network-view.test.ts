// The network view on a live machine server (apps/server/src/addons/network-view/listener.ts, gate.ts): the listener opens only while the setting is
// on for this server's pid, on its own address and port beside the unchanged loopback listener; it needs the token (the first visit's
// ?token= becomes the cookie), checks its own Host and Origin, is off for the same pid with another start nonce, serves every route of NETWORK_ROUTES in full mode (each write still behind the
// POST guard, and traced with the address it came from) and only the reads in read-only mode; a restart comes back off, and so does an off.
// The "second address" here is the same machine's 127.0.0.1 on another port: the gate tells the listeners apart by Host, as it would a LAN IP.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import WebSocket from 'ws';
import { SERVER_NONCE_ENV } from '@agent-planner/core/integrations/machine-server.ts';
import { turnNetworkViewOff, turnNetworkViewOn } from '@agent-planner/core/integrations/network-view.ts';
import { planPaths } from '@agent-planner/core/storage/plans.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { type MachineServer, startMachineServer } from '@agent-planner/test-support/machine-server.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { NETWORK_COOKIE, NETWORK_LOCAL_ONLY, NETWORK_ROUTES } from '../../apps/server/src/addons/network-view/gate.ts';

/** The entries the network view serves: every one but the loopback-only Brainstorm session's, refused in both modes (the last case below). */
const SERVED = NETWORK_ROUTES.filter((entry) => !NETWORK_LOCAL_ONLY.includes(entry.path));
import type { NetworkViewReply } from '../../apps/server/src/router.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLAN = 'shop-plan';
const prepare = (name: string, dataDir: string) => {
	const paths = planPaths(dataDir, `${name}-plan`);
	mkdirSync(paths.root, { recursive: true });
	writeFileSync(path.join(paths.stateDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'a', title: 'A task', status: 'pending' }], findings: [], log: [] }));
};

let machine: MachineServer;
let netPort = 0;
let netOrigin = '';
let token = '';
const listEnv = () => ({ AGENT_PLANNER_REGISTRY: machine.list });
const serverPid = () => defined(machine.process.pid, 'the server pid');
/** The start nonce this test hands the server, as ensureMachineServer does. */
const NONCE = '0123456789abcdef'.repeat(2);
const cookie = () => `${NETWORK_COOKIE}=${token}`;

const networkReply = async (origin: string): Promise<NetworkViewReply> => jsonBody<NetworkViewReply>(await fetch(`${origin}/api/network-view`));
/** Waits until the loopback listener reports the network view as `on`. */
const networkIs = (on: boolean) => waitFor(async () => (await networkReply(machine.origin)).network?.on === on, `the network view ${on ? 'on' : 'off'}`);
const turnOn = async (mode: 'full' | 'read-only') => {
	token = turnNetworkViewOn({ host: '127.0.0.1', port: netPort, mode, allowPublic: false, server: { pid: serverPid(), nonce: NONCE } }, listEnv()).token;
	await waitFor(async () => (await networkReply(machine.origin)).network?.mode === mode && (await networkReply(machine.origin)).network?.on, `the network view on, ${mode}`);
};
const onNetwork = (route: string, init: RequestInit = {}) => fetch(`${netOrigin}${route}`, { redirect: 'manual', ...init, headers: { cookie: cookie(), ...init.headers } });

beforeAll(async () => {
	machine = await startMachineServer({ dashboards: ['shop'], prepare, env: { [SERVER_NONCE_ENV]: NONCE } });
	netPort = await freePort();
	netOrigin = `http://127.0.0.1:${netPort}`;
});
afterAll(() => machine?.stop());

describe('off by default, on only when asked', () => {
	test('a fresh machine server serves no network view; the loopback page says so', async () => {
		assert.deepEqual(await networkReply(machine.origin), { view: 'local', mode: null, network: { on: false, url: null, mode: null, problem: null } });
		await assert.rejects(fetch(`${netOrigin}/`), 'nothing listens on the network port');
	});

	test('a setting turned on for another server pid (one from before a restart) is off', async () => {
		turnNetworkViewOn({ host: '127.0.0.1', port: netPort, mode: 'full', allowPublic: false, server: { pid: serverPid() + 100000, nonce: NONCE } }, listEnv());
		await Bun.sleep(300);
		assert.equal((await networkReply(machine.origin)).network?.on, false);
		await assert.rejects(fetch(`${netOrigin}/`));
	});

	test('a setting for this pid but another start nonce (a new server the OS gave the old pid) is off', async () => {
		turnNetworkViewOn({ host: '127.0.0.1', port: netPort, mode: 'full', allowPublic: false, server: { pid: serverPid(), nonce: 'f'.repeat(32) } }, listEnv());
		await Bun.sleep(300);
		assert.equal((await networkReply(machine.origin)).network?.on, false);
		await assert.rejects(fetch(`${netOrigin}/`));
	});
});

describe('the gate', () => {
	beforeAll(() => turnOn('full'));

	test('the loopback listener reports the address and the mode, never the token', async () => {
		const reply = await networkReply(machine.origin);
		assert.deepEqual(reply.network, { on: true, url: `${netOrigin}/`, mode: 'full', problem: null });
		assert.ok(!JSON.stringify(reply).includes(token));
		assert.deepEqual(await jsonBody<NetworkViewReply>(await onNetwork('/api/network-view')), { view: 'network', mode: 'full', network: null });
	});

	test('no token is 401; the first visit sets the cookie and redirects to the clean URL; the cookie then serves the page', async () => {
		const bare = await fetch(`${netOrigin}/d/shop/`);
		assert.equal(bare.status, 401);
		const first = await fetch(`${netOrigin}/d/shop/plan/${PLAN}?token=${token}`, { redirect: 'manual' });
		assert.equal(first.status, 302);
		assert.equal(first.headers.get('location'), `/d/shop/plan/${PLAN}`);
		assert.equal(first.headers.get('set-cookie'), `${NETWORK_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`);
		const page = await onNetwork(`/d/shop/plan/${PLAN}`);
		assert.equal(page.status, 200);
		assert.match(page.headers.get('content-security-policy') ?? '', new RegExp(`connect-src 'self' ws://127\\.0\\.0\\.1:${netPort};`));
	});

	test("its Host must be its own ip:port and a present Origin its own origin; the loopback listener refuses the network's Host", async () => {
		assert.equal((await onNetwork('/api/health', { headers: { host: `localhost:${netPort}` } })).status, 400);
		assert.equal((await onNetwork('/d/shop/api/plans', { headers: { origin: machine.origin } })).status, 403);
		assert.equal((await onNetwork('/d/shop/api/plans', { headers: { origin: netOrigin } })).status, 200);
		assert.equal((await fetch(`${machine.origin}/api/health`, { headers: { host: `127.0.0.1:${netPort}` } })).status, 400);
	});

	test('the WebSocket needs the cookie and the network origin', async () => {
		const attempt = (headers: Record<string, string>) =>
			new Promise<number>((resolve) => {
				const ws = new WebSocket(`ws://127.0.0.1:${netPort}/d/shop/ws?plan=${PLAN}`, { headers });
				ws.on('open', () => {
					ws.terminate();
					resolve(101);
				});
				ws.on('unexpected-response', (_req, res) => {
					resolve(res.statusCode ?? 0);
					ws.terminate();
				});
				ws.on('error', () => resolve(-1));
			});
		assert.equal(await attempt({ origin: netOrigin, cookie: cookie() }), 101);
		assert.equal(await attempt({ origin: netOrigin }), 401);
		assert.equal(await attempt({ origin: machine.origin, cookie: cookie() }), 403);
	});
});

/** A request for a table entry on the shop dashboard: a write is a guarded JSON POST with an empty body (nothing it names exists). */
const walk = async (entry: (typeof NETWORK_ROUTES)[number]): Promise<{ status: number; body: string }> => {
	const route = `/d/shop${entry.match === 'prefix' ? `${entry.path}x` : entry.path}`;
	const res =
		entry.kind === 'read'
			? await onNetwork(route === '/d/shop/ws' ? '/d/shop/api/health' : route)
			: await onNetwork(route, { method: 'POST', headers: { origin: netOrigin, 'x-dashboard': 'shop', 'content-type': 'application/json' }, body: '{}' });
	return { status: res.status, body: await res.text() };
};
const REFUSALS = /Not served on the network view|The network view is read-only|needs the link with its token|Invalid host|Cross-origin/;

describe('every route of the table, in both modes', () => {
	test('full: every read and every write reaches its route (none refused by the network view); each write is traced with its address', async () => {
		await turnOn('full');
		for (const entry of SERVED) {
			const { status, body } = await walk(entry);
			assert.doesNotMatch(body, REFUSALS, `${entry.kind} ${entry.path}: ${status}`);
			assert.notEqual(status, 401, entry.path);
		}
		const trace = readFileSync(path.join(machine.dataOf('shop'), '.runtime', 'trace.jsonl'), 'utf8');
		const lines = trace.split('\n').filter((line) => line.includes('"network.request"'));
		assert.equal(lines.length, SERVED.filter((entry) => entry.kind === 'write').length, 'one trace line per write');
		assert.match(defined(lines[0], 'a line'), /"trace":"tr_network".*"actor":"user".*"detail":"POST from (?:::ffff:)?127\.0\.0\.1"/);
	});

	test("full: a write's own trace line in the plan's trace names the address it came from", async () => {
		const res = await onNetwork('/d/shop/api/comments', { method: 'POST', headers: { origin: netOrigin, 'x-dashboard': 'shop', 'content-type': 'application/json' }, body: JSON.stringify({ plan: PLAN, doc: 'state:tasks:a', text: 'from the phone' }) });
		assert.equal(res.status, 201, await res.text());
		const planTrace = readFileSync(path.join(planPaths(machine.dataOf('shop'), PLAN).root, 'trace.jsonl'), 'utf8');
		assert.match(planTrace, /"detail":"\[network (?:::ffff:)?127\.0\.0\.1\]/);
	});

	test('full: a write still meets the POST guard (no x-dashboard header is 403 from the guard)', async () => {
		const res = await onNetwork('/d/shop/api/comments', { method: 'POST', headers: { origin: netOrigin, 'content-type': 'application/json' }, body: '{}' });
		assert.equal(res.status, 403);
		assert.match(await res.text(), /missing x-dashboard header/);
	});

	test('read-only: every read is served, every write refused before its route, and nothing is traced as done', async () => {
		await turnOn('read-only');
		const traceFile = path.join(machine.dataOf('shop'), '.runtime', 'trace.jsonl');
		const before = readFileSync(traceFile, 'utf8');
		for (const entry of SERVED) {
			const { status, body } = await walk(entry);
			if (entry.kind === 'read') assert.doesNotMatch(body, REFUSALS, `GET ${entry.path}: ${status}`);
			else assert.deepEqual([status, body], [403, 'The network view is read-only'], `POST ${entry.path}`);
		}
		assert.equal(readFileSync(traceFile, 'utf8'), before);
		assert.equal((await onNetwork('/d/shop/api/state', { method: 'PUT' })).status, 403);
		assert.equal((await onNetwork('/d/shop/api/not-a-route')).status, 403);
	});

	test('a raw path with a dot segment or an encoded one is refused over the network in both modes (curl --path-as-is)', async () => {
		// fetch would resolve the dots before sending: a raw request keeps them, as curl --path-as-is does.
		const raw = (target: string) =>
			new Promise<{ status: number; body: string }>((resolve, reject) => {
				const request = httpRequest({ host: '127.0.0.1', port: netPort, path: target, headers: { cookie: cookie() } }, (res) => {
					let body = '';
					res.setEncoding('utf8');
					res.on('data', (chunk: string) => (body += chunk));
					res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
				});
				request.on('error', reject);
				request.end();
			});
		for (const mode of ['full', 'read-only'] as const) {
			await turnOn(mode);
			for (const target of ['/d/shop/plan/../api/ask?project=apd', '/d/shop/project/x/../../api/ask', '/d/shop/plan/%2e%2e/api/ask', '/d/shop/plan/%2E%2E/api/state?plan=shop-plan', '/d/shop/plan/..%2fapi/ask']) {
				const { status, body } = await raw(target);
				assert.equal(status, 403, `${mode} ${target}: ${body}`);
				assert.match(body, /dot segment/, `${mode} ${target}`);
			}
		}
	});

	test('the Brainstorm session is refused over the network in both modes, before its route', async () => {
		assert.ok(NETWORK_LOCAL_ONLY.includes('/api/brainstorm/transform'), 'Turn into a task types a notice into the main session: loopback only');
		assert.ok(NETWORK_LOCAL_ONLY.includes('/api/pending/complete-session'), 'Complete session types a notice into the main session: loopback only');
		for (const mode of ['full', 'read-only'] as const) {
			await turnOn(mode);
			for (const entry of NETWORK_ROUTES.filter((each) => NETWORK_LOCAL_ONLY.includes(each.path))) {
				const { status, body } = await walk(entry);
				assert.deepEqual([status, body], [403, 'Only on this Mac: not served on the network view'], `${mode} ${entry.kind} ${entry.path}`);
			}
		}
	});
});

describe('off, rotate and restart', () => {
	test('a new token logs the old cookie out', async () => {
		await turnOn('full');
		const old = token;
		const { rotateNetworkToken } = await import('@agent-planner/core/integrations/network-view.ts');
		token = rotateNetworkToken(listEnv());
		await waitFor(async () => (await fetch(`${netOrigin}/api/health`, { headers: { cookie: `${NETWORK_COOKIE}=${old}` } }).catch(() => null))?.status === 401, 'the old cookie refused');
		assert.equal((await onNetwork('/api/health')).status, 200);
	});

	test('off closes the listener', async () => {
		turnNetworkViewOff(listEnv());
		await networkIs(false);
		await assert.rejects(fetch(`${netOrigin}/api/health`));
	});

	test('a restart while on comes back off, and nothing turns it on', async () => {
		await turnOn('full');
		const { list } = machine;
		machine.process.kill();
		await waitFor(async () => !(await fetch(`${machine.origin}/api/health`).then(() => true, () => false)), 'the old server gone');
		// The same list, so the same setting file (still naming the old pid): as daemon.ts restart starts it.
		const port = await freePort();
		const again = spawn(process.execPath, [path.join(repo, 'apps', 'server', 'server.ts'), '--machine'], { env: { ...process.env, AGENT_PLANNER_REGISTRY: list, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1' }, stdio: 'ignore' });
		try {
			await waitForServer(`http://127.0.0.1:${port}`, { path: '/d/shop/api/plans', ready: (response) => response.ok });
			await Bun.sleep(300);
			assert.equal((await networkReply(`http://127.0.0.1:${port}`)).network?.on, false);
			await assert.rejects(fetch(`${netOrigin}/api/health`));
		} finally {
			again.kill();
		}
	});
});
