// The project page's payload carries the project's own tasks (written by plan.ts --project, read from plan.json and state.json in its folder), and
// the project's summary counts them only when it has some. The CLI alone is in project-tasks-cli.test.ts, the page's decisions in
// apps/web/test/projects/project-view.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import type { ChildProcess } from 'node:child_process';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ProjectPayload, ProjectSummary } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-tasks-server-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

describe('a project\'s own tasks, through the server', async () => {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'), AGENT_PLANNER_PROJECT: base, CLAUDE_CODE_SESSION_ID: 'sess-1' };
	const planCli = (...args: string[]) => {
		const result = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'plan.ts'), ...args, '--trace', 'new'], { encoding: 'utf8', env });
		assert.equal(result.status, 0, result.stderr);
	};
	const projectPayload = async (id: string) => jsonBody<ProjectPayload>(await fetch(`${origin}/api/project?id=${id}`));
	let child: ChildProcess | undefined;

	beforeAll(async () => {
		createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
		createProject(base, { id: 'empty', title: 'No tasks', ...CALLER });
		createProject(base, { id: 'imp', title: 'Improvements', ...CALLER });
		for (const id of ['imp-1', 'imp-2', 'imp-3']) planCli('--project', 'imp', 'task', 'add', '--id', id, '--phase', 'Improvements', '--title', id);
		for (const id of ['imp-1', 'imp-2', 'imp-3']) planCli('--project', 'imp', 'set', id, 'waiting-user', 'ticket');
		// plan.ts has no way to make an improvement task (only improve.ts propose does, from a registered session), so the manifest is written the way it does.
		const impDir = path.join(base, 'projects', 'imp');
		const manifest = JSON.parse(readFileSync(path.join(impDir, 'plan.json'), 'utf8')) as { tasks: { id: string; kind?: string; improvement?: object }[] };
		for (const task of manifest.tasks) Object.assign(task, { kind: 'improvement', improvement: { ticket: `tk-${task.id}`, cause: 'c', source: 's', rule: '', decision: null } });
		writeFileSync(path.join(impDir, 'plan.json'), JSON.stringify(manifest));
		for (const folder of ['pending', 'done']) mkdirSync(path.join(impDir, folder), { recursive: true });
		const ticket = (outcome: string) => `---\nkind: ticket\ntitle: T\n${outcome ? `outcome: ${outcome}\n` : ''}---\nbody`;
		writeFileSync(path.join(impDir, 'pending', 'tk-imp-1.md'), ticket(''));
		writeFileSync(path.join(impDir, 'done', 'tk-imp-2.md'), ticket('discarded'));
		writeFileSync(path.join(impDir, 'done', 'tk-imp-3.md'), ticket('withdrawn'));
		planCli('--project', 'apd', 'task', 'add', '--id', 't1', '--phase', 'Work', '--title', 'First', '--gate', 'it runs');
		planCli('--project', 'apd', 'task', 'add', '--id', 't2', '--phase', 'Work', '--title', 'Second', '--depends', 't1');
		planCli('--project', 'apd', 'task', 'add', '--id', 't3', '--phase', 'Work', '--title', 'Third');
		planCli('--project', 'apd', 'finish', 't1', 'done it');
		planCli('--project', 'apd', 'set', 't2', 'waiting-user', 'needs the user');
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'), DASHBOARD_REPO_ROOT: base },
			stdio: 'ignore',
		});
		await waitForServer(origin);
	});
	afterAll(() => child?.kill());

	test('GET /api/project carries the tasks with the details plan.json holds, and counts them in its summary', async () => {
		const payload = await projectPayload('apd');
		assert.deepEqual(payload.tasks.map((task) => [task.id, task.status]), [['t1', 'done'], ['t2', 'waiting-user'], ['t3', 'pending']]);
		const second = defined(payload.tasks.find((task) => task.id === 't2'), 't2');
		assert.deepEqual(second.dependsOn, ['t1']);
		assert.equal(defined(payload.tasks.find((task) => task.id === 't1'), 't1').gates?.[0], 'it runs');
		assert.deepEqual(payload.project.tasks, { total: 3, done: 1, draft: 0, waitingUser: 1 });
	});

	test('an improvement task shows its ticket state, and a rejected or withdrawn one is not counted as waiting on the user', async () => {
		const payload = await projectPayload('imp');
		assert.deepEqual(payload.tasks.map((task) => [task.id, task.status, task.improvementState]), [['imp-1', 'waiting-user', 'waiting'], ['imp-2', 'waiting-user', 'rejected'], ['imp-3', 'waiting-user', 'withdrawn']]);
		assert.equal(payload.project.tasks?.waitingUser, 1);
	});

	test('a project with no tasks has none in its payload and no task counts on its card', async () => {
		const payload = await projectPayload('empty');
		assert.deepEqual(payload.tasks, []);
		assert.equal('tasks' in payload.project, false);
		const { projects } = await jsonBody<{ projects: ProjectSummary[] }>(await fetch(`${origin}/api/projects`));
		assert.deepEqual(projects.map((project) => [project.id, project.tasks?.total]), [['apd', 3], ['empty', undefined], ['imp', 3]]);
	});
});
