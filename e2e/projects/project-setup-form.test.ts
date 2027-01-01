// The project form's create and attach (GET /api/projects/found, POST /api/projects/setup; plan j-one-port j-17, option B): the form offers the
// git repos next to the known ones by name and says where it looked; attach and create name found repos only, each answered first as a preview
// that writes nothing and names no path, then applied with its token through init.ts --project's own steps. A name that was not found, a
// path in place of a name and a repo already in another project are refused.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { shownRoot } from '@agent-planner/core/integrations/found-repos.ts';
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { readProject } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const w = initProjectWorld('project-setup-form');
let server: ChildProcess | undefined;
let origin = '';
afterAll(() => {
	server?.kill();
	w.remove();
});

beforeAll(async () => {
	const setUp = w.init(w.projectArgs('terra', { names: ['workspace', 'fe'] }));
	assert.equal(setUp.status, 0, setUp.stderr);
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, [path.join(repo, 'apps', 'server', 'server.ts')], {
		env: { ...w.gitEnv(), AGENT_PLANNER_REGISTRY: w.registry, AGENT_PLANNER_DATA: w.data, DASHBOARD_PLANS_BASE: w.data, DASHBOARD_HOOK_STATE_DIR: path.join(w.data, '.runtime'), DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1' },
		stdio: 'ignore',
	});
	await waitForServer(origin, { path: '/api/project?id=terra', ready: (response) => response.ok });
});

interface SetupReply {
	lines?: string[];
	token?: string;
	error?: string;
	refusals?: string[];
}
const setup = async (body: Record<string, unknown>) => {
	const response = await fetch(`${origin}/api/projects/setup`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
	return { status: response.status, body: await jsonBody<SetupReply>(response) };
};
const noPath = (reply: unknown) => assert.ok(!JSON.stringify(reply).includes(w.root), `no path reaches the page: ${JSON.stringify(reply)}`);

describe('creating a project and attaching a repo from the page', () => {
	test('the form offers the repos next to the known ones, by name, and says where it looked', async () => {
		const found = await jsonBody<{ looked: string[]; repos: { name: string }[] }>(await fetch(`${origin}/api/projects/found`));
		assert.deepEqual(found.looked, [shownRoot(path.join(w.root, 'repos'))]);
		assert.deepEqual(found.repos.map((one) => one.name).sort(), ['design', 'fe', 'server', 'workspace']);
		assert.ok(found.repos.every((one) => Object.keys(one).join() === 'name'), 'names only');
	});

	test('attach: the preview lists init.ts steps for the repo and writes nothing; Confirm adds it to the project', async () => {
		const preview = await setup({ action: 'attach', project: 'terra', repo: 'server' });
		assert.equal(preview.status, 200, JSON.stringify(preview.body));
		noPath(preview.body);
		assert.ok(preview.body.lines?.some((line) => line.startsWith('server: settings: would write .claude/settings.local.json (env AGENT_PLANNER_HOME, AGENT_PLANNER_DATA')), (preview.body.lines ?? []).join('\n'));
		assert.ok(preview.body.lines?.includes('workspace: dashboards list: unchanged'), 'the entry keeps its own port');
		assert.ok(preview.body.lines?.includes('project terra repos: would set workspace, fe, server'));
		assert.equal(existsSync(w.settingsFile(w.repos.server)), false, 'a preview writes nothing');
		const applied = await setup({ action: 'attach', project: 'terra', repo: 'server', apply: true, token: preview.body.token });
		assert.equal(applied.status, 200, JSON.stringify(applied.body));
		noPath(applied.body);
		assert.deepEqual(readProject(w.data, 'terra')?.repos?.map((one) => one.name), ['workspace', 'fe', 'server']);
		assert.equal((w.settingsOf(w.repos.server) as { env: Record<string, string> }).env.AGENT_PLANNER_DATA, w.data);
	});

	test('create: a new project with its home in a found repo gets its data folder there and a place on the list', async () => {
		const preview = await setup({ action: 'create', project: 'blog', title: 'The blog', home: 'design', repos: [] });
		assert.equal(preview.status, 200, JSON.stringify(preview.body));
		noPath(preview.body);
		assert.equal(preview.body.lines?.[0], 'design: data folder: would create .agents/dashboard/{plans,.runtime}');
		assert.ok(preview.body.lines?.includes('project blog: would create (The blog)'));
		const designData = path.join(w.repos.design, '.agents', 'dashboard');
		assert.equal(existsSync(designData), false, 'a preview writes nothing');
		const stale = await setup({ action: 'create', project: 'blog', title: 'The blog', home: 'design', repos: [], apply: true, token: 'nope' });
		assert.equal(stale.status, 409);
		const applied = await setup({ action: 'create', project: 'blog', title: 'The blog', home: 'design', repos: [], apply: true, token: preview.body.token });
		assert.equal(applied.status, 200, JSON.stringify(applied.body));
		assert.equal(readProject(designData, 'blog')?.title, 'The blog');
		assert.ok(readDashboards({ ...process.env, AGENT_PLANNER_REGISTRY: w.registry }).entries.some((entry) => entry.dataDir === designData));
	});

	test('refused: a name not found, a path in place of a name, and a repo already in another project (with no path in the reason)', async () => {
		const unknown = await setup({ action: 'attach', project: 'terra', repo: 'nowhere' });
		assert.equal(unknown.status, 409);
		assert.match(unknown.body.error ?? '', /no repo named "nowhere" was found next to the known ones: set it up once with init\.ts --project/);
		assert.equal((await setup({ action: 'attach', project: 'terra', repo: w.repos.design })).status, 400);
		const taken = await setup({ action: 'create', project: 'other', title: 'Other', home: 'design', repos: ['fe'] });
		assert.equal(taken.status, 409);
		noPath(taken.body);
		assert.ok(taken.body.refusals?.some((line) => /fe \(fe\) is already listed in project "terra" of workspace's data folder/.test(line)), JSON.stringify(taken.body.refusals));
	});
});
