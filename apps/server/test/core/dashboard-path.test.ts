// One server, two dashboards (apps/server/src/dashboard-path.ts): a request names its dashboard with /d/<name>/, every route, the event stream and
// the WebSocket answer from that dashboard only, a POST writes only its folder, and the guards hold as before. The server runs in this process
// (createDashboardServer, the factory server.ts uses); the machine server's own start, from the list, is j-7's e2e.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { WebSocket } from 'ws';
import { planPaths } from '@agent-planner/core/storage/plans.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { DashboardContext } from '../../src/context.ts';
import type { PlanSummary, StatePayload } from '../../src/types.ts';

// The Host allowlist is read from DASHBOARD_PORT when config.ts loads, so the port is chosen before the server's modules are imported.
const port = await freePort();
process.env.DASHBOARD_PORT = String(port);
// config.ts reads the port once, for the first test file of the process; this file's own port is allowed explicitly so the order of files never matters.
const { ALLOWED_HOSTS } = await import('../../src/config.ts');
ALLOWED_HOSTS.add(`127.0.0.1:${port}`).add(`localhost:${port}`);
const { createDashboardContext } = await import('../../src/context.ts');
const { createDashboardServer } = await import('../../src/http-server.ts');
const { createRegistry } = await import('../../src/registry.ts');
const { broadcast } = await import('../../src/payload.ts');

// A busy machine can hold a probe past the product's 500 ms default, and a probe that times out reads as "no answer".
const PROBE_MS = 20_000;
const origin = `http://127.0.0.1:${port}`;
const folders: string[] = [];
const registry = createRegistry();
let server: Server;

/** A dashboard named `name` whose data folder holds the given plans, each with one task titled `<name>:<plan>`. */
function dashboardWith(name: string, planIds: readonly string[]): DashboardContext {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), `dashboard-path-${name}-`));
	folders.push(repoRoot);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	for (const id of planIds) {
		const paths = planPaths(dataDir, id);
		mkdirSync(paths.root, { recursive: true });
		writeFileSync(path.join(paths.stateDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 't1', title: `${name}:${id}`, status: 'pending' }], findings: [], log: [] }));
	}
	return createDashboardContext({ name, dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot });
}

const post = (pathname: string, body: unknown, header = '1') =>
	fetch(`${origin}${pathname}`, { method: 'POST', headers: { origin, 'x-dashboard': header, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const planIdsOf = async (pathname: string) => (await jsonBody<{ plans: PlanSummary[] }>(await fetch(`${origin}${pathname}`))).plans.map((plan) => plan.id).sort();
const commentsFile = (ctx: DashboardContext, plan: string) => planPaths(ctx.dataDir, plan).commentsPath;

let a: DashboardContext;
let b: DashboardContext;

beforeAll(async () => {
	a = registry.add(dashboardWith('a', ['alpha']), { watchRoot: null, pollGit: false });
	b = registry.add(dashboardWith('b', ['alpha', 'only-b']), { watchRoot: null, pollGit: false });
	server = createDashboardServer(registry, 'machine').server;
	await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
	await waitFor(async () => (await jsonBody<StatePayload>(await fetch(`${origin}/d/b/api/state?plan=alpha`))).tasks.length === 1, "b's alpha loaded");
	await waitFor(async () => (await jsonBody<StatePayload>(await fetch(`${origin}/d/a/api/state?plan=alpha`))).tasks.length === 1, "a's alpha loaded");
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	registry.disposeAll();
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

describe('a request names its dashboard', () => {
	test('each prefix answers from its own dashboard; an unknown name and a plan of another dashboard are 404', async () => {
		assert.deepEqual(await planIdsOf('/d/a/api/plans'), ['alpha']);
		assert.deepEqual(await planIdsOf('/d/b/api/plans'), ['alpha', 'only-b']);
		const alphaOfA = await jsonBody<StatePayload>(await fetch(`${origin}/d/a/api/state?plan=alpha`));
		assert.deepEqual(alphaOfA.tasks.map((task) => task.title), ['a:alpha']);
		assert.equal((await fetch(`${origin}/d/zzz/api/plans`)).status, 404);
		assert.equal((await fetch(`${origin}/d/A!/api/plans`)).status, 404);
		assert.equal((await fetch(`${origin}/d/a/api/state?plan=only-b`)).status, 404);
		assert.equal((await fetch(`${origin}/d/b/api/state?plan=only-b`)).status, 200);
	});

	test('a page shell is served under the prefix and a redirect stays inside it', async () => {
		const page = await fetch(`${origin}/d/a/plan/alpha`);
		assert.equal(page.status, 200);
		assert.match(page.headers.get('content-type') ?? '', /text\/html/);
		const moved = await fetch(`${origin}/d/a/?plan=alpha`, { redirect: 'manual' });
		assert.equal(moved.status, 302);
		assert.equal(moved.headers.get('location'), '/d/a/plan/alpha');
	});

	test('each dashboard answers its own health id; the port itself answers as the machine server', async () => {
		const { probeHealth } = await import('@agent-planner/core/integrations/daemon.ts');
		assert.deepEqual(await probeHealth(port, PROBE_MS, 'a'), { answered: true, id: a.id, machine: false });
		assert.deepEqual(await probeHealth(port, PROBE_MS, 'b'), { answered: true, id: b.id, machine: false });
		assert.deepEqual(await probeHealth(port, PROBE_MS), { answered: true, id: null, machine: true });
		assert.deepEqual(await probeHealth(port, PROBE_MS, 'zzz'), { answered: false, id: null, machine: false });
	});

	test('unprefixed on the machine server: the shared static files and the empty lists of the home, no dashboard route and no write', async () => {
		assert.equal((await fetch(`${origin}/style.css`)).status, 200);
		assert.deepEqual(await (await fetch(`${origin}/api/plans`)).json(), { plans: [], projects: [], globalDocs: [] }, "the home's lists: no dashboard of its own");
		assert.equal((await fetch(`${origin}/api/state?plan=alpha`)).status, 404);
		assert.equal((await post('/api/comments', { plan: 'alpha', doc: 'state:tasks:t1', text: 'where to?' })).status, 404);
	});
});

describe('writes and pushes stay in their dashboard', () => {
	test("a POST under /d/a/ writes only a's folder; an x-dashboard naming another dashboard is refused", async () => {
		assert.equal((await post('/d/a/api/comments', { plan: 'alpha', doc: 'state:tasks:t1', text: 'only for a' }, 'b')).status, 403);
		assert.equal(existsSync(commentsFile(a, 'alpha')), false);
		const created = await post('/d/a/api/comments', { plan: 'alpha', doc: 'state:tasks:t1', text: 'only for a' }, 'a');
		assert.equal(created.status, 201);
		assert.match(readFileSync(commentsFile(a, 'alpha'), 'utf8'), /only for a/);
		assert.equal(existsSync(commentsFile(b, 'alpha')), false, "b's plan alpha has no comment");
		assert.equal((await post('/d/b/api/comments', { plan: 'alpha', doc: 'state:tasks:t1', text: 'only for b' })).status, 201);
		assert.doesNotMatch(readFileSync(commentsFile(a, 'alpha'), 'utf8'), /only for b/);
	});

	test("the event stream and the WebSocket under a prefix get that dashboard's snapshots only", async () => {
		const events = await fetch(`${origin}/d/b/events?plan=alpha`);
		const reader = events.body?.getReader();
		assert.ok(reader);
		const first = new TextDecoder().decode((await reader.read()).value);
		assert.match(first, /b:alpha/);
		assert.doesNotMatch(first, /a:alpha/);
		await reader.cancel();

		const frames: string[] = [];
		const socket = new WebSocket(`ws://127.0.0.1:${port}/d/a/ws?plan=alpha`, { headers: { origin } });
		socket.on('message', (data) => frames.push(String(data)));
		await waitFor(() => frames.length > 0, "a's first snapshot");
		assert.match(defined(frames[0], "a's first frame"), /a:alpha/);
		const before = frames.length;
		broadcast(defined(b.plans.get('alpha'), "b's alpha"));
		const alphaOfA = defined(a.plans.get('alpha'), "a's alpha");
		broadcast(alphaOfA);
		await waitFor(() => frames.length > before, "a's own push");
		assert.ok(frames.slice(before).every((frame) => !frame.includes('b:alpha')), "b's push never reaches a's socket");
		socket.close();

		const refused = new WebSocket(`ws://127.0.0.1:${port}/d/zzz/ws?plan=alpha`, { headers: { origin } });
		const outcome = await new Promise<string>((resolve) => {
			refused.on('open', () => resolve('open'));
			refused.on('error', () => resolve('refused'));
		});
		assert.equal(outcome, 'refused');
	});
});


test('single mode: unprefixed requests reach its one dashboard and a prefix is unknown', async () => {
	const { resolveDashboard } = await import('../../src/dashboard-path.ts');
	const single = dashboardWith('', []);
	const oneDashboard = { ...registry, get: (name: string) => (name === '' ? single : undefined) };
	const request = (url: string) => Object.assign(Object.create(null), { url, headers: {} });
	const plain = request('/api/plans');
	assert.deepEqual(resolveDashboard(oneDashboard, 'single', plain), { kind: 'dashboard', ctx: single });
	assert.equal(plain.url, '/api/plans', 'the path is left as it is');
	assert.deepEqual(resolveDashboard(oneDashboard, 'single', request('/d/a/api/plans')), { kind: 'unknown' });
	const prefixed = request('/d/a');
	assert.equal(resolveDashboard(registry, 'machine', prefixed).kind, 'dashboard');
	assert.equal(prefixed.url, '/', '/d/<name> alone is its home');
});
