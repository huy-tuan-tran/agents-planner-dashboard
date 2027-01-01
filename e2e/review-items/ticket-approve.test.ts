// The user's Approve on an improvement ticket: POST /api/pending/move to pickup on an item of kind `ticket` also types one fixed sentence into the
// main session (the third approved exception: ids only, never a title or body). Reject (Discard) and every other item's move send nothing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createProject, addPlans } from '@agent-planner/core/storage/projects.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { ErrorReply, FakeCall } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import type { NewItem, PendingStore } from '@agent-planner/core/types/review-items.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-approve-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
const fakeOrca = path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts');
const TRACE = 'tr_ticket00001';
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

type MoveReply = ErrorReply & { id?: string; notified?: boolean; notifyError?: string; discarded?: boolean };
type World = {
	store: PendingStore;
	move: (body: Record<string, unknown>) => Promise<Response>;
	add: (title: string, extra?: Partial<NewItem>) => string;
	sends: () => FakeCall[];
	/** The sentence typed into the terminal by the one send since the start. */
	typed: () => string;
};

// One world per test (the notice is rate limited per server process). `scope` says where the ticket lives: a plan, or the project that holds plan alpha.
async function world(scope: 'plan' | 'project', run: (world: World) => Promise<void>, { registered = true } = {}) {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const hooks = mkdtempSync(path.join(tmp, 'hooks-'));
	const projects = mkdtempSync(path.join(tmp, 'proj-'));
	const repo = mkdtempSync(path.join(tmp, 'repo-'));
	mkdirSync(path.join(projects, 'p1'));
	const transcript = path.join(projects, 'p1', `${MAIN}.jsonl`);
	const fakeLog = path.join(base, 'orca-calls.log');
	const planDir = createPlan(base, { id: 'alpha', title: 'Alpha' });
	let root = planDir;
	if (scope === 'project') {
		root = createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
		addPlans(base, 'apd', ['alpha'], CALLER);
	}
	if (registered) writeTestRegistry(hooks, scope === 'project' ? { plans: {}, projects: { apd: { sessionId: MAIN, terminal: HANDLE } }, workers: [] } : { plans: { alpha: { sessionId: MAIN, terminal: HANDLE } }, workers: [] });
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	const env = { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, DASHBOARD_ROOT: path.join(base, 'root'), DASHBOARD_DB_PATH: path.join(base, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(base, 'c.jsonl'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_REPO_ROOT: repo, DASHBOARD_ORCA_BIN: fakeOrca, DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_HANDLE: HANDLE, FAKE_TRANSCRIPT: transcript };
	const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env, stdio: 'ignore' });
	try {
		for (let attempt = 0; ; attempt += 1) {
			try {
				await fetch(`${origin}/api/state?plan=alpha`);
				break;
			} catch {
				if (attempt > 60) throw new Error('server did not start');
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		}
		await Bun.write(transcript, '{}\n');
		const store = createPendingStore({ root, useDb: false });
		const headers = { origin, 'x-dashboard': '1', 'content-type': 'application/json' };
		const page = scope === 'project' ? { project: 'apd' } : { plan: 'alpha' };
		const move = (body: Record<string, unknown>) => fetch(`${origin}/api/pending/move`, { method: 'POST', headers, body: JSON.stringify({ ...page, ...body }) });
		const add = (title: string, extra: Partial<NewItem> = {}) => store.addItem({ kind: 'review', title, body: 'Secret body text', trace: TRACE, session: 'main-s', ...extra });
		const sends = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[1] === 'send') : []);
		await run({ store, move, add, sends, typed: () => JSON.stringify(sends()) });
	} finally {
		child.kill();
	}
}

const addTicket = (world: World, title = 'Secret ticket title') => world.add(title, { kind: 'ticket', improves: ['imp-1', 'imp-2'] });

describe('Approve on an improvement ticket', () => {
	test('a ticket moved to pickup in a project tells the project main session one fixed sentence of ids', () =>
		world('project', async (w) => {
			const id = addTicket(w);
			const res = await w.move({ id });
			assert.equal(res.status, 200);
			const body = await jsonBody<MoveReply>(res);
			assert.equal(body.id, id);
			assert.equal(body.notified, true);
			assert.equal(w.store.readItem(id)?.status, 'pickup');
			assert.equal(w.sends().length, 1, 'exactly one message');
			const text = w.typed();
			assert.match(text, new RegExp(`\\[dashboard\\] The user approved improvement ticket ${id} \\(tasks imp-1, imp-2\\) on project apd: start them with plan\\.ts --project apd start <task> --trace ${TRACE}\\. \\[approve:[0-9a-f]{6}\\]`));
			assert.doesNotMatch(text, /Secret ticket title|Secret body text/, 'never a title or body');
		}));

	test('a ticket on a plan page tells the plan\'s main session, with the plan named', () =>
		world('plan', async (w) => {
			const id = addTicket(w);
			const body = await jsonBody<MoveReply>(await w.move({ id, to: 'pickup' }));
			assert.equal(body.notified, true);
			assert.match(w.typed(), new RegExp(`The user approved improvement ticket ${id} \\(tasks imp-1, imp-2\\) on plan alpha: start them with plan\\.ts start <task> --trace ${TRACE}\\.`));
		}));

	test('Reject (Discard) sends nothing, and the ticket is archived as discarded', () =>
		world('project', async (w) => {
			const id = addTicket(w);
			const res = await w.move({ id, to: 'discard' });
			assert.equal(res.status, 200);
			const body = await jsonBody<MoveReply>(res);
			assert.equal(body.discarded, true);
			assert.equal(body.notified, undefined);
			assert.deepEqual([w.store.readItem(id)?.status, w.store.readItem(id)?.outcome], ['done', 'discarded']);
			assert.equal(w.sends().length, 0);
		}));

	test('a plain item moved to pickup, and a ticket moved back to review, send nothing', () =>
		world('project', async (w) => {
			const plain = w.add('A plain review');
			const moved = await jsonBody<MoveReply>(await w.move({ id: plain }));
			assert.equal(moved.notified, undefined);
			const ticket = addTicket(w);
			assert.equal((await w.move({ id: ticket })).status, 200);
			assert.equal(w.sends().length, 1, 'only the ticket\'s approval was sent');
			await new Promise((resolve) => setTimeout(resolve, 100));
			assert.equal((await w.move({ id: ticket, to: 'review' })).status, 200);
			assert.equal(w.sends().length, 1, 'moving it back sends nothing');
		}));

	test('no main session registered: the ticket is still approved and the reply says why it was not told', () =>
		world('project', async (w) => {
			const id = addTicket(w);
			const res = await w.move({ id });
			assert.equal(res.status, 200);
			const body = await jsonBody<MoveReply>(res);
			assert.equal(body.notified, false);
			assert.match(body.notifyError ?? '', /no main session is registered/);
			assert.equal(w.store.readItem(id)?.status, 'pickup');
			assert.equal(w.sends().length, 0);
		}, { registered: false }));
});
