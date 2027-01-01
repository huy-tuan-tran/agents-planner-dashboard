// GET /api/dashboards and the health id through a real machine server (server.ts --machine): scratch data folders on a list, hostile list
// entries skipped, every other dashboard read from its folder on the request with same-origin links (/d/<name>/...), never a probe of a port
// (stand-ins answering /api/health count any), and a reply that holds no path, session id or item title.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { dashboardId } from '@agent-planner/core/integrations/daemon.ts';
import { buildItem } from '@agent-planner/core/storage/pending-core.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { DashboardsResponse } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-list-server-')));
const servers: ChildProcess[] = [];
const fakes: ReturnType<typeof Bun.serve>[] = [];
afterAll(() => {
	for (const server of servers) server.kill();
	for (const fake of fakes) void fake.stop(true);
	rmSync(tmp, { recursive: true, force: true });
});

const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const SECRET_TITLE = 'Secret review title';
const SESSION_ID = '44444444-aaaa-bbbb-cccc-000000000004';

/** A repo with a data folder holding project `apd` (plan alpha with one review item) and a plan in no project. */
function repoFolder(name: string): { root: string; data: string } {
	const root = path.join(tmp, name);
	const data = path.join(root, '.agents', 'dashboard');
	mkdirSync(data, { recursive: true });
	createPlan(data, { id: 'alpha', title: `Alpha of ${name}` });
	createPlan(data, { id: 'loose', title: 'Loose' });
	createProject(data, { id: 'apd', title: `APD of ${name}`, ...CALLER });
	addPlans(data, 'apd', ['alpha'], CALLER);
	writeFileSync(path.join(extraPlanDir(data, 'alpha'), 'pending', '20261120-review-secret.md'), buildItem({ kind: 'review', title: SECRET_TITLE, body: 'x', created: '2026-11-20T00:00:00Z' }));
	mkdirSync(path.join(data, '.runtime'), { recursive: true });
	writeFileSync(path.join(data, '.runtime', 'sessions.json'), JSON.stringify({ plans: {}, projects: { apd: { sessionId: SESSION_ID, terminal: 'term_secret', registeredAt: '' } }, workers: [] }));
	return { root, data };
}

/** A stand-in for another repo's server: answers /api/health with `id` and counts the probes. */
async function fakeServer(id: string | null): Promise<{ port: number; hits: () => number }> {
	const port = await freePort();
	let hits = 0;
	fakes.push(
		Bun.serve({
			port,
			hostname: '127.0.0.1',
			fetch(req) {
				if (new URL(req.url).pathname !== '/api/health') return new Response('no', { status: 404 });
				hits += 1;
				return Response.json(id === null ? { ok: true } : { ok: true, id });
			},
		}),
	);
	return { port, hits: () => hits };
}

let origin = '';
let self: { root: string; data: string };
let other: { root: string; data: string };
let otherServer: { port: number; hits: () => number };
let takenServer: { port: number; hits: () => number };
const listFile = path.join(tmp, 'list', 'dashboards.json');

beforeAll(async () => {
	self = repoFolder('self-repo');
	other = repoFolder('other-repo');
	const taken = repoFolder('taken-repo');
	otherServer = await fakeServer(dashboardId(other.data));
	takenServer = await fakeServer('ffffffffffffffff');
	// Hostile entries: a path outside the layouts, a data folder reached through a symlink, a state file that is a symlink to a secret.
	const linkedRoot = path.join(tmp, 'linked-root');
	symlinkSync(other.root, linkedRoot);
	const secret = path.join(tmp, 'secret.json');
	writeFileSync(secret, JSON.stringify({ tasks: [{ status: 'done' }, { status: 'done' }, { status: 'done' }] }));
	const sneaky = repoFolder('sneaky-repo');
	rmSync(path.join(extraPlanDir(sneaky.data, 'alpha'), 'state.json'), { force: true });
	symlinkSync(secret, path.join(extraPlanDir(sneaky.data, 'alpha'), 'state.json'));
	const entry = (name: string, repo: { root: string; data: string }, port: number) => ({ name, dataDir: repo.data, projectRoot: repo.root, port, addedAt: '2026-11-25T00:00:00Z' });
	mkdirSync(path.dirname(listFile), { recursive: true });
	writeFileSync(
		listFile,
		JSON.stringify({
			version: 1,
			dashboards: [
				entry('self-repo', self, 4999),
				entry('other-repo', other, otherServer.port),
				entry('taken-repo', taken, takenServer.port),
				entry('stopped-repo', sneaky, await freePort()),
				{ name: 'outside', dataDir: tmp, projectRoot: tmp, port: 5000, addedAt: 'x' },
				{ name: 'through-link', dataDir: path.join(linkedRoot, '.agents', 'dashboard'), projectRoot: linkedRoot, port: 5001, addedAt: 'x' },
				{ name: '../../etc', dataDir: '/etc', projectRoot: '/', port: 5002, addedAt: 'x' },
			],
		}),
	);
	const port = await freePort();
	const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts'), '--machine'], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_REGISTRY: listFile, DASHBOARD_ORCA_BIN: path.join(tmp, 'no-orca') },
		stdio: 'ignore',
	});
	servers.push(server);
	origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin, { path: '/d/self-repo/api/plans', ready: (response) => response.ok });
});

const dashboards = async (prefix = '/d/self-repo') => jsonBody<DashboardsResponse>(await fetch(`${origin}${prefix}/api/dashboards`));

describe('GET /api/health', () => {
	test('answers this dashboard\'s id, a hash of its data folder', async () => {
		const health = await jsonBody<{ ok: boolean; id: string }>(await fetch(`${origin}/d/self-repo/api/health`));
		assert.deepEqual(health, { ok: true, id: dashboardId(self.data) });
	});
});

describe('GET /api/dashboards', () => {
	test('lists the other dashboards from their folders with same-origin cards and the skipped entries; this one is left out; nothing is probed', async () => {
		const reply = await dashboards();
		assert.deepEqual(reply.self, { name: 'self-repo' });
		assert.ok(!reply.others.some((one) => one.name === 'self-repo'));
		const byName = new Map(reply.others.map((one) => [one.name, one]));
		for (const name of ['other-repo', 'taken-repo', 'stopped-repo']) assert.equal(byName.get(name)?.state, 'ok', name);
		assert.equal(byName.get('other-repo')?.loaded, false, 'reading its summary does not load it');
		assert.equal(byName.get('outside')?.state, 'skipped');
		assert.equal(byName.get('through-link')?.state, 'skipped');
		assert.ok(!byName.has('../../etc'), 'an entry without a valid name is not shown at all');
		const otherRepo = defined(byName.get('other-repo'), 'other-repo');
		const project = defined(otherRepo.projects[0], 'its project');
		assert.equal(project.title, 'APD of other-repo');
		assert.equal(project.href, '/d/other-repo/project/apd', 'a link on this server');
		assert.equal(project.stats.toReview, 1);
		assert.equal(project.stats.oldestToReviewAt, '2026-11-20T00:00:00.000Z');
		assert.deepEqual(otherRepo.loosePlans, { count: 1, toReview: 0, waitingUser: 0 });
		const sneaky = defined(byName.get('stopped-repo')?.projects[0], 'the sneaky repo\'s project');
		assert.equal(sneaky.stats.tasksDone, 0, 'a symlinked state.json is not read');
		const text = JSON.stringify(reply);
		for (const secret of [tmp, SECRET_TITLE, SESSION_ID, SESSION_ID.slice(0, 8), 'term_secret']) assert.ok(!text.includes(secret), `the reply holds no ${secret}`);
		await dashboards();
		assert.equal(otherServer.hits() + takenServer.hits(), 0, 'no port is ever probed');
		assert.equal((await dashboards()).others.find((one) => one.name === 'other-repo')?.loaded, false);
		await fetch(`${origin}/d/other-repo/api/plans`);
		assert.equal((await dashboards()).others.find((one) => one.name === 'other-repo')?.loaded, true, 'a request to it loads it');
	});

	test('on the home (unprefixed) every listed dashboard is listed and no dashboard is `self`', async () => {
		const reply = await dashboards('');
		assert.equal(reply.self, null);
		assert.ok(reply.others.some((one) => one.name === 'self-repo' && one.state === 'ok'));
	});
});
