// The SessionStart and SessionEnd hooks with the machine server (apps/hooks/session-start.ts, session-end.ts; plan j-one-port j-9): a session
// in a repo on the machine's list starts or reuses the one machine server and is told its dashboard's /d/<name>/ URL; one in a repo off the list
// gets a server of its own, as before. The end of one project's main session leaves the machine server up while another listed dashboard has
// a live main session, and /clear or /resume never stop it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, test } from 'bun:test';
import { probeHealth, processAlive, readDaemonInfo, stopServer } from '@agent-planner/core/integrations/daemon.ts';
import { readMachineInfo } from '@agent-planner/core/integrations/machine-server.ts';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'machine-hooks-'));
const pids: number[] = [];
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => {
	for (const pid of pids.splice(0)) if (processAlive(pid)) process.kill(pid, 'SIGTERM');
});

const MAIN = 'abcdef12-1111-2222-3333-555555555555';
const OTHER_MAIN = 'abcdef12-1111-2222-3333-666666666666';

/** A machine of its own (a list file, a free machine port) with the given repos on it; a repo's data folder holds a plans/ folder. */
async function machine(name: string, listed: readonly string[]): Promise<{ env: NodeJS.ProcessEnv; root: string; port: number }> {
	const root = path.join(tmp, name);
	const port = await freePort();
	const env: NodeJS.ProcessEnv = { ...process.env, AGENT_PLANNER_REGISTRY: path.join(root, 'list', 'dashboards.json'), AGENT_PLANNER_SERVER_PORT: String(port), DASHBOARD_NO_POLL: '1' };
	for (const repoName of ['shop', 'blog', 'solo']) mkdirSync(path.join(root, repoName, '.agents', 'dashboard', 'plans'), { recursive: true });
	for (const repoName of listed) addDashboard({ projectDir: path.join(root, repoName), port: 4173, name: repoName }, env);
	return { env, root, port };
}

/** A hook run as a session in `repoName` runs it: its folder is the project (so no worktree rule of this checkout applies), its data folder named. */
function hook(world: { env: NodeJS.ProcessEnv; root: string }, script: string, repoName: string, input: object, extra: NodeJS.ProcessEnv = {}) {
	const project = path.join(world.root, repoName);
	const data = path.join(project, '.agents', 'dashboard');
	const env: NodeJS.ProcessEnv = { ...world.env, CLAUDE_PROJECT_DIR: project, AGENT_PLANNER_DATA: data, DASHBOARD_PLANS_BASE: data, AGENT_PLANNER_PROJECT: project, ...extra };
	delete env.DASHBOARD_HOOK_STATE_DIR;
	return spawnSync(process.execPath, [path.join(repo, 'apps', 'hooks', script)], { cwd: project, env, input: JSON.stringify(input), encoding: 'utf8' });
}
const runtimeOf = (world: { root: string }, repoName: string) => path.join(world.root, repoName, '.agents', 'dashboard', '.runtime');

describe('SessionStart and SessionEnd on the machine server', () => {
	test("a listed repo's session starts the machine server and is told its /d/<name>/; a second listed repo's reuses it", async () => {
		const w = await machine('start', ['shop', 'blog']);
		const first = hook(w, 'session-start.ts', 'shop', { session_id: MAIN });
		assert.equal(first.status, 0, first.stderr);
		assert.match(first.stdout, new RegExp(`\\[dashboard\\] started the dashboard stack: http://127\\.0\\.0\\.1:${w.port}/d/shop/ \\(one server for every dashboard on this machine`));
		const record = readMachineInfo(w.env);
		pids.push(record?.pid ?? 0);
		assert.equal(record?.startedBy, 'hook');
		assert.equal((await probeHealth(w.port)).machine, true);
		const second = hook(w, 'session-start.ts', 'blog', { session_id: OTHER_MAIN });
		assert.equal(second.status, 0, second.stderr);
		assert.doesNotMatch(second.stdout, /started the dashboard stack/, 'already up: nothing to say');
		assert.equal(readMachineInfo(w.env)?.pid, record?.pid, 'the same process');
	});

	test("a listed repo whose settings still name an old port of its own (DASHBOARD_PORT=4174) gets the machine server and a working URL", async () => {
		const w = await machine('legacy', ['shop']);
		const started = hook(w, 'session-start.ts', 'shop', { session_id: MAIN }, { DASHBOARD_PORT: '4174' });
		assert.equal(started.status, 0, started.stderr);
		pids.push(readMachineInfo(w.env)?.pid ?? 0);
		const url = new RegExp(`http://127\\.0\\.0\\.1:${w.port}/d/shop/`).exec(started.stdout)?.[0];
		assert.ok(url, started.stdout);
		assert.equal((await fetch(`${url}api/plans`)).status, 200, 'the URL it printed serves shop');
		assert.equal(readDaemonInfo(runtimeOf(w, 'shop')), null, 'no server of its own on 4174');
	});

	test('a repo off the list still gets a server of its own', async () => {
		const w = await machine('single', ['shop']);
		const port = await freePort();
		const started = hook(w, 'session-start.ts', 'solo', { session_id: MAIN }, { DASHBOARD_PORT: String(port) });
		assert.equal(started.status, 0, started.stderr);
		assert.match(started.stdout, new RegExp(`started the dashboard stack: http://127\\.0\\.0\\.1:${port} \\(it stops when the main session ends`));
		pids.push(readDaemonInfo(runtimeOf(w, 'solo'))?.pid ?? 0);
		assert.equal(readMachineInfo(w.env), null, 'no machine server');
		await stopServer(runtimeOf(w, 'solo'));
	});

	test("the end of one project's main session leaves it up while another listed dashboard's lives; /clear and /resume never stop it", async () => {
		const w = await machine('end', ['shop', 'blog']);
		assert.equal(hook(w, 'session-start.ts', 'shop', { session_id: MAIN }).status, 0);
		pids.push(readMachineInfo(w.env)?.pid ?? 0);
		writeTestRegistry(runtimeOf(w, 'shop'), { plans: { launch: { sessionId: MAIN, terminal: null } }, workers: [] });
		// blog's main session is alive (a chat session whose host is this test process).
		writeTestRegistry(runtimeOf(w, 'blog'), { plans: { posts: { sessionId: OTHER_MAIN, engine: 'chat', hostPid: process.pid } }, workers: [] });
		assert.equal(hook(w, 'session-end.ts', 'shop', { session_id: MAIN, reason: 'logout' }).status, 0);
		assert.equal((await probeHealth(w.port)).machine, true, "blog's main session keeps it up");

		writeTestRegistry(runtimeOf(w, 'blog'), { plans: {}, workers: [] });
		for (const reason of ['clear', 'resume']) {
			assert.equal(hook(w, 'session-end.ts', 'shop', { session_id: MAIN, reason }).status, 0);
			assert.equal((await probeHealth(w.port)).machine, true, `${reason} goes on in the same terminal`);
		}
		assert.equal(hook(w, 'session-end.ts', 'shop', { session_id: MAIN, reason: 'logout' }).status, 0);
		assert.equal((await probeHealth(w.port)).answered, false, 'no listed dashboard has a live main session: the hook-started server stops');
	});

	test("a session that starts in a terminal marks another listed dashboard's registration of that terminal displaced; its own registration only follows it", async () => {
		const w = await machine('takeover', ['shop', 'blog', 'solo']);
		const pane = 'tab1:leaf1';
		writeTestRegistry(runtimeOf(w, 'shop'), { plans: {}, projects: { shop: { sessionId: MAIN, terminal: 'term_old', pane } }, workers: [] });
		writeTestRegistry(runtimeOf(w, 'blog'), { plans: {}, projects: { blog: { sessionId: OTHER_MAIN, terminal: 'term_new', pane }, other: { sessionId: OTHER_MAIN, terminal: 'term_other', pane: 'tab2:leaf1' } }, workers: [] });
		const started = hook(w, 'session-start.ts', 'shop', { session_id: MAIN, source: 'resume' }, { ORCA_TERMINAL_HANDLE: 'term_new', ORCA_AGENT_PANE: pane });
		assert.equal(started.status, 0, started.stderr);
		pids.push(readMachineInfo(w.env)?.pid ?? 0);
		const blog = readRegistry(runtimeOf(w, 'blog')).projects;
		assert.equal(blog.blog?.displacedBy, MAIN, "blog's main session no longer runs in that terminal");
		assert.equal(blog.other?.displacedBy, undefined, 'another pane is left alone');
		const shop = readRegistry(runtimeOf(w, 'shop')).projects.shop;
		assert.deepEqual([shop?.sessionId, shop?.terminal, shop?.displacedBy], [MAIN, 'term_new', undefined], 'its own session still runs there: it only gets the new handle');
		assert.equal(existsSync(path.join(runtimeOf(w, 'solo'), 'sessions.json')), false, 'a dashboard with no registry gets none');
	});
});
