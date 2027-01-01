// The storage measurement behind GET /api/storage (apps/server/src/storage-usage.ts), on a temp folder tree with known sizes: what a walk counts (a
// symlink as itself, never followed), its caps, how a data folder splits into parts and projects, the repos (checkout apart from .git), the other
// dashboards, and the cache's states (measuring, fresh, stale, a refresh's minimum gap). The route's shape and its network view entry are in
// e2e/projects/storage-route.test.ts and apps/server/test/core/network-routes.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { createDashboardContext, type DashboardContext } from '../../src/context.ts';
import { DATA_CAPS, REPO_CAPS, STORAGE_MIN_GAP_MS, STORAGE_TTL_MS, projectPartOf, storageReply, walkSize, type StorageReply } from '../../src/storage-usage.ts';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'storage-usage-')));
const previousRegistry = process.env.AGENT_PLANNER_REGISTRY;
beforeAll(() => {
	process.env.AGENT_PLANNER_REGISTRY = path.join(root, 'registry', 'dashboards.json');
});
afterAll(() => {
	if (previousRegistry === undefined) delete process.env.AGENT_PLANNER_REGISTRY;
	else process.env.AGENT_PLANNER_REGISTRY = previousRegistry;
	rmSync(root, { recursive: true, force: true });
});

const put = (file: string, bytes: number): void => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, 'x'.repeat(bytes));
};
const PLAN_META = JSON.stringify({ title: 't', status: 'active', project: 'alpha' });
const CAPS = { data: DATA_CAPS, repo: REPO_CAPS, other: { maxEntries: 1000, maxMs: 1000 } };

let counter = 0;
/** A repo folder holding a data folder with project `alpha` (and the given files) and its context. */
function dashboard(name: string, build: (data: string, repo: string) => void): DashboardContext {
	counter += 1;
	const repoRoot = path.join(root, `repo${counter}`);
	const dataDir = path.join(repoRoot, '.agents', 'dashboard');
	mkdirSync(path.join(dataDir, 'plans'), { recursive: true });
	build(dataDir, repoRoot);
	return createDashboardContext({ name, dataDir, stateDir: path.join(dataDir, '.runtime'), repoRoot });
}

const project = (data: string, id: string, extra: Record<string, unknown> = {}): void => {
	mkdirSync(path.join(data, 'projects', id), { recursive: true });
	writeFileSync(path.join(data, 'projects', id, 'project.json'), JSON.stringify({ id, title: `Title ${id}`, status: 'active', created: '2026-01-01T00:00:00Z', session: 's', trace: 't', ...extra }));
};

async function settled(ctx: DashboardContext, options: { refresh?: boolean; withOthers?: boolean; now?: number } = {}): Promise<StorageReply> {
	storageReply(ctx, { refresh: options.refresh ?? false, withOthers: options.withOthers ?? false, now: options.now, caps: CAPS });
	await ctx.storage.running;
	return storageReply(ctx, { refresh: false, withOthers: options.withOthers ?? false, now: options.now, caps: CAPS });
}

describe('walkSize', () => {
	test('adds up files by lstat and counts a symlink as itself, never following it', async () => {
		const tree = path.join(root, 'walk');
		put(path.join(tree, 'a.txt'), 100);
		put(path.join(tree, 'sub', 'b.txt'), 250);
		put(path.join(root, 'outside', 'big.bin'), 5000);
		symlinkSync(path.join(root, 'outside'), path.join(tree, 'link-to-folder'));
		symlinkSync(path.join(root, 'outside', 'big.bin'), path.join(tree, 'link-to-file'));
		const result = await walkSize(tree, DATA_CAPS);
		assert.equal(result.files, 4);
		assert.ok(result.bytes >= 350 && result.bytes < 350 + 2 * 200, `symlinks add only their own length, got ${result.bytes}`);
		assert.equal(result.truncated, false);
	});

	test('a root that is missing counts nothing, and one that is a symlink is not entered', async () => {
		assert.deepEqual({ ...(await walkSize(path.join(root, 'nope'), DATA_CAPS)), byMonth: undefined }, { bytes: 0, files: 0, truncated: false, byMonth: undefined });
		const link = path.join(root, 'rootlink');
		symlinkSync(path.join(root, 'outside'), link);
		const result = await walkSize(link, DATA_CAPS);
		assert.equal(result.files, 1);
		assert.ok(result.bytes < 200);
	});

	test('stops at the entry cap and says the size is a floor', async () => {
		const tree = path.join(root, 'many');
		for (let index = 0; index < 20; index += 1) put(path.join(tree, `f${index}`), 10);
		const result = await walkSize(tree, { maxEntries: 5, maxMs: 10_000 });
		assert.equal(result.truncated, true);
		assert.ok(result.files <= 5 && result.bytes <= 50);
	});

	test('stops at the time cap', async () => {
		const tree = path.join(root, 'slow');
		put(path.join(tree, 'a', 'x'), 1);
		put(path.join(tree, 'b', 'y'), 1);
		let tick = 0;
		const result = await walkSize(tree, { maxEntries: 1000, maxMs: 3 }, new Set(), () => (tick += 2));
		assert.equal(result.truncated, true);
	});

	test('leaves out a skipped path and buckets bytes by month of mtime', async () => {
		const tree = path.join(root, 'skip');
		put(path.join(tree, 'keep', 'k'), 40);
		put(path.join(tree, 'drop', 'd'), 999);
		const result = await walkSize(tree, DATA_CAPS, new Set([path.join(tree, 'drop')]));
		assert.equal(result.bytes, 40);
		assert.deepEqual([...result.byMonth.values()], [40]);
		assert.match([...result.byMonth.keys()][0] ?? '', /^\d{4}-\d{2}$/);
	});
});

describe('projectPartOf', () => {
	test('names the part of each top-level entry of a project folder', () => {
		const expected: Record<string, string> = { attachments: 'attachments', docs: 'docs', done: 'archive', archive: 'archive', brainstorm: 'brainstorm', 'ctx.db': 'library', 'ctx.db-wal': 'library', 'dashboard.db': 'library', 'trace.jsonl': 'logs', 'verify-log.md': 'logs', pending: 'board', 'plan.json': 'board', 'project.json': 'board', 'notes.txt': 'other' };
		for (const [name, part] of Object.entries(expected)) assert.equal(projectPartOf(name), part, name);
	});
});

describe('the data folder', () => {
	test('splits into parts and projects, attributes a project plan to its project, and the totals add up', async () => {
		const ctx = dashboard('', (data) => {
			project(data, 'alpha');
			project(data, 'beta', { status: 'done' });
			put(path.join(data, 'projects', 'alpha', 'attachments', 'i1', 'a.png'), 1000);
			put(path.join(data, 'projects', 'alpha', 'docs', 'd.md'), 300);
			put(path.join(data, 'projects', 'alpha', 'done', 'c.json'), 200);
			put(path.join(data, 'projects', 'alpha', 'trace.jsonl'), 50);
			put(path.join(data, 'projects', 'alpha', 'ctx.db'), 4000);
			put(path.join(data, 'projects', 'alpha', 'brainstorm', 'temp', 'clone', 'f'), 700);
			put(path.join(data, 'projects', 'beta', 'docs', 'd.md'), 10);
			put(path.join(data, 'projects', '_deleted', 'old-20260101000000', 'x'), 60);
			put(path.join(data, 'plans', 'inproj', 'state.json'), 30);
			writeFileSync(path.join(data, 'plans', 'inproj', 'plan-meta.json'), PLAN_META);
			put(path.join(data, 'plans', 'loose', 'state.json'), 20);
			put(path.join(data, 'global', 'g.md'), 5);
			put(path.join(data, '.runtime', 'sessions.json'), 8);
		});
		const reply = await settled(ctx);
		const part = (parts: { key: string; bytes: number }[], key: string) => parts.find((entry) => entry.key === key)?.bytes ?? 0;
		const alpha = reply.projects.find((entry) => entry.id === 'alpha');
		assert.ok(alpha);
		assert.equal(alpha.title, 'Title alpha');
		assert.equal(part(alpha.parts, 'attachments'), 1000);
		assert.equal(part(alpha.parts, 'docs'), 300);
		assert.equal(part(alpha.parts, 'archive'), 200);
		assert.equal(part(alpha.parts, 'logs'), 50);
		assert.equal(part(alpha.parts, 'library'), 4000);
		assert.equal(part(alpha.parts, 'brainstorm'), 700);
		assert.equal(part(alpha.parts, 'plans'), 30 + PLAN_META.length);
		assert.equal(alpha.bytes, alpha.parts.reduce((sum, entry) => sum + entry.bytes, 0));
		assert.ok(alpha.bytes >= 6280);
		assert.equal(reply.projects.find((entry) => entry.id === 'beta')?.status, 'done');
		// The dashboard: every project part, the unassigned plan, global, runtime and the deleted project's folder.
		assert.equal(part(reply.dashboard.parts, 'plans'), 50 + PLAN_META.length);
		assert.equal(part(reply.dashboard.parts, 'deleted'), 60);
		assert.equal(part(reply.dashboard.parts, 'global'), 5);
		assert.equal(part(reply.dashboard.parts, 'runtime'), 8);
		assert.equal(part(reply.dashboard.parts, 'docs'), 310);
		const projectsTotal = reply.projects.reduce((sum, entry) => sum + entry.bytes, 0);
		assert.ok(reply.dashboard.bytes >= projectsTotal + 20 + 60 + 5 + 8);
		assert.equal(reply.dashboard.bytes, reply.dashboard.parts.reduce((sum, entry) => sum + entry.bytes, 0));
		assert.equal(reply.state, 'fresh');
	});

	test('a project grows by month from the mtimes of its attachments and archive', async () => {
		const ctx = dashboard('', (data) => {
			project(data, 'alpha');
			put(path.join(data, 'projects', 'alpha', 'attachments', 'a.png'), 100);
			put(path.join(data, 'projects', 'alpha', 'done', 'c.json'), 25);
		});
		const alpha = (await settled(ctx)).projects[0];
		assert.equal(alpha?.growth.length, 1);
		assert.equal(alpha?.growth[0]?.attachments, 100);
		assert.equal(alpha?.growth[0]?.archive, 25);
	});
});

describe('repos', () => {
	test('a repo is its checkout apart from its .git; the data folder inside the home repo is left out of the checkout', async () => {
		let other = '';
		const ctx = dashboard('', (data, repo) => {
			other = path.join(root, `other${counter}`);
			put(path.join(other, 'src', 'a.ts'), 500);
			put(path.join(other, '.git', 'objects', 'o'), 3000);
			put(path.join(repo, 'README.md'), 70);
			put(path.join(repo, '.git', 'HEAD'), 20);
			put(path.join(data, 'projects', 'alpha', 'docs', 'big.md'), 9000);
			project(data, 'alpha', { repos: [{ name: 'home', path: repo, home: true }, { name: 'api', path: other }] });
		});
		const reply = await settled(ctx);
		const repos = reply.projects[0]?.repos ?? [];
		const home = repos.find((entry) => entry.name === 'home');
		const api = repos.find((entry) => entry.name === 'api');
		assert.equal(home?.state, 'ok');
		assert.equal(home?.checkoutBytes, 70);
		assert.equal(home?.gitBytes, 20);
		assert.equal(home?.home, true);
		assert.equal(api?.checkoutBytes, 500);
		assert.equal(api?.gitBytes, 3000);
	});

	test('a project with no repo list has this dashboard\'s home repo alone (never the server\'s working folder)', async () => {
		const ctx = dashboard('', (data, repo) => {
			project(data, 'alpha');
			put(path.join(repo, 'src', 'a.ts'), 123);
			put(path.join(repo, '.git', 'HEAD'), 7);
		});
		const repos = (await settled(ctx)).projects[0]?.repos ?? [];
		assert.equal(repos.length, 1);
		assert.equal(repos[0]?.home, true);
		assert.equal(repos[0]?.checkoutBytes, 123);
		assert.equal(repos[0]?.gitBytes, 7);
	});

	test('a repo reads "measuring" until its walk ends', async () => {
		const ctx = dashboard('', (data, repo) => {
			project(data, 'alpha');
			put(path.join(repo, 'f'), 1);
		});
		storageReply(ctx, { refresh: false, withOthers: false, caps: CAPS });
		await ctx.storage.running?.then(() => undefined);
		ctx.storage.repoSizes.clear();
		ctx.storage.running = new Promise(() => undefined);
		const during = storageReply(ctx, { refresh: false, withOthers: false, caps: CAPS });
		assert.equal(during.state, 'measuring');
		assert.equal(during.projects[0]?.repos[0]?.state, 'measuring');
		ctx.storage.running = null;
	});
});

describe('the other dashboards', () => {
	test('lists name and size only, in a machine server, and none in a server of one data folder', async () => {
		const mine = dashboard('mine', (data) => project(data, 'alpha'));
		const theirs = dashboard('theirs', (data) => put(path.join(data, 'plans', 'p', 'state.json'), 777));
		addDashboard({ projectDir: theirs.repoRoot, port: 4301, name: 'theirs' });
		addDashboard({ projectDir: mine.repoRoot, port: 4302, name: 'mine' });
		const machine = await settled(mine, { withOthers: true });
		assert.deepEqual(machine.others.map((entry) => ({ name: entry.name, bytes: entry.bytes })), [{ name: 'theirs', bytes: 777 }]);
		const single = await settled(dashboard('', (data) => project(data, 'alpha')), { withOthers: false });
		assert.deepEqual(single.others, []);
	});
});

describe('the cache', () => {
	test('the first reply says measuring with nothing in it; then it is fresh; the walk runs once for any number of requests', async () => {
		const ctx = dashboard('', (data) => {
			project(data, 'alpha');
			put(path.join(data, 'projects', 'alpha', 'docs', 'd.md'), 10);
		});
		const first = storageReply(ctx, { refresh: false, withOthers: false, now: 1_000_000, caps: CAPS });
		assert.equal(first.state, 'measuring');
		assert.equal(first.measuredAt, null);
		assert.deepEqual(first.projects, []);
		const running = ctx.storage.running;
		assert.ok(running);
		assert.equal(storageReply(ctx, { refresh: true, withOthers: false, now: 1_000_001, caps: CAPS }).state, 'measuring');
		assert.equal(ctx.storage.running, running);
		await running;
		const fresh = storageReply(ctx, { refresh: false, withOthers: false, now: Date.now(), caps: CAPS });
		assert.equal(fresh.state, 'fresh');
		assert.ok(fresh.measuredAt);
	});

	test('a refresh waits out the minimum gap, and answers with the old numbers while it measures', async () => {
		const ctx = dashboard('', (data) => project(data, 'alpha'));
		await settled(ctx);
		const startedAt = ctx.storage.startedAt;
		const early = storageReply(ctx, { refresh: true, withOthers: false, now: startedAt + STORAGE_MIN_GAP_MS - 1, caps: CAPS });
		assert.equal(early.state, 'fresh');
		assert.equal(ctx.storage.running, null);
		const refreshed = storageReply(ctx, { refresh: true, withOthers: false, now: startedAt + STORAGE_MIN_GAP_MS, caps: CAPS });
		assert.equal(refreshed.state, 'measuring');
		assert.equal(refreshed.projects.length, 1);
		assert.ok(refreshed.measuredAt);
		await ctx.storage.running;
	});

	test('past the TTL the next request serves the old numbers as stale and starts a walk by itself', async () => {
		const ctx = dashboard('', (data) => project(data, 'alpha'));
		await settled(ctx);
		const later = (ctx.storage.snapshot?.at ?? 0) + STORAGE_TTL_MS + 1;
		const stale = storageReply(ctx, { refresh: false, withOthers: false, now: later, caps: CAPS });
		assert.equal(stale.state, 'stale');
		assert.equal(stale.projects.length, 1);
		assert.ok(ctx.storage.running, 'a walk started');
		await ctx.storage.running;
		assert.equal(storageReply(ctx, { refresh: false, withOthers: false, now: Date.now(), caps: CAPS }).state, 'fresh');
	});

	test('the reply holds no absolute path', async () => {
		const ctx = dashboard('', (data, repo) => {
			project(data, 'alpha', { repos: [{ name: 'home', path: repo, home: true }] });
			put(path.join(data, 'projects', 'alpha', 'docs', 'd.md'), 10);
		});
		const text = JSON.stringify(await settled(ctx));
		assert.ok(!text.includes(root), 'no temp path');
		assert.ok(!text.includes(os.tmpdir()), 'no temp folder');
		assert.ok(!/\/(Users|home|private|var)\//.test(text), 'no absolute path at all');
	});
});
