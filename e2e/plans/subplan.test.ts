// Sub plans: a task of a root plan can have a plan of its own (one level only). The link lives in the sub plan's plan-meta.json; the parent task and
// the sub plan keep separate statuses; the root plan's main session works both. Run as subprocesses against throwaway plans, plus one server.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { CloseItemReply, ErrorReply, FakeCall, StopHookReply } from '@agent-planner/test-support/payloads.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { ManifestTask, ManifestTaskStatus, PlanManifest, PlanState } from '@agent-planner/core/types/plans.ts';
import type { PlanDeletePreview, PlansResponse, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const data = defined(process.env.AGENT_PLANNER_DATA, 'the data folder from the preload'); // packages/test-support/setup.ts: this process's own data folder
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-subplan-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const PEER = '99999999-aaaa-bbbb-cccc-dddddddddddd';
const hooksDir = path.join(tmp, 'hooks');
mkdirSync(hooksDir, { recursive: true });
const env = { ...process.env, DASHBOARD_REPO_ROOT: tmp, DASHBOARD_HOOK_STATE_DIR: hooksDir, CLAUDE_CODE_SESSION_ID: MAIN, CLAUDE_PROJECTS_DIR: path.join(tmp, 'projects') };

const cli = (name: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', `${name}.ts`), ...args, '--trace', 'new'], { env, encoding: 'utf8' });
const planDirOf = (id: string) => path.join(data, 'plans', id);
const planJson = (id: string) => parseJson<PlanManifest>(readFileSync(path.join(planDirOf(id), 'plan.json'), 'utf8'));
const stateJson = (id: string) => parseJson<PlanState>(readFileSync(path.join(planDirOf(id), 'state.json'), 'utf8'));
const meta = (id: string) => readPlanMeta(planDirOf(id));
const taskOf = (id: string, taskId: string) => defined(planJson(id).tasks.find((entry) => entry.id === taskId), `task ${taskId} of plan ${id}`);

const task = (id: string, status: ManifestTaskStatus = 'pending'): ManifestTask => ({ id, wave: null, phase: 'Phase 1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: [], acceptance_gates: [], status, outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-01-01T00:00:00.000Z' });

// A plan with the given task statuses, written the way plan.ts would leave it: { '1-1': 'running', '1-2': 'pending' }.
function makePlan(id: string, statuses: Record<string, ManifestTaskStatus> = {}, extra: string[] = []) {
	const made = cli('plans', 'create', id, `Plan ${id}`, ...extra);
	assert.equal(made.status, 0, made.stderr);
	const tasks = Object.entries(statuses).map(([taskId, status]) => task(taskId, status));
	writeFileSync(path.join(planDirOf(id), 'plan.json'), JSON.stringify({ tasks }, null, 2));
	writeFileSync(path.join(planDirOf(id), 'state.json'), JSON.stringify({ meta: {}, tasks: tasks.map((entry, order) => ({ id: entry.id, order, phase: entry.phase, title: entry.title, status: entry.status })), findings: [], log: [] }));
}
// A root plan with one task and a sub plan under it.
function makeTree(root: string, sub: string, { rootTask = 'running', subTasks = { '2-1': 'done', '2-2': 'pending' } }: { rootTask?: ManifestTaskStatus; subTasks?: Record<string, ManifestTaskStatus> } = {}) {
	makePlan(root, { '1-1': rootTask, '1-2': 'pending' });
	makePlan(sub, subTasks, ['--subplan-of', `${root}:1-1`]);
}

describe('creating and linking', () => {
	test('create --subplan-of hangs a plan off a task, and list tags it', () => {
		makePlan('alpha', { '1-1': 'running' });
		const made = cli('plans', 'create', 'alpha-ui', 'Alpha UI', '--subplan-of', 'alpha:1-1');
		assert.equal(made.status, 0, made.stderr);
		assert.match(made.stdout, /sub plan of alpha:1-1: no main session of its own/);
		assert.deepEqual([meta('alpha-ui').parent, meta('alpha-ui').parentTask], ['alpha', '1-1']);
		assert.equal(parseJson<{ kind?: string }>(readFileSync(path.join(planDirOf('alpha-ui'), 'plan-meta.json'), 'utf8')).kind, 'subplan');
		const list = cli('plans', 'list').stdout;
		assert.match(list, /alpha-ui .*\[sub plan of alpha:1-1\] {2}\| main session: that of alpha/);
		assert.equal(meta('alpha').parent, '', 'the parent keeps no copy of the link');
	});

	test('refused: an unknown parent or task, a second sub plan for the task, a malformed reference', () => {
		makePlan('beta', { '1-1': 'pending' });
		assert.match(cli('plans', 'create', 'beta-a', 'x', '--subplan-of', 'nope:1-1').stderr, /unknown parent plan "nope"/);
		assert.match(cli('plans', 'create', 'beta-a', 'x', '--subplan-of', 'beta:9-9').stderr, /has no task "9-9"/);
		assert.equal(cli('plans', 'create', 'beta-a', 'x', '--subplan-of', 'beta').status, 1);
		assert.equal(cli('plans', 'create', 'beta-b', 'x', '--subplan-of', 'beta:1-1').status, 0);
		assert.match(cli('plans', 'create', 'beta-c', 'x', '--subplan-of', 'beta:1-1').stderr, /already has the sub plan "beta-b"/);
		assert.ok(!existsSync(planDirOf('beta-c')), 'nothing was created');
	});

	test('one level only: a sub plan cannot have sub plans, and a plan with sub plans cannot become one', () => {
		makeTree('gamma', 'gamma-ui');
		const nested = cli('plans', 'create', 'gamma-deep', 'x', '--subplan-of', 'gamma-ui:2-1');
		assert.equal(nested.status, 1);
		assert.match(nested.stderr, /"gamma-ui" is itself a sub plan: only a root plan can have sub plans/);
		makePlan('delta', { '3-1': 'pending' });
		const adopted = cli('plans', 'subplan', 'gamma', '--of', 'delta:3-1');
		assert.equal(adopted.status, 1);
		assert.match(adopted.stderr, /"gamma" has sub plans of its own/);
	});

	test('subplan --of links an existing plan, --unlink makes it a plan of its own again', () => {
		makePlan('eps', { '1-1': 'pending', '1-2': 'pending' });
		makePlan('eps-side');
		assert.equal(cli('plans', 'subplan', 'eps-side', '--of', 'eps:1-2').status, 0);
		assert.deepEqual([meta('eps-side').parent, meta('eps-side').parentTask], ['eps', '1-2']);
		const gone = cli('plans', 'subplan', 'eps-side', '--unlink');
		assert.equal(gone.status, 0, gone.stderr);
		assert.match(gone.stdout, /needs its own main session/);
		assert.equal(meta('eps-side').parent, '');
		assert.match(cli('plans', 'subplan', 'eps-side', '--unlink').stderr, /is not a sub plan/);
	});

	test('a plan that has its own main session cannot be linked, and a plan with sub plans cannot be deleted', () => {
		makeTree('zeta', 'zeta-ui');
		makePlan('zeta-own', { '1-1': 'pending' });
		writeTestRegistry(hooksDir, { plans: { 'zeta-own': { sessionId: MAIN, terminal: 'term_x' } }, workers: [] });
		assert.match(cli('plans', 'subplan', 'zeta-own', '--of', 'zeta:1-2').stderr, /has a main session registered/);
		writeTestRegistry(hooksDir, { plans: {}, workers: [] });
		const refused = cli('plans', 'delete', 'zeta', '--yes');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /it has a sub plan \(zeta-ui\): delete or unlink it first/);
		assert.equal(cli('plans', 'delete', 'zeta-ui', '--yes').status, 0, 'a sub plan itself can be deleted');
		assert.equal(cli('plans', 'delete', 'zeta', '--yes').status, 0, 'and then the parent');
	});
});

describe('finishing the parent task', () => {
	const plan_ = (id: string, ...args: string[]) => cli('plan', '--plan', id, ...args);

	test('an unfinished sub plan needs a choice, on every path that sets a task done', () => {
		makeTree('fin', 'fin-ui');
		const refusals = [['finish', '1-1', 'ok'], ['set', '1-1', 'done', 'ok'], ['set', '1-1', 'done', 'ok', '--dry-run'], ['task', 'edit', '1-1', '--status', 'done']].map((args) => plan_('fin', ...args));
		for (const result of refusals) {
			assert.equal(result.status, 2, result.stderr);
			assert.match(result.stderr, /1-1 \(sub plan fin-ui, 1\/2 done\) still has an unfinished sub plan\. Say what happens to it: --close-subplan .* or --keep-subplan/);
		}
		assert.equal(taskOf('fin', '1-1').status, 'running', 'nothing changed');
		assert.equal(meta('fin-ui').status, 'active');
	});

	test('--close-subplan ends the sub plan with the task and records who closed it; its tasks are left as they were', () => {
		makeTree('cls', 'cls-ui');
		const done = plan_('cls', 'finish', '1-1', 'verified', '--close-subplan');
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /sub plan cls-ui ended with task 1-1/);
		assert.equal(taskOf('cls', '1-1').status, 'done');
		assert.deepEqual([meta('cls-ui').status, meta('cls-ui').closedBy?.plan, meta('cls-ui').closedBy?.task], ['done', 'cls', '1-1']);
		assert.deepEqual(stateJson('cls-ui').tasks.map((entry) => entry.status), ['done', 'pending'], 'tasks untouched');
	});

	test('--keep-subplan leaves it open on purpose (and drift does not nag about it)', () => {
		makeTree('kep', 'kep-ui');
		const done = plan_('kep', 'set', '1-1', 'done', 'verified', '--keep-subplan');
		assert.equal(done.status, 0, done.stderr);
		assert.deepEqual([meta('kep-ui').status, meta('kep-ui').keptBy?.task, meta('kep-ui').closedBy], ['active', '1-1', null]);
		const drift = plan_('kep', 'drift');
		assert.equal(drift.status, 0, drift.stdout);
	});

	test('both flags together are refused, and a finished sub plan needs no choice', () => {
		makeTree('both', 'both-ui', { subTasks: { '2-1': 'done', '2-2': 'done' } });
		assert.equal(plan_('both', 'finish', '1-1', 'ok', '--close-subplan', '--keep-subplan').status, 2);
		const done = plan_('both', 'finish', '1-1', 'ok');
		assert.equal(done.status, 0, done.stderr);
		assert.equal(meta('both-ui').status, 'active', 'a finished sub plan is left as it is');
	});

	test('a task that has a sub plan cannot be removed; renaming it moves the link', () => {
		makeTree('mov', 'mov-ui');
		const removed = plan_('mov', 'task', 'remove', '1-1');
		assert.equal(removed.status, 2);
		assert.match(removed.stderr, /task 1-1 has the sub plan mov-ui: unlink it first \(plans\.ts subplan mov-ui --unlink\)/);
		assert.ok(taskOf('mov', '1-1'));
		const renamed = plan_('mov', 'task', 'rename', '1-1', '1-9');
		assert.equal(renamed.status, 0, renamed.stderr);
		assert.match(renamed.stdout, /sub plan mov-ui now hangs off task 1-9/);
		assert.equal(meta('mov-ui').parentTask, '1-9');
	});
});

describe('who works a task', () => {
	const plan_ = (...args: string[]) => cli('plan', '--plan', 'who', ...args);
	test('--agent, --peer and --main are stored with their kind and shown on the board row', () => {
		makePlan('who', { '1-1': 'pending', '1-2': 'pending', '1-3': 'pending' });
		assert.equal(plan_('start', '1-1', '--agent', 'a1b2').status, 0);
		assert.equal(plan_('start', '1-2', '--peer', PEER).status, 0);
		assert.equal(plan_('start', '1-3', '--main').status, 0);
		assert.deepEqual([taskOf('who', '1-1').agent, taskOf('who', '1-1').agent_kind], ['a1b2', undefined]);
		assert.deepEqual([taskOf('who', '1-2').agent, taskOf('who', '1-2').agent_kind], [PEER, 'peer']);
		assert.deepEqual([taskOf('who', '1-3').agent, taskOf('who', '1-3').agent_kind], ['main', 'main']);
		assert.equal(stateJson('who')?.tasks.find((entry) => entry.id === '1-2')?.agent_kind, 'peer');
		assert.equal(plan_('finish', '1-2', '1-3', 'ok').status, 0);
		assert.deepEqual([taskOf('who', '1-2').agent, taskOf('who', '1-2').agent_kind, taskOf('who', '1-3').agent_kind], [undefined, undefined, undefined], 'finish clears who worked it');
		assert.equal(plan_('start', '1-1', '--peer', PEER).status, 0);
		assert.equal(taskOf('who', '1-1').agent_kind, 'peer', 'a restart by someone else replaces the kind');
	});

	test('only one of the three, and a peer must be a session id', () => {
		assert.equal(plan_('start', '1-1', '--agent', 'x', '--main').status, 2);
		const bad = plan_('start', '1-1', '--peer', 'not-a-session');
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /--peer takes the peer session's id/);
	});
});

describe('drift', () => {
	test('a finished sub plan under an unfinished task, and an open one under a finished task, are both reported with a fix', () => {
		makeTree('dr1', 'dr1-ui', { subTasks: { '2-1': 'done', '2-2': 'done' } });
		const finished = cli('plan', '--plan', 'dr1', 'drift');
		assert.equal(finished.status, 1);
		assert.match(finished.stdout, /sub plan dr1-ui of task 1-1 is finished \(2\/2 done\) but the task is "running"/);
		assert.match(finished.stdout, /plan\.ts" --plan dr1 finish 1-1/);

		makeTree('dr2', 'dr2-ui', { rootTask: 'done' });
		const open = cli('plan', '--plan', 'dr2', 'drift');
		assert.equal(open.status, 1);
		assert.match(open.stdout, /task 1-1 is done but its sub plan dr2-ui is still active \(1\/2 done\)/);
		assert.match(open.stdout, /plans\.ts" --plan dr2-ui|plans\.ts" status dr2-ui done/);
	});
});

describe("the root plan's main session works the sub plans", () => {
	const hook = (name: string, input: unknown, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', `${name}.ts`), ...args], { input: JSON.stringify(input), encoding: 'utf8', env });

	test('the Stop hook and the reminder list a sub plan item in pickup, with its plan', () => {
		makeTree('hk', 'hk-ui');
		writeTestRegistry(hooksDir, { plans: { hk: { sessionId: MAIN, terminal: 'term_x' } }, workers: [] });
		const store = createPendingStore({ root: planDirOf('hk-ui'), useDb: false });
		const id = store.addItem({ kind: 'review', title: 'Sub plan review', body: 'Body', trace: 'tr_sub0000001', session: 'main-s' });
		assert.ok(store.moveToPickup(id).ok);

		const stop = parseJson<StopHookReply>(hook('finish-check', { session_id: MAIN }).stdout);
		assert.equal(stop.decision, 'block');
		assert.match(stop.reason ?? '', new RegExp(`in PICKUP: ${id} \\(Sub plan review.*--plan hk-ui.*\\(sub plan hk-ui\\)`));

		const reminder = hook('remind', { session_id: MAIN, prompt: 'hi' }).stdout;
		assert.match(reminder, /\[dashboard sync: plan "hk"\]/);
		assert.match(reminder, /\[dashboard sync: plan "hk-ui", a sub plan of yours\]/);
		assert.match(reminder, new RegExp(`${id}.*Sub plan review`));
		assert.equal((reminder.match(/If you are this plan's main\/coordinator session/g) ?? []).length, 1, 'the general instructions are printed once');
	});

	test('a sub plan with nothing to do adds nothing to the reminder', () => {
		makeTree('qt', 'qt-ui');
		writeTestRegistry(hooksDir, { plans: { qt: { sessionId: MAIN, terminal: 'term_x' } }, workers: [] });
		assert.doesNotMatch(hook('remind', { session_id: MAIN, prompt: 'hi' }).stdout, /qt-ui/);
	});

	test('a main session cannot be registered or started on a sub plan', () => {
		makeTree('rg', 'rg-ui');
		const registered = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'remind.ts'), '--register-main', '--plan', 'rg-ui'], { encoding: 'utf8', env });
		assert.equal(registered.status, 1);
		assert.match(registered.stderr, /plan "rg-ui" is a sub plan of rg:1-1: it has no main session of its own, the root plan "rg" owns it/);
		const started = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'session.ts'), 'start', '--plan', 'rg-ui'], { encoding: 'utf8', env: { ...env, DASHBOARD_TMUX_BIN: process.execPath } });
		assert.equal(started.status, 2);
		assert.match(started.stderr, /is a sub plan of rg:1-1/);
	});
});

describe('the dashboard server', () => {
	const fakeOrca = path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts');
	const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';

	test('payload, plan list, Complete message, session start and delete preview all know the sub plan', async () => {
		const base = mkdtempSync(path.join(tmp, 'base-'));
		const hooks = mkdtempSync(path.join(tmp, 'srv-hooks-'));
		const projects = mkdtempSync(path.join(tmp, 'proj-'));
		mkdirSync(path.join(projects, 'p1'));
		const transcript = path.join(projects, 'p1', `${MAIN}.jsonl`);
		writeFileSync(transcript, '{}\n');
		const fakeLog = path.join(base, 'orca-calls.log');
		writeTestRegistry(hooks, { plans: { srv: { sessionId: MAIN, terminal: HANDLE } }, workers: [] });
		// the plans are made in the base this server reads
		const own = { ...env, AGENT_PLANNER_DATA: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects };
		const run = (name: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', `${name}.ts`), ...args, '--trace', 'new'], { env: own, encoding: 'utf8' });
		assert.equal(run('plans', 'create', 'srv', 'Srv').status, 0);
		writeFileSync(path.join(base, 'plans', 'srv', 'plan.json'), JSON.stringify({ tasks: [task('1-1', 'running')] }));
		writeFileSync(path.join(base, 'plans', 'srv', 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: '1-1', order: 0, phase: 'Phase 1', title: 'Task 1-1', status: 'running' }], findings: [], log: [] }));
		assert.equal(run('plans', 'create', 'srv-ui', 'Srv UI', '--subplan-of', 'srv:1-1').status, 0);
		const itemId = createPendingStore({ root: path.join(base, 'plans', 'srv-ui'), useDb: false }).addItem({ kind: 'review', title: 'In the sub plan', body: 'Body', trace: 'tr_srv0000001', session: 'main-s' });

		const port = await freePort();
		const origin = `http://127.0.0.1:${port}`;
		const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...own, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_ORCA_BIN: fakeOrca, DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_HANDLE: HANDLE, FAKE_TRANSCRIPT: transcript }, stdio: 'ignore' });
		try {
			for (let attempt = 0; ; attempt += 1) {
				try {
					await fetch(`${origin}/api/plans`);
					break;
				} catch {
					if (attempt > 60) throw new Error('server did not start');
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
			}
			const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
			const post = (route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });

			const { plans } = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
			const sub = defined(plans.find((entry) => entry.id === 'srv-ui'), 'sub');
			assert.deepEqual([sub.parent, sub.parentTask, sub.main.state !== 'none' || sub.main.sessionShort === MAIN.slice(0, 8)], ['srv', '1-1', true], 'a sub plan carries its link, and its main session is the root plan\'s');
			assert.equal(defined(plans.find((entry) => entry.id === 'srv'), 'plan srv').parent, undefined);

			const state = await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=srv`));
			assert.deepEqual(state.tasks?.find((entry) => entry.id === '1-1')?.subplan, { id: 'srv-ui', title: 'Srv UI', status: 'active', closedBy: null, keptBy: null, done: 0, total: 0, running: 0 });

			const preview = await jsonBody<PlanDeletePreview>(await fetch(`${origin}/api/plans/footprint?plan=srv`));
			assert.ok(preview.blockers.some((line) => /a sub plan \(srv-ui\)/.test(line)));

			const started = await post('/api/session/start', { plan: 'srv-ui' });
			assert.equal(started.status, 409);
			assert.match((await jsonBody<ErrorReply>(started)).error ?? '', /"srv-ui" is a sub plan: its main session is the one of "srv"/);

			const completed = await post('/api/pending/move', { plan: 'srv-ui', to: 'close', id: itemId });
			assert.equal(completed.status, 200);
			const outcome = await jsonBody<CloseItemReply>(completed);
			assert.equal(outcome.notified, true, `the root plan's main session was reached: ${outcome.notifyError ?? ''}`);
			const typed = parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send');
			assert.equal(typed.length, 1);
			assert.match(JSON.stringify(typed), new RegExp(`complete in plan srv-ui: .*pending\\.ts --plan srv-ui done ${itemId}`));
		} finally {
			child.kill();
		}
	});
});
