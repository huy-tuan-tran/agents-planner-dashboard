// The machine server (apps/server/server.ts --machine, plan j-one-port j-7): one process on one port serves every dashboard on the machine's
// list under /d/<name>/, follows the list while it runs (a repo init.ts sets up appears within a poll, one dashboards.ts removes is dropped and
// its open pages are told), answers unprefixed only with the home page and the shared files, and serves each folder from its list entry even
// when it was started with another project's data folder in its environment.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { planPaths } from '@agent-planner/core/storage/plans.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { PlanSummary } from '../../apps/server/src/types.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'machine-server-'));
const list = path.join(tmp, 'dashboards.json');
const listEnv: NodeJS.ProcessEnv = { ...process.env, AGENT_PLANNER_REGISTRY: list };
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
let server: ChildProcess | undefined;

/** A project folder with its data folder and one plan named `<name>-plan`. */
function projectWith(name: string): string {
	const root = path.join(tmp, name);
	const paths = planPaths(path.join(root, '.agents', 'dashboard'), `${name}-plan`);
	mkdirSync(paths.root, { recursive: true });
	writeFileSync(path.join(paths.stateDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [] }));
	return root;
}

const planIdsOf = async (name: string): Promise<string[]> => (await jsonBody<{ plans: PlanSummary[] }>(await fetch(`${origin}/d/${name}/api/plans`))).plans.map((plan) => plan.id).filter((id) => id.endsWith('-plan'));
const cli = (script: string, ...args: string[]) => spawnSync(process.execPath, [path.join(repo, 'apps', 'cli', script), ...args], { encoding: 'utf8', env: { ...listEnv, CLAUDE_CODE_SESSION_ID: 'machine-server-session' } });

beforeAll(async () => {
	for (const name of ['shop', 'blog']) addDashboard({ projectDir: projectWith(name), port: 4173, name }, listEnv);
	const polluting = projectWith('starter');
	server = spawn(process.execPath, [path.join(repo, 'apps', 'server', 'server.ts'), '--machine'], {
		// As a SessionStart hook of another project would start it: that project's data folder and state folder in the environment.
		env: { ...listEnv, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: path.join(polluting, '.agents', 'dashboard'), DASHBOARD_PLANS_BASE: path.join(polluting, '.agents', 'dashboard'), DASHBOARD_HOOK_STATE_DIR: path.join(polluting, 'runtime'), AGENT_PLANNER_PROJECT: polluting },
		stdio: 'ignore',
	});
	await waitForServer(origin, { path: '/d/shop/api/plans', ready: (response) => response.ok });
});

afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

describe('one port for every listed dashboard', () => {
	test("each listed dashboard is served from its own folder, never the starter's", async () => {
		assert.deepEqual(await planIdsOf('shop'), ['shop-plan']);
		assert.deepEqual(await planIdsOf('blog'), ['blog-plan']);
		assert.equal((await fetch(`${origin}/d/starter/api/plans`)).status, 404, 'the folder in its environment is not a dashboard of it');
	});

	test('unprefixed: the home page and the shared files, and no dashboard route', async () => {
		const home = await fetch(`${origin}/`);
		assert.equal(home.status, 200);
		assert.match(home.headers.get('content-type') ?? '', /text\/html/);
		assert.equal((await fetch(`${origin}/style.css`)).status, 200);
		assert.equal((await fetch(`${origin}/api/state?plan=shop-plan`)).status, 404);
		assert.equal((await fetch(`${origin}/api/comments`, { method: 'POST' })).status, 404);
	});

	test('a repo added to the list while it runs appears within a poll; one removed is dropped and its open page is told', async () => {
		const docs = projectWith('docs');
		assert.equal(spawnSync('git', ['init', '-q', docs]).status, 0);
		const added = spawnSync(process.execPath, [path.join(repo, 'apps', 'cli', 'init.ts'), docs], { encoding: 'utf8', env: { ...listEnv, HOME: tmp } });
		assert.equal(added.status, 0, added.stderr);
		await waitFor(async () => (await fetch(`${origin}/d/docs/api/plans`)).status === 200, 'docs served');
		assert.deepEqual(await planIdsOf('docs'), ['docs-plan']);

		const events = await fetch(`${origin}/d/docs/events?plan=docs-plan`);
		const reader = events.body?.getReader();
		assert.ok(reader);
		await reader.read();
		const removed = cli('dashboards.ts', 'remove', 'docs', '--trace', 'new');
		assert.equal(removed.status, 0, removed.stderr);
		let rest = '';
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			rest += new TextDecoder().decode(value);
		}
		assert.match(rest, /event: removed/, 'the open page is told before its stream ends');
		assert.equal((await fetch(`${origin}/d/docs/api/plans`)).status, 404);
		assert.deepEqual(await planIdsOf('shop'), ['shop-plan'], 'the others stay');
	});
});
