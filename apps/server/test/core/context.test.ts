// A dashboard's context (apps/server/src/context.ts): two data folders that both hold a plan `alpha` get two contexts that share no runtime,
// client, activity entry, rate limit or cache, and the payloads, pushes and daemon tick of one never read or reach the other. Serving both from
// one server (plan j-one-port) rests on this.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { globalPaths, planPaths } from '@agent-planner/core/storage/plans.ts';
import { createDashboardContext, type DashboardContext } from '../../src/context.ts';
import { daemonTick } from '../../src/daemon-tick.ts';
import { broadcast, composePayload, planSummaries } from '../../src/payload.ts';
import { createPlanRuntime } from '../../src/plan-runtime.ts';
import { syncPlans } from '../../src/plans.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { SseClient } from '../../src/types.ts';

const folders: string[] = [];
afterAll(() => {
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A data folder holding plan `alpha` (titled after the folder, one task), and its context with nothing loaded. */
async function dashboardFolder(name: string): Promise<DashboardContext> {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), `context-${name}-`));
	folders.push(repoRoot);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	const paths = planPaths(dataDir, 'alpha');
	mkdirSync(paths.root, { recursive: true });
	writeFileSync(path.join(paths.stateDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 't1', title: `task of ${name}`, status: 'pending' }], findings: [], log: [] }));
	writeFileSync(path.join(paths.root, 'plan-meta.json'), JSON.stringify({ title: name, status: 'active' }));
	return createDashboardContext({ name, dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot });
}

/** dashboardFolder with plan `alpha`'s runtime made by hand and loaded. */
async function dashboardWithAlpha(name: string): Promise<DashboardContext> {
	const ctx = await dashboardFolder(name);
	const paths = planPaths(ctx.dataDir, 'alpha');
	const dataDir = ctx.dataDir;
	const runtime = createPlanRuntime({ ctx, id: 'alpha', title: name, stateDir: paths.stateDir, docsDir: paths.docsDir, globalDocsDir: globalPaths(dataDir).docsDir, commentsPath: paths.commentsPath, pendingRoot: paths.pendingRoot, dbPath: paths.dbPath });
	await runtime.loadState();
	ctx.plans.set('alpha', runtime);
	return ctx;
}

test('two contexts with a plan of the same id share no entry', async () => {
	const a = await dashboardWithAlpha('a');
	const b = await dashboardWithAlpha('b');
	try {
		assert.notEqual(a.id, b.id, 'each data folder has its own health id');

		const alphaOfA = a.plans.get('alpha');
		const alphaOfB = b.plans.get('alpha');
		assert.ok(alphaOfA && alphaOfB);
		assert.notEqual(alphaOfA, alphaOfB);
		assert.deepEqual(alphaOfA.state.tasks.map((task) => task.title), ['task of a']);
		assert.deepEqual(alphaOfB.state.tasks.map((task) => task.title), ['task of b']);
		a.plans.delete('alpha');
		assert.ok(b.plans.has('alpha'), 'dropping a plan from one dashboard leaves the other');
		a.plans.set('alpha', alphaOfA);

		assert.notEqual(a.live, b.live);
		a.live.git.status = 'M changed.ts';
		a.live.started = true;
		assert.equal(b.live.git.status, '');
		assert.equal(b.live.started, false);
		assert.notEqual(a.live.projects, b.live.projects);

		const client = Object.assign(Object.create(null), { planId: 'alpha' }) as SseClient;
		a.sseClients.add(client);
		assert.equal(b.sseClients.size, 0);
		assert.notEqual(a.wsClients, b.wsClients);

		a.activityLog.push({ kind: 'main', plan: 'alpha', text: 'only in a' });
		assert.deepEqual(a.activityLog.snapshot().map((entry) => ('text' in entry ? entry.text : entry.path)), ['only in a']);
		assert.deepEqual(b.activityLog.snapshot(), []);

		a.limits.nudge.set('plan:alpha', Date.now());
		a.tick.lastMainState.set('alpha', 'alive');
		a.chat.tracedEnds.add('epoch-1');
		a.peers.polling.add('plan:alpha');
		a.projectFiles.set('p', { id: 'p', title: 'P', status: 'active', created: '', session: '', trace: '' });
		assert.equal(b.limits.nudge.size + b.tick.lastMainState.size + b.chat.tracedEnds.size + b.peers.polling.size + b.projectFiles.size, 0);
	} finally {
		for (const ctx of [a, b]) for (const runtime of ctx.plans.values()) runtime.pendingStore.close();
	}
});

/** A page client that records what is pushed to it, for one page of one dashboard. */
function recordingClient(planId: string): { client: SseClient; frames: string[] } {
	const frames: string[] = [];
	const client = Object.assign(Object.create(null), { planId, write: (frame: string) => frames.push(frame) > 0 }) as SseClient;
	return { client, frames };
}

test('the payloads, the push and the daemon tick of one dashboard never read or reach another', async () => {
	const a = await dashboardFolder('a');
	const b = await dashboardFolder('b');
	syncPlans(a);
	syncPlans(b);
	try {
		const alphaOfA = defined(a.plans.get('alpha'), "a's alpha");
		const alphaOfB = defined(b.plans.get('alpha'), "b's alpha");
		await alphaOfA.loadState();
		await alphaOfB.loadState();
		assert.equal(alphaOfA.ctx, a);

		assert.deepEqual(planSummaries(a).find((plan) => plan.id === 'alpha')?.title, 'a');
		assert.deepEqual(planSummaries(b).find((plan) => plan.id === 'alpha')?.title, 'b');
		const payload = composePayload(alphaOfA);
		assert.deepEqual(payload.tasks.map((task) => task.title), ['task of a']);
		assert.equal(payload.plans.find((plan) => plan.id === 'alpha')?.title, 'a');

		const pageOfA = recordingClient('alpha');
		const pageOfB = recordingClient('alpha');
		a.sseClients.add(pageOfA.client);
		b.sseClients.add(pageOfB.client);
		broadcast(alphaOfA);
		assert.ok(pageOfA.frames.some((frame) => frame.includes('task of a')), "a's page gets a's snapshot");
		assert.deepEqual(pageOfB.frames, [], "b's page of a plan with the same id gets nothing");

		await daemonTick(a);
		assert.equal(a.tick.lastMainState.get('alpha'), 'none');
		assert.equal(b.tick.lastMainState.size, 0, "a's tick leaves b's memory alone");
		assert.ok(a.tick.autoNudged.has('alpha'));
		assert.equal(b.tick.autoNudged.size, 0);
		assert.deepEqual(pageOfB.frames, []);
	} finally {
		for (const ctx of [a, b]) for (const runtime of ctx.plans.values()) runtime.pendingStore.close();
	}
});
