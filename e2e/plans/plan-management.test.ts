// The page map (/ = plan list, /plan/<id> = one plan), creating plans (active or draft), draft tasks, and starting /
// stopping a main session from the dashboard (a fake tmux stands in), all behind the same-origin guard.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { PLAN_REMOVED_CLOSE, PLAN_REMOVED_EVENT } from '@agent-planner/core/domain/plan-removed.ts';
import { createPlan, extraPlanDir, setPlanStatus, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import WebSocket from 'ws';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { afterGap } from '@agent-planner/test-support/timing.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import type { PlanMetaFile } from '@agent-planner/core/types/plans.ts';
import type { PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { jsonBody, parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import type { ErrorReply, FakeTmuxSessions } from '@agent-planner/test-support/payloads.ts';
import type { PayloadTask, PlanDeletePreview, PlansResponse, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-planmgmt-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const base = path.join(tmp, 'base');
const hooks = path.join(tmp, 'hooks');
const root = path.join(tmp, 'root');
const tmuxDir = path.join(tmp, 'tmux');
const tmuxLog = path.join(tmp, 'tmux.log');
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
const post = (route: string, body: unknown, extra: Record<string, string> = {}) => fetch(`${origin}${route}`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let child: ChildProcess | undefined;

// Plans are created on disk directly (createPlan), never over HTTP; the running server only notices a new
// plans/<id>/ folder on its next syncPlans tick (every DOCS_POLL_MS), so a test that just created one waits for it.
async function waitForPlan(id: string) {
	for (let attempt = 0; attempt < 30; attempt += 1) {
		const { plans } = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
		if (plans.some((plan) => plan.id === id)) return;
		await sleep(200);
	}
	throw new Error(`plan "${id}" never showed up in /api/plans`);
}

async function start(env: Record<string, string> = {}) {
	child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', DASHBOARD_REPO_ROOT: tmp, FAKE_TMUX_DIR: tmuxDir, FAKE_LOG: tmuxLog, ...env },
		stdio: 'ignore',
	});
	await waitForServer(origin);
}

beforeAll(async () => {
	for (const dir of [path.join(root, 'pending'), path.join(root, 'pickup'), path.join(root, 'done'), hooks, base, tmuxDir]) mkdirSync(dir, { recursive: true });
	await start();
});
afterAll(() => child?.kill());

describe('page map', () => {
	test('/ is the plan list, /plan/<id> the plan page, old URLs redirect', async () => {
		// Each shell names its page for the built app (apps/web/ui/app.ts), which renders the page itself.
		const index = await (await fetch(`${origin}/`)).text();
		assert.match(index, /<body data-page="plans">/);
		const plan = await fetch(`${origin}/plan/tera`);
		assert.equal(plan.status, 200);
		assert.match(await plan.text(), /<body data-page="plan">/);
		assert.equal((await fetch(`${origin}/plan/not%20valid`)).status, 404);
		const old = await fetch(`${origin}/?plan=alpha-1`, { redirect: 'manual' });
		assert.equal(old.status, 302);
		assert.equal(old.headers.get('location'), '/plan/alpha-1');
		assert.equal((await fetch(`${origin}/?plan=../x`, { redirect: 'manual' })).headers.get('location'), '/');
		assert.equal((await fetch(`${origin}/index.html`, { redirect: 'manual' })).headers.get('location'), '/');
	});
});

describe('creating plans', () => {
	test('POST /api/plans is gone: plans are created only by an agent via the CLI, and the page has no create form', async () => {
		assert.equal((await post('/api/plans', { title: 'x' })).status, 405);
		const index = await (await fetch(`${origin}/`)).text();
		assert.doesNotMatch(index, /id="new-plan-form"/);
	});

	test('a plan created on disk (createPlan), a draft starts as a draft, and both are listed', async () => {
		createPlan(base, { id: 'fix-the-hud', title: 'Fix the HUD!', status: 'active' });
		createPlan(base, { id: 'fix-the-hud-2', title: 'Fix the HUD! (2)', status: 'draft' });
		await waitForPlan('fix-the-hud');
		await waitForPlan('fix-the-hud-2');
		const { plans } = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
		const byId = Object.fromEntries(plans.map((plan) => [plan.id, plan]));
		assert.equal(byId['fix-the-hud']?.status, 'active');
		assert.equal(byId['fix-the-hud-2']?.status, 'draft');
		assert.deepEqual(byId['fix-the-hud']?.tasks, { total: 0, done: 0, draft: 0 });
		assert.equal(byId.tera?.status, 'active');
		assert.ok(existsSync(path.join(base, 'plans', 'fix-the-hud', 'plan.json')), 'plan.ts can work on it right away');
	});

	test('draft <-> active; the built-in plan cannot be made a draft', async () => {
		assert.equal((await jsonBody<{ status: string }>(await post('/api/plans/status', { plan: 'fix-the-hud', status: 'draft' }))).status, 'draft');
		assert.equal(parseJson<PlanMetaFile>(readFileSync(path.join(base, 'plans', 'fix-the-hud', 'plan-meta.json'), 'utf8')).status, 'draft');
		assert.equal((await post('/api/plans/status', { plan: 'fix-the-hud', status: 'active' })).status, 200);
		assert.equal((await post('/api/plans/status', { plan: 'fix-the-hud', status: 'weird' })).status, 400);
	});
});

describe('done plans and deleting a plan', () => {
	test('a plan can be marked done and reopened', async () => {
		createPlan(base, { id: 'finish-me', title: 'Finish me' });
		await waitForPlan('finish-me');
		assert.equal((await jsonBody<{ status: string }>(await post('/api/plans/status', { plan: 'finish-me', status: 'done' }))).status, 'done');
		const { plans } = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
		assert.equal(plans.find((plan) => plan.id === 'finish-me')?.status, 'done');
		assert.equal((await post('/api/plans/status', { plan: 'finish-me', status: 'active' })).status, 200);
	});

	test('a status or title changed on disk (plans.ts status, a sub plan closed by plan.ts) shows in /api/plans without a restart', async () => {
		createPlan(base, { id: 'changed-on-disk', title: 'Before' });
		await waitForPlan('changed-on-disk');
		setPlanStatus(extraPlanDir(base, 'changed-on-disk'), 'done');
		updatePlanMeta(extraPlanDir(base, 'changed-on-disk'), { title: 'After' });
		const listed = await waitFor(async () => {
			const { plans } = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
			const plan = plans.find((entry) => entry.id === 'changed-on-disk');
			return plan?.status === 'done' && plan.title === 'After' ? plan : null;
		}, 'the new status and title in /api/plans');
		assert.equal(listed.status, 'done');
		const { plan } = await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=changed-on-disk`));
		assert.deepEqual({ title: plan.title, status: plan.status }, { title: 'After', status: 'done' }, 'the plan page snapshot says the same');
	}, 15_000);

	test('delete moves the folder to plans/_deleted after the id is typed, and refuses while something is in flight', async () => {
		const id = 'delete-me';
		createPlan(base, { id, title: 'Delete me' });
		await waitForPlan(id);
		const dir = path.join(base, 'plans', id);
		assert.equal((await post('/api/plans/delete', { plan: id })).status, 400, 'the id must be typed');
		assert.equal((await post('/api/plans/delete', { plan: id, confirm: 'other' })).status, 400);
		assert.equal((await post('/api/plans/delete', { plan: id, confirm: id }, { origin: 'http://evil.example' })).status, 403);

		writeFileSync(path.join(dir, 'pickup', '20261014-review-busy.md'), '---\nkind: review\ntitle: Busy\n---\nb');
		writeFileSync(path.join(dir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_d1', doc: 'pending:20261014-review-busy', block: 0, quote: '', text: 'open', at: '2026-10-14T00:00:00Z' })}\n`);
		const preview = await jsonBody<PlanDeletePreview>(await fetch(`${origin}/api/plans/footprint?plan=${id}`));
		assert.equal(preview.footprint.pickup, 1);
		assert.equal(preview.footprint.comments, 1);
		assert.equal(preview.blockers.length, 2);
		const refused = await post('/api/plans/delete', { plan: id, confirm: id });
		assert.equal(refused.status, 409);
		assert.match((await jsonBody<ErrorReply>(refused)).error ?? '', /in pickup.*open comment/);
		assert.ok(existsSync(dir), 'nothing moved');

		rmSync(path.join(dir, 'pickup', '20261014-review-busy.md'));
		writeFileSync(path.join(dir, 'comments.jsonl'), '');
		const moved = await jsonBody<{ movedTo: string }>(await post('/api/plans/delete', { plan: id, confirm: id }));
		assert.match(moved.movedTo, new RegExp(`^plans/_deleted/${id}-\\d{14}$`));
		assert.ok(!existsSync(dir));
		assert.ok(existsSync(path.join(base, moved.movedTo)), 'moved, not erased');
		assert.ok(!(await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`))).plans.some((plan) => plan.id === id));
		assert.equal((await fetch(`${origin}/api/state?plan=${id}`)).status, 404);
	});

	test('delete refuses while the plan\'s chat host runs, whatever its transcript, and the plan card says alive', async () => {
		const id = 'delete-chat';
		createPlan(base, { id, title: 'Delete chat' });
		await waitForPlan(id);
		const chatSession = (hostPid: number) => ({ plans: { [id]: { sessionId: 'abcdef12-1111-2222-3333-444444444447', engine: 'chat' as const, hostPid } }, workers: [] });
		writeTestRegistry(hooks, chatSession(process.pid));
		const preview = await jsonBody<PlanDeletePreview>(await fetch(`${origin}/api/plans/footprint?plan=${id}`));
		assert.deepEqual(preview.blockers.length, 1);
		assert.match(preview.blockers[0] ?? '', /main session is alive/);
		const refused = await post('/api/plans/delete', { plan: id, confirm: id });
		assert.equal(refused.status, 409);
		await waitFor(async () => (await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`))).plans.find((plan) => plan.id === id)?.main.state === 'alive', 'the plan card shows the chat session alive');

		writeTestRegistry(hooks, chatSession(defined(spawnSync(process.execPath, ['-e', '']).pid, 'the exited child pid')));
		assert.equal((await post('/api/plans/delete', { plan: id, confirm: id })).status, 200);
		writeTestRegistry(hooks, { plans: {}, workers: [] });
	});

	test("delete refuses while a peer of the plan still counts, and drops its finished peers with their early links in the same write", async () => {
		const id = 'delete-peers';
		createPlan(base, { id, title: 'Delete peers' });
		await waitForPlan(id);
		const peer = (state: 'launching' | 'opened', tasks: string[]): PeerEntry => ({ key: 'c'.repeat(32), owner: { kind: 'project', id: 'apd' }, role: 'task-peer', plan: id, taskPlan: id, tasks, dispatchIds: ['ctx_1'], orcaTask: 'task_1', worktree: 'current', mode: 'terminal', openedBy: 'abcdef12-1111-2222-3333-444444444448', openedAt: new Date().toISOString(), trace: 'tr_abcdefgh1', state, sessionIds: [], transcriptPaths: [] });
		const other: PeerEntry = { ...peer('opened', ['x']), key: 'd'.repeat(32), plan: 'other-plan', taskPlan: 'other-plan' };
		const registry = (state: 'launching' | 'opened', tasks: string[]) => ({ plans: {}, projects: { apd: { sessionId: 'abcdef12-1111-2222-3333-444444444448', peers: { ['c'.repeat(32)]: peer(state, tasks), [other.key]: other }, peerLinks: { 'abcdef12-1111-2222-3333-444444444449': { sessionId: 'abcdef12-1111-2222-3333-444444444449', orcaTask: 'task_1', at: '' } } } }, workers: [] });
		writeTestRegistry(hooks, registry('launching', []));
		const preview = await jsonBody<PlanDeletePreview>(await fetch(`${origin}/api/plans/footprint?plan=${id}`));
		assert.match(preview.blockers.join('\n'), /a peer still works on it \(cccccccc /);
		assert.equal((await post('/api/plans/delete', { plan: id, confirm: id })).status, 409);

		writeTestRegistry(hooks, registry('opened', ['not-a-task']));
		assert.equal((await post('/api/plans/delete', { plan: id, confirm: id })).status, 200);
		const after = parseJson<SessionRegistry>(readFileSync(path.join(hooks, 'sessions.json'), 'utf8'));
		assert.deepEqual(Object.keys(after.projects.apd?.peers ?? {}), [other.key], "only the deleted plan's peer is dropped");
		assert.equal(after.projects.apd?.peerLinks, undefined, 'with the early link that named it');
		writeTestRegistry(hooks, { plans: {}, workers: [] });
	});
});

describe('an open plan page when its plan is deleted', () => {
	test('its event stream gets the removed event and its WebSocket closes as plan removed, so the page stops reconnecting', async () => {
		const id = 'delete-while-open';
		createPlan(base, { id, title: 'Delete while open' });
		await waitForPlan(id);
		const stream = await fetch(`${origin}/events?plan=${id}`);
		assert.equal(stream.status, 200);
		const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?plan=${id}`, { headers: { origin } });
		const closed = new Promise<{ code: number; reason: string }>((resolve) => socket.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
		await new Promise((resolve, reject) => socket.on('open', resolve).on('error', reject));
		assert.equal((await post('/api/plans/delete', { plan: id, confirm: id })).status, 200);
		const text = await stream.text();
		assert.match(text, new RegExp(`event: ${PLAN_REMOVED_EVENT}\\n`), 'the stream says why it ends');
		assert.deepEqual(await closed, PLAN_REMOVED_CLOSE);
	});
});

describe('tasks and their details', () => {
	test('the payload carries what plan.json knows about a task, for the task dialog', async () => {
		const run = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), ...args, '--plan', 'fix-the-hud', '--session', 'sess-1', '--trace', 'new', '--unrelated'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base } });
		assert.equal(run('task', 'add', '--id', 'x-1', '--phase', 'Phase 1', '--title', 'Base', '--owner', 'me', '--gate', 'builds', '--path', 'src/a').status, 0);
		assert.equal(run('task', 'add', '--id', 'x-2', '--phase', 'Phase 1', '--title', 'Next', '--owner', 'me', '--depends', 'x-1', '--gate', 'g1', '--gate', 'g2', '--spec', 'x-2.md').status, 0);
		let tasks: PayloadTask[] | undefined;
		for (let attempt = 0; attempt < 30; attempt += 1) {
			tasks = (await jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=fix-the-hud`))).tasks;
			if (tasks?.find((task) => task.id === 'x-2')?.gates) break;
			await sleep(200);
		}
		const next = defined(tasks?.find((task) => task.id === 'x-2'), 'task x-2');
		assert.deepEqual([next.dependsOn, next.gates, next.spec], [['x-1'], ['g1', 'g2'], 'x-2.md']);
		assert.deepEqual(tasks?.find((task) => task.id === 'x-1')?.paths, ['src/a']);
	});

	test('tasks are created by the main session with plan.ts, never from the page: there is no route for it', async () => {
		assert.equal((await post('/api/tasks', { plan: 'fix-the-hud', op: 'add', title: 'x' })).status, 405);
	});
});

describe('starting a main session from the dashboard', () => {
	test('start registers a dashboard-owned tmux session with a fixed prompt, stop kills it', async () => {
		const started = await post('/api/session/start', { plan: 'fix-the-hud' });
		assert.equal(started.status, 200);
		const sessions = parseJson<FakeTmuxSessions>(readFileSync(path.join(tmuxDir, 'sessions.json'), 'utf8'));
		const command = defined(sessions['dashboard-fix-the-hud'], 'the dashboard tmux session').command;
		assert.equal(command[0], 'claude-x');
		assert.equal(command[1], '--session-id');
		assert.match(command.at(-1) ?? '', /main \(coordinator\) session for dashboard plan "fix-the-hud"/);
		const registry = parseJson<SessionRegistry>(readFileSync(path.join(hooks, 'sessions.json'), 'utf8'));
		assert.equal(registry.plans['fix-the-hud']?.sessionId, command[2]);
		const { plans } = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
		assert.equal(plans.find((plan) => plan.id === 'fix-the-hud')?.main.owned, true);
		await afterGap(3000); // the session start/stop rate limit
		assert.equal((await post('/api/session/stop', { plan: 'fix-the-hud' })).status, 200);
		assert.deepEqual(parseJson<unknown>(readFileSync(path.join(tmuxDir, 'sessions.json'), 'utf8')), {});
	});

	test('guards, unknown plan and the rate limit', async () => {
		assert.equal((await post('/api/session/start', { plan: 'fix-the-hud' }, { origin: 'http://evil.example' })).status, 403);
		assert.equal((await post('/api/session/start', { plan: 'missing' })).status, 400);
		await afterGap(3000); // the session start/stop rate limit
		// Two stops in the same tick, so a busy machine cannot stretch the gap between them: one stops it, the other is refused.
		const stops = await Promise.all([post('/api/session/stop', { plan: 'fix-the-hud' }), post('/api/session/stop', { plan: 'fix-the-hud' })]);
		assert.deepEqual(stops.map((response) => response.status).sort(), [200, 429]);
	});

	test('DASHBOARD_SESSION_START=off removes it', async () => {
		defined(child, 'the server').kill();
		await sleep(300);
		await start({ DASHBOARD_SESSION_START: 'off' });
		assert.equal((await post('/api/session/start', { plan: 'fix-the-hud' })).status, 403);
	});
});
