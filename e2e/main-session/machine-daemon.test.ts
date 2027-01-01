// The machine server's start and stop (packages/core/src/integrations/machine-server.ts, apps/cli/daemon.ts; plan j-one-port j-8): its record
// lives next to the list file, two starts at once start one process, daemon.ts in a listed repo shows the machine server and that dashboard's
// URL, stop is refused while another listed dashboard has a live main session (unless --force), and a server of one data folder still holding
// the port from before is taken over when a listed repo started it, refused otherwise.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, test } from 'bun:test';
import { ensureRunning, probeHealth, processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { ensureMachineServer, machinePaths, readMachineInfo, stopMachineServer } from '@agent-planner/core/integrations/machine-server.ts';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'machine-daemon-'));
const started: number[] = [];
const strays: ChildProcess[] = [];
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => {
	for (const pid of started.splice(0)) if (processAlive(pid)) process.kill(pid, 'SIGTERM');
	for (const child of strays.splice(0)) child.kill();
});

/** A machine of its own: a list file in a fresh folder with the given repos on it, and a free machine port. */
async function machine(name: string, repos: readonly string[]): Promise<{ env: NodeJS.ProcessEnv; dataOf: (repo: string) => string }> {
	const root = path.join(tmp, name);
	const env: NodeJS.ProcessEnv = { ...process.env, AGENT_PLANNER_REGISTRY: path.join(root, 'list', 'dashboards.json'), AGENT_PLANNER_SERVER_PORT: String(await freePort()), DASHBOARD_NO_POLL: '1' };
	const dataOf = (repoName: string) => path.join(root, repoName, '.agents', 'dashboard');
	for (const repoName of repos) {
		mkdirSync(path.join(dataOf(repoName), 'plans'), { recursive: true });
		addDashboard({ projectDir: path.join(root, repoName), port: 4173, name: repoName }, env);
	}
	return { env, dataOf };
}

const daemonCli = (env: NodeJS.ProcessEnv, dataDir: string, ...args: string[]) => spawnSync(process.execPath, [path.join(repo, 'apps', 'cli', 'daemon.ts'), ...args], { encoding: 'utf8', env: { ...env, AGENT_PLANNER_DATA: dataDir, DASHBOARD_PLANS_BASE: dataDir, DASHBOARD_HOOK_STATE_DIR: path.join(dataDir, '.runtime') } });

describe('the machine server', () => {
	test('its record sits next to the list file, and two starts at once start one process', async () => {
		const { env } = await machine('lock', ['shop', 'blog']);
		const [first, second] = await Promise.all([ensureMachineServer({ env }), ensureMachineServer({ env })]);
		started.push(defined(readMachineInfo(env)?.pid, 'the record'));
		assert.deepEqual([first.started, second.started].sort(), [false, true], 'one of the two started it');
		assert.equal(path.dirname(machinePaths(env).info), path.dirname(defined(env.AGENT_PLANNER_REGISTRY, 'the list')), 'the record is beside the list');
		assert.equal((await probeHealth(Number(env.AGENT_PLANNER_SERVER_PORT))).machine, true);
		assert.equal((await ensureMachineServer({ env })).started, false, 'a later start reuses it');
	});

	test("daemon.ts in a listed repo shows the machine server and its dashboard's URL; stop waits for another dashboard's live main session unless forced", async () => {
		const { env, dataOf } = await machine('stop', ['shop', 'blog']);
		const up = daemonCli(env, dataOf('shop'), 'start');
		assert.equal(up.status, 0, up.stderr);
		started.push(defined(readMachineInfo(env)?.pid, 'the record'));
		const port = Number(env.AGENT_PLANNER_SERVER_PORT);
		assert.match(up.stdout, new RegExp(`started the machine server \\(pid \\d+\\): http://127\\.0\\.0\\.1:${port}/d/shop/`));
		const status = parseJson<{ mode: string; running: boolean; url: string; pid: number }>(daemonCli(env, dataOf('shop'), 'status').stdout);
		assert.deepEqual([status.mode, status.running, status.url, status.pid], ['machine', true, `http://127.0.0.1:${port}/d/shop/`, readMachineInfo(env)?.pid]);

		// blog's plan session is alive (a chat session whose host is this test process).
		writeTestRegistry(path.join(dataOf('blog'), '.runtime'), { plans: { p: { sessionId: '44444444-aaaa-bbbb-cccc-000000000004', engine: 'chat', hostPid: process.pid } }, workers: [] });
		const refused = daemonCli(env, dataOf('shop'), 'stop');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /not stopped: the machine server also serves blog, whose main session is alive .* --force/);
		assert.equal((await probeHealth(port)).machine, true, 'still up');
		const forced = daemonCli(env, dataOf('shop'), 'stop', '--force');
		assert.equal(forced.status, 0, forced.stderr);
		assert.match(forced.stdout, /stopped the machine server/);
		assert.equal((await probeHealth(port)).answered, false);
		assert.equal(existsSync(machinePaths(env).info), false, 'the record goes with it');
	});

	test("a server of one data folder still on the machine port is taken over when a listed repo started it, refused otherwise", async () => {
		const { env, dataOf } = await machine('migrate', ['shop']);
		const port = Number(env.AGENT_PLANNER_SERVER_PORT);
		// shop's own server from before the machine server, started by ensureRunning (its daemon.json names it).
		const shopEnv = { ...env, AGENT_PLANNER_DATA: dataOf('shop'), DASHBOARD_PLANS_BASE: dataOf('shop'), DASHBOARD_HOOK_STATE_DIR: path.join(dataOf('shop'), '.runtime') };
		const old = await ensureRunning({ stateDir: path.join(dataOf('shop'), '.runtime'), port, env: shopEnv });
		started.push(defined(old.pid ?? undefined, 'the old server'));
		const taken = await ensureMachineServer({ env });
		started.push(defined(taken.pid ?? undefined, 'the machine server'));
		assert.equal(taken.started, true);
		assert.equal(processAlive(defined(old.pid ?? undefined, 'the old pid')), false, "shop's old server was stopped");
		assert.equal((await probeHealth(port)).machine, true);
		assert.ok((await stopMachineServer({ env, force: true })).hasOwnProperty('stopped'));

		// Another repo's server, not on the list, holding the port: refused, nothing stopped.
		const other = path.join(tmp, 'migrate', 'elsewhere', '.agents', 'dashboard');
		mkdirSync(other, { recursive: true });
		const stranger = spawn(process.execPath, [path.join(repo, 'apps', 'server', 'server.ts')], { env: { ...env, DASHBOARD_PORT: String(port), DASHBOARD_PLANS_BASE: other, AGENT_PLANNER_DATA: other, DASHBOARD_HOOK_STATE_DIR: path.join(other, '.runtime') }, stdio: 'ignore' });
		strays.push(stranger);
		for (let attempt = 0; attempt < 60 && !(await probeHealth(port)).answered; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
		await assert.rejects(ensureMachineServer({ env }), /port \d+ is taken by another repo's dashboard \(id [0-9a-f]{16}\): stop it from the repo that started it/);
		assert.equal((await probeHealth(port)).machine, false, 'the stranger still holds it');
	});
});
