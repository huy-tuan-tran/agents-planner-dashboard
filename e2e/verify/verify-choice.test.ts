// POST /api/plans/verify-choice: the user's Add, Skip or Undo for a verify task on an active root plan that has none, behind the same guards as
// every POST, and the payload fields the plan page draws its bar from. Run against one throwaway server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { createPlan, extraPlanDir, setPlanStatus } from '@agent-planner/core/storage/plans.ts';
import { readVerifyChoice } from '@agent-planner/core/storage/verify-choice.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import type { ErrorReply } from '@agent-planner/test-support/payloads.ts';
import type { PlansResponse, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-verify-choice-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const base = path.join(tmp, 'base');
const root = path.join(tmp, 'root');
const hooks = path.join(tmp, 'hooks');
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
const post = (body: unknown, extra: Record<string, string> = {}) => fetch(`${origin}/api/plans/verify-choice`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });
const stateOf = async (plan: string) => jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=${plan}`));
const planDir = (id: string) => extraPlanDir(base, id);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let child: ChildProcess | undefined;

async function waitForPlan(id: string) {
	await waitFor(async () => (await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`))).plans.some((plan) => plan.id === id), `plan ${id} in /api/plans`, { attempts: 40, delayMs: 200 });
}

/** A plan on disk with one verify task; plan.json first, so the state.json write that follows makes the server read it. */
async function addCard(id: string) {
	writeFileSync(path.join(planDir(id), 'plan.json'), JSON.stringify({ tasks: [{ id: 'v1', status: 'pending', title: 'Verify it', kind: 'verify', verify: { checks: [], max_rounds: 3, round: 1, state: 'running', rounds: [] } }] }));
	await sleep(50);
	writeFileSync(path.join(planDir(id), 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: 'v1', order: 0, phase: 'Phase 1', title: 'Verify it', status: 'pending' }], findings: [], log: [] }));
}

beforeAll(async () => {
	for (const dir of [path.join(root, 'pending'), path.join(root, 'pickup'), path.join(root, 'done'), hooks, base]) mkdirSync(dir, { recursive: true });
	child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: tmp },
		stdio: 'ignore',
	});
	await waitForServer(origin);
	createPlan(base, { id: 'plain', title: 'Plain' });
	createPlan(base, { id: 'parent', title: 'Parent' });
	createPlan(base, { id: 'child', title: 'Child', subplanOf: { plan: 'parent', task: '1-1' } });
	createPlan(base, { id: 'carded', title: 'Carded' });
	createPlan(base, { id: 'drafty', title: 'Drafty', status: 'draft' });
	createPlan(base, { id: 'finished', title: 'Finished' });
	setPlanStatus(planDir('finished'), 'done');
	for (const id of ['plain', 'parent', 'child', 'carded', 'drafty', 'finished']) await waitForPlan(id);
});
afterAll(() => child?.kill());

describe('the guards', () => {
	test('a request without x-dashboard, or from another Origin, is refused and writes nothing', async () => {
		assert.equal((await post({ plan: 'plain', choice: 'add' }, { 'x-dashboard': '' })).status, 403);
		assert.equal((await post({ plan: 'plain', choice: 'add' }, { origin: 'http://evil.example' })).status, 403);
		assert.equal(readVerifyChoice(planDir('plain')), null);
	});

	test('a bad plan id, an unknown plan and a bad choice are 400', async () => {
		for (const plan of ['../etc', 'NOPE here', 'no-such-plan', 7, null]) assert.equal((await post({ plan, choice: 'add' })).status, 400, String(plan));
		for (const choice of ['maybe', 'skip', 1, undefined]) assert.equal((await post({ plan: 'plain', choice })).status, 400, String(choice));
		assert.equal(readVerifyChoice(planDir('plain')), null);
	});
});

describe('who may choose', () => {
	test('a sub plan, a draft and a done plan are refused with a reason', async () => {
		for (const [plan, reason] of [['child', /sub plan/], ['drafty', /draft/], ['finished', /done/]] as const) {
			const res = await post({ plan, choice: 'add' });
			assert.equal(res.status, 409, plan);
			assert.match((await jsonBody<ErrorReply>(res)).error ?? '', reason);
			assert.ok(!existsSync(path.join(planDir(plan), 'verify-choice.json')), `${plan} wrote nothing`);
		}
	});

	test('a plan that has a verify task is refused, and its payload says so', async () => {
		await addCard('carded');
		const state = await waitFor(async () => {
			const current = await stateOf('carded');
			return current.hasVerifyCard && current.tasks.some((task) => task.id === 'v1') ? current : null;
		}, 'the card in the payload');
		const card = state.tasks.find((task) => task.id === 'v1');
		assert.equal(card?.kind, 'verify');
		assert.deepEqual(card?.verify, { state: 'running', round: 1, max_rounds: 3, question: '', ready: true, lastResults: [] });
		const res = await post({ plan: 'carded', choice: 'add' });
		assert.equal(res.status, 409);
		assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /already has a verify task/);
		assert.equal(readVerifyChoice(planDir('carded')), null);
	});
});

describe('an old skip file', () => {
	test('reads as no request, in the payload too', async () => {
		writeFileSync(path.join(planDir('plain'), 'verify-choice.json'), JSON.stringify({ choice: 'skip', at: 'x' }));
		assert.equal(readVerifyChoice(planDir('plain')), null);
		assert.equal((await stateOf('plain')).verifyChoice, null);
		rmSync(path.join(planDir('plain'), 'verify-choice.json'));
	});
});

describe('add and undo', () => {
	test('the payload starts with no choice on a root plan with no card', async () => {
		const state = await stateOf('plain');
		assert.equal(state.verifyChoice, null);
		assert.equal(state.isRootPlan, true);
		assert.equal(state.hasVerifyCard, false);
		assert.equal((await stateOf('child')).isRootPlan, false);
	});

	test('add is written to verify-choice.json and shown in the payload; undo removes the file', async () => {
		const added = await post({ plan: 'plain', choice: 'add' });
		assert.equal(added.status, 200);
		assert.equal((await jsonBody<{ verifyChoice: { choice: string } }>(added)).verifyChoice.choice, 'add');
		assert.equal(JSON.parse(readFileSync(path.join(planDir('plain'), 'verify-choice.json'), 'utf8')).choice, 'add');
		assert.equal((await stateOf('plain')).verifyChoice?.choice, 'add');

		const undone = await post({ plan: 'plain', choice: null });
		assert.equal(undone.status, 200);
		assert.equal((await jsonBody<{ verifyChoice: unknown }>(undone)).verifyChoice, null);
		assert.ok(!existsSync(path.join(planDir('plain'), 'verify-choice.json')));
		assert.equal((await stateOf('plain')).verifyChoice, null);
	});

	test('each click is traced as the user with action plan.verify-choice', async () => {
		const events = readTraceEvents(planDir('plain')).filter((event) => event.action === 'plan.verify-choice');
		assert.deepEqual(events.map((event) => [event.actor, event.detail]), [['user', 'add'], ['user', 'undo']]);
	});
});
