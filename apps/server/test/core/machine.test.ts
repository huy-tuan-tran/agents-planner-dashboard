// The machine registry (apps/server/src/machine.ts, decision D5): a listed dashboard loads when a request names it or a main session of it is
// alive, stays loaded while a page of it is open or that session lives (so its daemon tick keeps writing the main-session health), and is
// unloaded once nobody has used it for a while; a dashboard the list drops is removed, and the starter's folders leave the environment.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { addDashboard, removeDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { MACHINE_SCRUBBED, createMachineRegistry, scrubMachineEnv } from '../../src/machine.ts';
import type { SseClient } from '../../src/types.ts';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'machine-registry-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const env: NodeJS.ProcessEnv = { ...process.env, AGENT_PLANNER_REGISTRY: path.join(tmp, 'dashboards.json') };

function listed(name: string): string {
	const project = path.join(tmp, name);
	const dataDir = path.join(project, '.agents', 'dashboard');
	mkdirSync(path.join(dataDir, 'plans'), { recursive: true });
	addDashboard({ projectDir: project, port: 4173, name }, env);
	return dataDir;
}

test('loaded on use or while a main session lives, kept while a page is open, unloaded when idle, removed when the list drops it', () => {
	const liveData = listed('live');
	listed('viewed');
	listed('idle');
	// A chat session's liveness is its host process: this test process stands in for a running host.
	writeTestRegistry(path.join(liveData, '.runtime'), { plans: { p: { sessionId: 'a1b2c3d4-0000-4000-8000-000000000000', engine: 'chat', hostPid: process.pid } }, workers: [] });
	const machine = createMachineRegistry({ env, startOptions: () => ({ watchRoot: null, pollGit: false }), idleMs: 1000 });
	try {
		assert.deepEqual(machine.listed().map((entry) => entry.name).sort(), ['idle', 'live', 'viewed']);
		assert.deepEqual(machine.list(), [], 'nothing is loaded before it is used');
		const now = Date.now();
		machine.keepAlive(now);
		assert.deepEqual(machine.list().map((ctx) => ctx.name), ['live'], 'a live main session loads its dashboard with no page open');
		assert.ok(defined(machine.get('live'), 'live').handles.timers.length > 0, 'and starts its daemon tick');

		const viewed = defined(machine.get('viewed'), 'viewed');
		viewed.sseClients.add(Object.assign(Object.create(null), { planId: 'x', end: () => undefined }) as SseClient);
		assert.ok(machine.get('idle'), 'a request loads a listed dashboard');
		assert.equal(machine.get('unlisted'), undefined);
		assert.deepEqual(machine.list().map((ctx) => ctx.name).sort(), ['idle', 'live', 'viewed']);

		machine.keepAlive(Date.now() + 5000);
		assert.deepEqual(machine.list().map((ctx) => ctx.name).sort(), ['live', 'viewed'], 'the idle one is unloaded; the open page and the live session keep theirs');
		assert.ok(machine.listed().some((entry) => entry.name === 'idle'), 'still listed: the next request loads it again');

		assert.ok(removeDashboard('viewed', env));
		machine.reloadList();
		assert.equal(machine.get('viewed'), undefined);
		assert.equal(viewed.sseClients.size, 0, 'its open page was closed');
		assert.deepEqual(machine.list().map((ctx) => ctx.name), ['live']);
	} finally {
		machine.disposeAll();
	}
});

test("the machine server drops the starter's folders and single mode's test knobs from its environment", () => {
	const started: NodeJS.ProcessEnv = { PATH: '/bin', AGENT_PLANNER_DATA: '/a', DASHBOARD_HOOK_STATE_DIR: '/a/rt', AGENT_PLANNER_PROJECT: '/a', DASHBOARD_ROOT: '/r', AGENT_PLANNER_PLAN: 'tera', DASHBOARD_PORT: '4173', AGENT_PLANNER_REGISTRY: '/list.json' };
	scrubMachineEnv(started);
	assert.deepEqual(started, { PATH: '/bin', DASHBOARD_PORT: '4173', AGENT_PLANNER_REGISTRY: '/list.json' });
	assert.ok(MACHINE_SCRUBBED.includes('CLAUDE_PROJECT_DIR'));
});
