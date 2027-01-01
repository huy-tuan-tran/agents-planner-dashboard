// The peers add-on off (specs/addons/peers.md): POST /api/peers/show answers the router's plain 404 (the route names the add-on as its owner), the
// payload shows no peers, no count, no transcript and no peer chat, and Orca is never polled. Three guards stay enforced whatever the switch says: a
// registered peer's session is still refused by the chat (isPeerSession), a plan's unfinished tasks are still read for the delete guard, and
// "Continue in chat" still waits for an owner's peers with work left.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const port = await freePort();
process.env.DASHBOARD_PORT = String(port);
// config.ts reads the port once, for the first test file of the process; this file's own port is allowed explicitly so the order of files never matters.
const { ALLOWED_HOSTS } = await import('../../src/config.ts');
ALLOWED_HOSTS.add(`127.0.0.1:${port}`).add(`localhost:${port}`);
const { createDashboardContext } = await import('../../src/context.ts');
const { createDashboardServer } = await import('../../src/http-server.ts');
const { createRegistry } = await import('../../src/registry.ts');
const gateway = await import('../../src/addons/installed.ts');

const origin = `http://127.0.0.1:${port}`;
const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'peers-addon-off-'));
const dataDir = path.join(repoRoot, '.agents', 'dashboard');
const stateDir = path.join(dataDir, '.runtime');
mkdirSync(dataDir, { recursive: true });
const registry = createRegistry();
let server: Server;
const PEER_SESSION = '33333333-aaaa-bbbb-cccc-000000000003';
const peer = { key: 'a'.repeat(32), owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: [], worktree: 'current', mode: 'terminal', openedBy: 'main', openedAt: new Date().toISOString(), trace: 'tr_abcdefgh1', state: 'launching', sessionIds: [PEER_SESSION], transcriptPaths: [] };

beforeAll(async () => {
	createPlan(dataDir, { id: 'alpha', title: 'Alpha' });
	writeTestRegistry(stateDir, { plans: { alpha: { sessionId: '11111111-aaaa-bbbb-cccc-000000000001', peers: { [peer.key]: peer } } as never }, workers: [] });
	registry.add(createDashboardContext({ name: 'a', dataDir, stateDir, repoRoot }), { watchRoot: null, pollGit: false });
	server = createDashboardServer(registry, 'machine').server;
	await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
});
afterEach(() => overrideAddonForTests('peers', null));
afterAll(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	registry.disposeAll();
	rmSync(repoRoot, { recursive: true, force: true });
});

const post = (target: string) => fetch(`${origin}${target}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' });

test('with the add-on on POST /api/peers/show is the route (a JSON answer about the page); off it is the plain 404 of no route', async () => {
	const on = await post('/d/a/api/peers/show');
	assert.match(on.headers.get('content-type') ?? '', /json/);
	overrideAddonForTests('peers', false);
	const off = await post('/d/a/api/peers/show');
	assert.equal(off.status, 404);
	assert.match(await off.text(), /^Not found/);
});

test('with the add-on off the page parts answer none, and Orca is not polled', async () => {
	overrideAddonForTests('peers', false);
	const page = { ctx: { dataDir } } as never;
	assert.deepEqual(gateway.peerSummaries(page), []);
	assert.equal(gateway.peerCountsOf(page, null as never), undefined);
	assert.equal(gateway.peerSessionTranscript(page, PEER_SESSION), null);
	assert.equal(gateway.peerChatPayload(page, PEER_SESSION), null);
	assert.deepEqual(await gateway.pollPeers({ dataDir } as never), []);
});

test('with the add-on off a registered peer session is still refused by the chat, and the delete guard and Continue in chat still see the peers', () => {
	overrideAddonForTests('peers', false);
	const ctx = registry.list()[0];
	assert.ok(ctx);
	assert.equal(gateway.isPeerSession(ctx, PEER_SESSION), true);
	assert.equal(gateway.isPeerSession(ctx, '99999999-aaaa-bbbb-cccc-000000000009'), false);
	assert.deepEqual(gateway.unfinishedPeersOf(ctx, { kind: 'plan', id: 'alpha' }).map((entry) => entry.key), [peer.key]);
	assert.equal(typeof gateway.unfinishedTasksOf(ctx), 'function');
});
