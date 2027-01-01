// The project page's Map tab carries the times its tree timeline places things by: each plan's start (the first record of its history file),
// its done time (from its trace), and each task's time (the last history record that moved it into the status it has from another; an edit that
// keeps the status is not a move), and the project's own
// tasks' the same way. A malformed history line, a missing history file and a historyFile that points outside the project are all read as
// "no time", never an error. The layout is in apps/web/test/projects/timeline-view.test.ts.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ProjectPayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-map-times-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

const stateOf = (tasks: { id: string; status: string; agent?: string; agent_kind?: string; note?: string; updatedAt?: string }[]) => JSON.stringify({ meta: { phase: '', headline: '', nextAction: '' }, tasks: tasks.map((task) => ({ title: `Title ${task.id}`, ...task })), findings: [], log: [] });
const line = (record: Record<string, unknown>) => `${JSON.stringify(record)}\n`;

describe('the project map times, through the server', async () => {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;

	beforeAll(async () => {
		createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
		const alpha = createPlan(base, { id: 'alpha', title: 'Alpha' });
		writeFileSync(path.join(alpha, 'state.json'), stateOf([{ id: 'a-1', status: 'done', agent: 'old-agent', note: 'finished long ago' }, { id: 'a-2', status: 'running', agent: '56e2da88-0000-4000-8000-000000000000', agent_kind: 'peer', note: 'writing the Now strip', updatedAt: '2026-11-23T10:00:00.000Z' }, { id: 'a-3', status: 'waiting-user', note: `waits on ${'x'.repeat(400)}` }, { id: 'a-4', status: 'pending' }, { id: 'a-5', status: 'done' }]));
		writeFileSync(
			path.join(alpha, 'history.jsonl'),
			line({ at: '2026-11-20T09:00:00.000Z', plan: 'alpha', id: 'a-1', from: 'pending', to: 'running' }) +
				'{ this line is not json\n' +
				line({ at: '2026-11-21T09:00:00.000Z', plan: 'alpha', id: 'a-1', from: 'running', to: 'done' }) +
				line({ at: '2026-11-22T15:00:00.000Z', plan: 'alpha', op: 'task.edit', id: 'a-1', fields: ['spec'], from: 'done', to: 'done' }) +
				line({ at: '2026-11-22T09:00:00.000Z', plan: 'alpha', id: 'a-2', from: 'pending', to: 'running' }) +
				line({ at: '2026-11-22T10:00:00.000Z', plan: 'alpha', id: 'a-2', from: 'running', to: 'waiting-user' }) +
				line({ at: '2026-11-23T10:00:00.000Z', plan: 'alpha', id: 'a-2', from: 'waiting-user', to: 'running' }) +
				line({ at: 'not a time', plan: 'alpha', id: 'a-3', from: 'running', to: 'waiting-user' }) +
				line({ at: '2026-11-23T12:00:00.000Z', plan: 'alpha', id: 'a-4', from: 'running', to: 'pending' }),
		);
		// A done plan with no history file at all: no start, but its trace still says when it was marked done.
		const beta = createPlan(base, { id: 'beta', title: 'Beta', status: 'done' });
		writeFileSync(path.join(beta, 'state.json'), stateOf([{ id: 'b-1', status: 'done' }]));
		appendFileSync(path.join(beta, 'trace.jsonl'), line({ at: '2026-11-24T08:00:00.000Z', trace: 'tr_abcdefgh1', plan: 'beta', actor: 'agent', session: 's', action: 'plan.status', target: 'plan:beta', detail: 'done' }) + line({ at: '2026-11-25T08:00:00.000Z', trace: 'tr_abcdefgh2', plan: 'beta', actor: 'agent', session: 's', action: 'plan.status', target: 'plan:beta', detail: 'active' }));
		// A plan-meta historyFile that leaves the project root is not followed: the plan's own history.jsonl is read instead.
		const gamma = createPlan(base, { id: 'gamma', title: 'Gamma' });
		writeFileSync(path.join(gamma, 'plan-meta.json'), JSON.stringify({ title: 'Gamma', status: 'active', historyFile: '../outside/history.jsonl' }));
		writeFileSync(path.join(gamma, 'state.json'), stateOf([{ id: 'g-1', status: 'done' }]));
		mkdirSync(path.join(base, 'outside'), { recursive: true });
		writeFileSync(path.join(base, 'outside', 'history.jsonl'), line({ at: '2026-01-01T00:00:00.000Z', id: 'g-1', to: 'done' }));
		addPlans(base, 'apd', ['alpha', 'beta', 'gamma'], CALLER);
		// The project's own tasks: its history.jsonl also holds its membership changes (no task id), which are not task moves.
		writeFileSync(path.join(base, 'projects', 'apd', 'state.json'), stateOf([{ id: 't1', status: 'done' }, { id: 't2', status: 'pending' }]));
		appendFileSync(path.join(base, 'projects', 'apd', 'history.jsonl'), line({ at: '2026-11-22T11:00:00.000Z', plan: 'project:apd', id: 't1', from: 'running', to: 'done' }));
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'), DASHBOARD_REPO_ROOT: base },
			stdio: 'ignore',
		});
		await waitForServer(origin);
	});
	afterAll(() => child?.kill());

	const mapPlan = async (id: string) => defined((await jsonBody<ProjectPayload>(await fetch(`${origin}/api/project?id=apd`))).map.find((plan) => plan.id === id), id);

	test('a plan starts at the first valid record of its history, and each task is timed by the last record into its status', async () => {
		const alpha = await mapPlan('alpha');
		assert.equal(alpha.startedAt, '2026-11-20T09:00:00.000Z');
		const at = Object.fromEntries(alpha.tasks.map((task) => [task.id, task.at]));
		assert.equal(at['a-1'], '2026-11-21T09:00:00.000Z', 'done: when it was finished, not when its spec was edited later');
		assert.equal(at['a-2'], '2026-11-23T10:00:00.000Z', 'running: the last start');
		assert.equal(at['a-3'], undefined, 'a record with no valid time is no time');
		assert.equal(at['a-4'], undefined, 'a pending task is a bud: no time');
		assert.equal(at['a-5'], undefined, 'a task the history never mentions has none');
		assert.equal(alpha.doneAt, undefined);
	});

	test('a plan with no history file has no start, and a done plan\'s time is the last `done` status event of its trace', async () => {
		const beta = await mapPlan('beta');
		assert.equal(beta.startedAt, undefined);
		assert.equal(beta.doneAt, '2026-11-24T08:00:00.000Z');
		assert.equal(defined(beta.tasks[0], 'b-1').at, undefined);
	});

	test('a historyFile outside the project is not read', async () => {
		const gamma = await mapPlan('gamma');
		assert.equal(gamma.startedAt, undefined);
		assert.equal(defined(gamma.tasks[0], 'g-1').at, undefined);
	});

	test('a history file that grows is read again, not served from the cache', async () => {
		appendFileSync(path.join(base, 'plans', 'alpha', 'history.jsonl'), line({ at: '2026-11-24T10:00:00.000Z', plan: 'alpha', id: 'a-2', from: 'pending', to: 'running' }));
		const alpha = await mapPlan('alpha');
		assert.equal(defined(alpha.tasks.find((task) => task.id === 'a-2'), 'a-2').at, '2026-11-24T10:00:00.000Z');
	});

	test('a running or waiting task carries who works it, its note (at most 200 characters) and its last change, for the Now strip; the others do not', async () => {
		const alpha = await mapPlan('alpha');
		const task = (id: string) => defined(alpha.tasks.find((one) => one.id === id), id);
		assert.deepEqual([task('a-2').agent, task('a-2').agentKind, task('a-2').note, task('a-2').updatedAt], ['56e2da88-0000-4000-8000-000000000000', 'peer', 'writing the Now strip', '2026-11-23T10:00:00.000Z']);
		assert.equal(task('a-3').note?.length, 200);
		assert.equal(task('a-3').agent, undefined);
		assert.deepEqual([task('a-1').agent, task('a-1').note], [undefined, undefined], 'a done task keeps only what the Map draws');
	});

	test('the project\'s own tasks are timed from its history.jsonl, which starts at its creation', async () => {
		const payload = await jsonBody<ProjectPayload>(await fetch(`${origin}/api/project?id=apd`));
		assert.deepEqual(defined(payload.mapOwn, 'mapOwn while the Map add-on is on').at, { t1: '2026-11-22T11:00:00.000Z' });
		assert.ok(defined(payload.mapOwn, 'mapOwn while the Map add-on is on').startedAt, 'the create record');
	});
});
