// The page's project form (POST /api/projects/manage, plan j-one-port j-17): rename, detach a repo and remove, each answered first as a preview
// (one line per step, as init.ts --dry-run prints it) that writes nothing, then applied only with that preview's token. A stale token, a repo
// the project does not list, the home, and a project with an item in pickup are refused. The project is set up by init.ts over real temp repos.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { buildItem } from '@agent-planner/core/storage/pending-core.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { readProject } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const w = initProjectWorld('project-manage');
let server: ChildProcess | undefined;
let origin = '';
afterAll(() => {
	server?.kill();
	w.remove();
});

beforeAll(async () => {
	const setUp = w.init(w.projectArgs('terra', { names: ['workspace', 'fe', 'server'] }));
	assert.equal(setUp.status, 0, setUp.stderr);
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, [path.join(repo, 'apps', 'server', 'server.ts')], {
		env: { ...w.gitEnv(), AGENT_PLANNER_REGISTRY: w.registry, AGENT_PLANNER_DATA: w.data, DASHBOARD_PLANS_BASE: w.data, DASHBOARD_HOOK_STATE_DIR: path.join(w.data, '.runtime'), DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1' },
		stdio: 'ignore',
	});
	await waitForServer(origin, { path: '/api/project?id=terra', ready: (response) => response.ok });
});

interface ManageReply {
	lines?: string[];
	token?: string;
	error?: string;
	refusals?: string[];
}
const manage = async (body: Record<string, unknown>) => {
	const response = await fetch(`${origin}/api/projects/manage`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
	return { status: response.status, body: await jsonBody<ManageReply>(response) };
};
const projectFile = () => readFileSync(path.join(projectDir(w.data, 'terra'), 'project.json'), 'utf8');

describe('managing a project from the page: a preview, then the change', () => {
	test('rename: the preview names the new title and writes nothing; Confirm with its token renames it', async () => {
		const before = projectFile();
		const preview = await manage({ action: 'rename', project: 'terra', title: 'Terrarium' });
		assert.equal(preview.status, 200, JSON.stringify(preview.body));
		assert.deepEqual(preview.body.lines, ['project terra title: would rename to Terrarium']);
		assert.equal(projectFile(), before, 'a preview writes nothing');
		const applied = await manage({ action: 'rename', project: 'terra', title: 'Terrarium', apply: true, token: preview.body.token });
		assert.equal(applied.status, 200, JSON.stringify(applied.body));
		assert.deepEqual(applied.body.lines, ['project terra title: renamed to Terrarium']);
		assert.equal(readProject(w.data, 'terra')?.title, 'Terrarium');
	});

	test('a token from another preview, or none, is refused and nothing changes', async () => {
		const other = await manage({ action: 'rename', project: 'terra', title: 'Something else' });
		const refused = await manage({ action: 'rename', project: 'terra', title: 'Third', apply: true, token: other.body.token });
		assert.equal(refused.status, 409);
		assert.match(refused.body.error ?? '', /changed since the preview/);
		assert.equal((await manage({ action: 'rename', project: 'terra', title: 'Third', apply: true })).status, 409);
		assert.equal(readProject(w.data, 'terra')?.title, 'Terrarium');
	});

	test("detach: the preview sets the other repos and says the repo's settings stay; Confirm drops it from the project", async () => {
		const preview = await manage({ action: 'detach', project: 'terra', repo: 'server' });
		assert.equal(preview.status, 200, JSON.stringify(preview.body));
		assert.equal(preview.body.lines?.[0], 'project terra repos: would set workspace, fe');
		assert.equal(preview.body.lines?.[1], "server: its .claude/settings.local.json still points at this project's data folder; remove that block by hand, or attach it again later");
		assert.ok(!JSON.stringify(preview.body).includes(w.root), 'no path reaches the page');
		assert.deepEqual(readProject(w.data, 'terra')?.repos?.map((one) => one.name), ['workspace', 'fe', 'server'], 'a preview writes nothing');
		const applied = await manage({ action: 'detach', project: 'terra', repo: 'server', apply: true, token: preview.body.token });
		assert.equal(applied.status, 200, JSON.stringify(applied.body));
		assert.deepEqual(readProject(w.data, 'terra')?.repos?.map((one) => one.name), ['workspace', 'fe']);
		assert.ok(existsSync(w.settingsFile(w.repos.server)), "the repo's own settings are left as they are");
	});

	test('detach refuses the home and a repo the project does not list', async () => {
		const home = await manage({ action: 'detach', project: 'terra', repo: 'workspace' });
		assert.equal(home.status, 409);
		assert.match(home.body.error ?? '', /workspace is the home of project terra/);
		const unknown = await manage({ action: 'detach', project: 'terra', repo: 'design' });
		assert.equal(unknown.status, 409);
		assert.match(unknown.body.error ?? '', /"design" is not a repo of project terra \(repos: workspace, fe\)/);
		assert.equal((await manage({ action: 'detach', project: 'terra', repo: '../etc' })).status, 400, 'a repo is named by its name, never a path');
	});

	test('remove: refused while an item waits in pickup; once it is gone the preview says where it goes, and Confirm moves it to projects/_deleted/', async () => {
		const pickup = path.join(projectDir(w.data, 'terra'), 'pickup');
		mkdirSync(pickup, { recursive: true });
		const item = path.join(pickup, '20261201-question-waiting.md');
		writeFileSync(item, buildItem({ kind: 'question', title: 'Waiting', body: 'body', trace: 'tr_abcdefgh1' }));
		const blocked = await manage({ action: 'remove', project: 'terra' });
		assert.equal(blocked.status, 409);
		assert.match(blocked.body.error ?? '', /in pickup/);
		rmSync(item);
		const preview = await manage({ action: 'remove', project: 'terra' });
		assert.equal(preview.status, 200, JSON.stringify(preview.body));
		assert.deepEqual(preview.body.lines, ['project terra: would move to projects/_deleted/ (projects.ts restore brings it back); it holds no plans']);
		assert.ok(readProject(w.data, 'terra'), 'a preview writes nothing');
		const applied = await manage({ action: 'remove', project: 'terra', apply: true, token: preview.body.token });
		assert.equal(applied.status, 200, JSON.stringify(applied.body));
		assert.equal(readProject(w.data, 'terra'), null);
		assert.ok(readdirSync(path.join(w.data, 'projects', '_deleted')).some((name) => name.startsWith('terra-')));
	});

	test('an unknown project or action is refused', async () => {
		assert.equal((await manage({ action: 'remove', project: 'nope' })).status, 409);
		assert.equal((await manage({ action: 'explode', project: 'terra' })).status, 400);
	});
});
