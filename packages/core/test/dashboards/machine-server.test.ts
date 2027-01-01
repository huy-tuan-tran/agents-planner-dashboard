// The machine server's bookkeeping (packages/core/src/integrations/machine-server.ts): its record beside the list file, its port (D4), a data
// folder's list entry (D6), and which listed dashboards a stop would cut off. Starting and stopping the process is in
// e2e/main-session/machine-daemon.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { dashboardsInUse, listedEntryOf, machinePaths, machinePort } from '../../src/integrations/machine-server.ts';
import { addDashboard } from '../../src/storage/dashboard-list.ts';
import { registryPaths } from '../../src/storage/sessions.ts';

const root = mkdtempSync(path.join(tmpdir(), 'machine-server-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const env: NodeJS.ProcessEnv = { HOME: root, AGENT_PLANNER_REGISTRY: path.join(root, 'list', 'dashboards.json') };
const dataOf = (name: string) => path.join(root, name, '.agents', 'dashboard');
for (const name of ['shop', 'blog']) {
	mkdirSync(path.join(dataOf(name), 'plans'), { recursive: true });
	addDashboard({ projectDir: path.join(root, name), port: 4173, name }, env);
}

test('the record and log sit beside the list file, so another list keeps its own', () => {
	assert.deepEqual(machinePaths(env), { info: path.join(root, 'list', 'server.json'), log: path.join(root, 'list', '.server.log'), lock: path.join(root, 'list', '.server.lock') });
	assert.equal(path.dirname(machinePaths({ HOME: root }).info), path.join(root, '.config', 'agent-planner'));
});

test('the machine port: AGENT_PLANNER_SERVER_PORT, else the recorded one, else 4173', () => {
	assert.equal(machinePort(env), 4173);
	writeFileSync(machinePaths(env).info, JSON.stringify({ pid: 1, port: 4300, startedBy: 'cli', startedAt: '' }));
	assert.equal(machinePort(env), 4300);
	assert.equal(machinePort({ ...env, AGENT_PLANNER_SERVER_PORT: '4400' }), 4400);
	assert.equal(machinePort({ ...env, AGENT_PLANNER_SERVER_PORT: '80' }), 4300, 'a port outside 1024-65535 is ignored');
});

test("a data folder's list entry, and the dashboards a stop would cut off", () => {
	assert.equal(listedEntryOf(dataOf('shop'), env)?.name, 'shop');
	assert.equal(listedEntryOf(path.join(root, 'nowhere'), env), undefined);
	assert.deepEqual(dashboardsInUse(env), []);
	const blogRuntime = path.join(dataOf('blog'), '.runtime');
	mkdirSync(blogRuntime, { recursive: true });
	writeFileSync(registryPaths(blogRuntime).file, JSON.stringify({ plans: { p: { sessionId: 's', engine: 'chat', hostPid: process.pid } }, projects: {}, workers: [] }));
	assert.deepEqual(dashboardsInUse(env), ['blog']);
	assert.deepEqual(dashboardsInUse(env, dataOf('blog')), [], "the caller's own dashboard does not count");
});
