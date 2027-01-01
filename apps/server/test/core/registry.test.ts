// A dashboard's life on one server (apps/server/src/registry.ts): disposing it stops every interval it started, closes every database and its repo
// watch; removing it from the registry also closes its pages the way a removed plan's are closed. The machine server (plan j-one-port) loads and
// drops dashboards while it runs, so nothing of a dropped one may keep running.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { PLAN_REMOVED_CLOSE, PLAN_REMOVED_EVENT } from '@agent-planner/core/domain/plan-removed.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { planPaths } from '@agent-planner/core/storage/plans.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { createDashboardContext, type DashboardContext } from '../../src/context.ts';
import { createRegistry, disposeDashboard, startDashboard } from '../../src/registry.ts';
import { syncProjects } from '../../src/projects.ts';
import type { SseClient, WsClient } from '../../src/types.ts';

const folders: string[] = [];
afterAll(() => {
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** A data folder with two plans and a project, in a repo folder of its own. */
function dashboardFolder(name: string): DashboardContext {
	const repoRoot = mkdtempSync(path.join(os.tmpdir(), `registry-${name}-`));
	folders.push(repoRoot);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	for (const id of ['alpha', 'beta']) {
		const paths = planPaths(dataDir, id);
		mkdirSync(paths.root, { recursive: true });
		writeFileSync(path.join(paths.stateDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [] }));
	}
	const project = projectDir(dataDir, 'shop');
	mkdirSync(project, { recursive: true });
	writeFileSync(path.join(project, 'project.json'), JSON.stringify({ id: 'shop', title: 'Shop', status: 'active', created: '2026-12-01T00:00:00.000Z', session: 's', trace: 't' }));
	return createDashboardContext({ name, dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot });
}

/** Runs `work` while recording every interval made and cleared. -> the intervals still running when it returned. */
function intervalsLeftBy(work: () => void, during: () => void): Set<unknown> {
	const running = new Set<unknown>();
	const realSet = globalThis.setInterval;
	const realClear = globalThis.clearInterval;
	const spySet = ((...args: Parameters<typeof setInterval>) => {
		const timer = realSet(...args);
		running.add(timer);
		return timer;
	}) as typeof setInterval;
	const spyClear = ((timer?: Parameters<typeof clearInterval>[0]) => {
		running.delete(timer);
		realClear(timer);
	}) as typeof clearInterval;
	globalThis.setInterval = spySet;
	globalThis.clearInterval = spyClear;
	try {
		work();
		assert.ok(running.size > 0, 'the start made intervals');
		during();
	} finally {
		globalThis.setInterval = realSet;
		globalThis.clearInterval = realClear;
	}
	return running;
}

test('disposeDashboard stops every interval, closes every database and the repo watch', () => {
	const ctx = dashboardFolder('a');
	let watchClosed = false;
	const closedStores: string[] = [];
	const left = intervalsLeftBy(
		() => startDashboard(ctx, { watchRoot: ctx.repoRoot, pollGit: false }),
		() => {
			const watch = defined(ctx.handles.repoWatches.byPath.get(realpathSync(ctx.repoRoot)), 'the repo watch').watch;
			const close = watch.close;
			watch.close = () => {
				watchClosed = true;
				close();
			};
			assert.deepEqual([...ctx.plans.keys()].sort(), ['alpha', 'beta']);
			assert.equal(ctx.live.projects.size, 1);
			for (const runtime of [...ctx.plans.values(), ...ctx.live.projects.values()]) {
				const closeStore = runtime.pendingStore.close;
				runtime.pendingStore.close = () => {
					closedStores.push(runtime.id);
					closeStore();
				};
			}
			disposeDashboard(ctx);
		},
	);
	assert.equal(left.size, 0, 'no interval of the dashboard is left running');
	assert.ok(watchClosed, 'the repo watch is closed');
	assert.equal(ctx.handles.repoWatches.byPath.size, 0);
	assert.deepEqual(closedStores.sort(), ['alpha', 'beta', 'project:shop'], 'every database is closed');
	for (const runtime of [...ctx.plans.values(), ...ctx.live.projects.values()]) {
		assert.ok(runtime.removed, `${runtime.id} is stopped`);
		assert.equal(runtime.timers.length, 0);
	}
});

test('removing a dashboard closes its pages like a removed plan, and leaves the other dashboards running', () => {
	const registry = createRegistry();
	const a = registry.add(dashboardFolder('a'), { watchRoot: null, pollGit: false });
	const b = registry.add(dashboardFolder('b'), { watchRoot: null, pollGit: false });
	assert.throws(() => registry.add(dashboardFolder('a'), { watchRoot: null, pollGit: false }), /already served/);
	const ended: string[] = [];
	const closed: { code: number; reason: string }[] = [];
	a.sseClients.add(Object.assign(Object.create(null), { planId: 'alpha', end: (frame: string) => ended.push(frame) }) as SseClient);
	a.wsClients.add(Object.assign(Object.create(null), { planId: 'beta', close: (code: number, reason: string) => closed.push({ code, reason }) }) as WsClient);
	const pageOfB = Object.assign(Object.create(null), { planId: 'alpha', end: () => assert.fail("b's page is not closed") }) as SseClient;
	b.sseClients.add(pageOfB);
	try {
		assert.equal(registry.remove('a'), true);
		assert.equal(registry.remove('a'), false);
		assert.deepEqual(ended, [`event: ${PLAN_REMOVED_EVENT}\ndata: {}\n\n`]);
		assert.deepEqual(closed, [{ code: PLAN_REMOVED_CLOSE.code, reason: PLAN_REMOVED_CLOSE.reason }]);
		assert.equal(a.sseClients.size + a.wsClients.size, 0);
		assert.deepEqual(registry.list(), [b]);
		assert.ok(b.sseClients.has(pageOfB));
		assert.ok(b.handles.timers.length > 0 && b.live.started, 'b keeps running');
	} finally {
		b.sseClients.clear();
		registry.disposeAll();
	}
	assert.deepEqual(registry.list(), []);
	assert.equal(b.handles.timers.length, 0);
});

/** A git checkout root at `folder` (created). */
function gitRepo(folder: string): string {
	mkdirSync(folder, { recursive: true });
	const init = spawnSync('git', ['init', '-q', folder]);
	assert.equal(init.status, 0, `git init ${folder}`);
	return realpathSync(folder);
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Writes `file` until an activity entry for it shows up (the first events after a watch starts can be lost). -> the entries for it. */
async function changeUntilSeen(ctx: DashboardContext, file: string, rel: string) {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		writeFileSync(file, `edit ${attempt}\n`);
		await settle(300);
		if (ctx.activityLog.snapshot().some((entry) => entry.kind === 'changed' && entry.path === rel)) break;
	}
	await settle(400);
	return ctx.activityLog.snapshot().filter((entry) => entry.kind === 'changed' && entry.path === rel);
}

test('Live activity watches every repo the projects list, tags each entry with its repo, counts a member inside the home once, and follows project.json', async () => {
	const ctx = dashboardFolder('repos');
	const home = gitRepo(ctx.repoRoot);
	const inner = gitRepo(path.join(home, 'packages', 'fe'));
	const outsideRoot = mkdtempSync(path.join(os.tmpdir(), 'registry-server-'));
	folders.push(outsideRoot);
	const outside = gitRepo(outsideRoot);
	const projectFile = path.join(projectDir(ctx.dataDir, 'shop'), 'project.json');
	const withRepos = (repos: { name: string; path: string; home?: true }[]) =>
		writeFileSync(projectFile, JSON.stringify({ id: 'shop', title: 'Shop', status: 'active', created: '2026-12-01T00:00:00.000Z', session: 's', trace: 't', repos }));
	withRepos([
		{ name: 'home', path: home, home: true },
		{ name: 'fe', path: inner },
		{ name: 'server', path: outside },
	]);
	startDashboard(ctx, { watchRoot: home, pollGit: false });
	try {
		assert.deepEqual([...ctx.handles.repoWatches.byPath.keys()].sort(), [home, inner, outside].sort());
		const inHome = await changeUntilSeen(ctx, path.join(home, 'notes.md'), 'notes.md');
		const inMember = await changeUntilSeen(ctx, path.join(inner, 'app.ts'), 'app.ts');
		const inOutside = await changeUntilSeen(ctx, path.join(outside, 'main.go'), 'main.go');
		assert.deepEqual(inHome.map((entry) => 'repo' in entry && entry.repo), ['home'], 'a change in the home shows once, tagged home');
		assert.deepEqual(inMember.map((entry) => 'repo' in entry && entry.repo), ['fe'], 'a change in the member inside the home shows once, tagged fe');
		assert.deepEqual(inOutside.map((entry) => 'repo' in entry && entry.repo), ['server'], 'a change in the other repo shows once, tagged server');
		assert.ok(!ctx.activityLog.snapshot().some((entry) => entry.kind === 'changed' && entry.path.startsWith('packages/fe/')), "the home's watch drops the member's files");

		const kept = ctx.handles.repoWatches.byPath.get(home);
		syncProjects(ctx);
		assert.equal(ctx.handles.repoWatches.byPath.get(home), kept, 'an unchanged list keeps its watches');

		withRepos([
			{ name: 'home', path: home, home: true },
			{ name: 'fe', path: inner },
		]);
		syncProjects(ctx);
		assert.deepEqual([...ctx.handles.repoWatches.byPath.keys()].sort(), [home, inner].sort(), 'a repo dropped from project.json stops its watch');
		assert.equal(ctx.handles.repoWatches.byPath.get(home), kept, 'the repos still listed keep their watches');
	} finally {
		disposeDashboard(ctx);
	}
	assert.equal(ctx.handles.repoWatches.byPath.size, 0);
});
