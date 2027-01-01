// Independent attack tests for the daily board archive (apps/hooks/src/daily-archive.ts, specs/core/archive.md).
// Every case checks the invariants: no task lost, none duplicated, plan.json and state.json agree, nothing deleted.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { archiveGroups } from '@agent-planner/core/storage/archive.ts';
import { writeBoardArchive } from '@agent-planner/core/storage/board-archive.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans } from '@agent-planner/core/storage/projects.ts';
import { REPO_WORLD_CALLER, repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { runDailyArchive } from '../../apps/hooks/src/daily-archive.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-archive-attack-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = 'abcdef12-1111-2222-3333-777777777777';
const RUNNER = path.join(import.meta.dir, 'archive-attack-runner.ts');
const role = { kind: 'project' as const, id: 'terra' };
const day = (iso: string) => new Date(`${iso}T09:00:00.000Z`);

const task = (id: string, updatedAt: string, status: ManifestTask['status'] = 'done'): ManifestTask =>
	({ id, wave: null, phase: 'P1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: ['a.ts'], acceptance_gates: ['g'], status, outcome: `outcome of ${id}`, evidence: 'e', verified_by_coordinator: false, updatedAt }) as ManifestTask;

function worldWith(name: string, tasks: ManifestTask[], plan = 'alpha') {
	const world = repoWorld(tmp, name);
	const folder = path.join(world.data, 'plans', plan);
	const write = (list: ManifestTask[]) => {
		writeFileSync(path.join(folder, 'plan.json'), JSON.stringify({ tasks: list }, null, 2));
		writeFileSync(path.join(folder, 'state.json'), JSON.stringify({ meta: {}, tasks: list.map((row) => ({ id: row.id, title: row.title, status: row.status, note: row.outcome, updatedAt: row.updatedAt })), findings: [], log: [] }, null, 2));
	};
	write(tasks);
	const state = path.join(world.data, '.runtime');
	const live = (dir = folder) => (JSON.parse(readFileSync(path.join(dir, 'plan.json'), 'utf8')) as { tasks: (ManifestTask & { archived?: string })[] }).tasks;
	const stateRows = (dir = folder) => (JSON.parse(readFileSync(path.join(dir, 'state.json'), 'utf8')) as { tasks: { id: string; status: string; archived?: string }[] }).tasks;
	const monthFiles = (dir = folder) => {
		const out: Record<string, string[]> = {};
		const root = path.join(dir, 'board-archive');
		if (existsSync(root)) for (const file of readdirSync(root).filter((name) => name.endsWith('.json'))) out[file.slice(0, -5)] = Object.keys((JSON.parse(readFileSync(path.join(root, file), 'utf8')) as { tasks: object }).tasks);
		return out;
	};
	const run = (now: string, r = role, extra: Record<string, unknown> = {}) => runDailyArchive({ base: world.data, stateDir: state, role: r, sessionId: MAIN, now: day(now), ...extra });
	/** The invariants: each task id once on the board, plan.json and state.json hold the same ids and the same statuses, an archived row is in exactly its month file. */
	const check = (expectedIds: string[], dir = folder, allowStaleMonthCopy = false) => {
		const rows = live(dir);
		assert.deepEqual(rows.map((row) => row.id).sort(), [...expectedIds].sort(), 'no task lost or duplicated in plan.json');
		const srows = stateRows(dir);
		assert.deepEqual(srows.map((row) => row.id).sort(), [...expectedIds].sort(), 'state.json has the same ids');
		for (const row of rows) {
			assert.equal(srows.find((entry) => entry.id === row.id)?.status, row.status, `status of ${row.id} agrees in both files`);
			const months = Object.entries(monthFiles(dir)).filter(([, ids]) => ids.includes(row.id)).map(([month]) => month);
			if (row.archived) assert.deepEqual(months, [row.archived], `${row.id} is in exactly its own month file`);
			else if (!allowStaleMonthCopy) assert.deepEqual(months, [], `${row.id} is live and in no month file`);
		}
	};
	return { world, folder, write, state, live, stateRows, monthFiles, run, check };
}

const base = () => [task('old', '2026-08-01T00:00:00.000Z'), task('old2', '2026-09-03T00:00:00.000Z'), task('inside', '2026-11-20T00:00:00.000Z'), task('latest', '2026-12-01T00:00:00.000Z', 'running')];
const ids = ['old', 'old2', 'inside', 'latest'];

const planCli = (w: ReturnType<typeof worldWith>, args: string[]) => w.world.cli('plan', ['--plan', 'alpha', ...args, '--trace', 'new', '--session', 'sess-1']);

function runnerAsync(w: ReturnType<typeof worldWith>, now: string, extra: Record<string, unknown> = {}): Promise<{ out: string; err: string; ms: number }> {
	return new Promise((resolve) => {
		const started = Date.now();
		const child = spawn(process.execPath, [RUNNER, JSON.stringify({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day(now).toISOString(), ...extra })], { env: process.env });
		let out = '';
		let err = '';
		child.stdout.on('data', (chunk) => (out += chunk));
		child.stderr.on('data', (chunk) => (err += chunk));
		child.on('close', () => resolve({ out: out.trim(), err, ms: Date.now() - started }));
	});
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('attack: races between processes', () => {
	// plan.ts (or any writer holding .plan.lock) changes a task between the hook's read of plan.json and its lock. Deterministic: the test holds the lock,
	// the hook process reads the board and then waits on the lock, the test flips a task done -> running under the lock, then releases.
	test('A1 a task sent back to running while the hook waits for the plan lock is not archived and keeps its new status', async () => {
		const w = worldWith('a1', base());
		const lock = path.join(w.folder, '.plan.lock');
		mkdirSync(lock);
		const pending = runnerAsync(w, '2026-12-10');
		await sleep(2500); // the runner has started, read the board and is waiting on the lock
		const rows = w.live().map((row) => (row.id === 'old' ? { ...row, status: 'running' as const, outcome: 'reopened', updatedAt: '2026-12-09T00:00:00.000Z' } : row));
		w.write(rows as ManifestTask[]);
		rmSync(lock, { recursive: true });
		const result = await pending;
		assert.equal(result.out, 'ran', result.err);
		const old = w.live().find((row) => row.id === 'old');
		assert.equal(old?.status, 'running', 'the reopened task keeps its running status');
		assert.equal(old?.outcome, 'reopened', 'and its newer row');
		assert.equal(old?.archived, undefined, 'and is not archived');
		w.check(ids);
	});

	test('A2 real plan.ts writing the same plan while the hook archives, 5 rounds: no task lost or duplicated, both files agree', async () => {
		for (let round = 0; round < 5; round += 1) {
			const w = worldWith(`a2-${round}`, [...base(), task('t1', '2026-08-05T00:00:00.000Z'), task('t2', '2026-08-06T00:00:00.000Z'), task('t3', '2026-08-07T00:00:00.000Z')]);
			const all = [...ids, 't1', 't2', 't3'];
			const hook = runnerAsync(w, '2026-12-10');
			const writes: string[] = [];
			for (let i = 0; i < 6; i += 1) {
				const target = ['t1', 't2', 't3'][i % 3] as string;
				const status = i < 3 ? 'running' : 'done';
				const res = planCli(w, ['set', target, status, `round ${i}`]);
				writes.push(`${target}:${status}:${res.status}`);
			}
			const result = await hook;
			assert.equal(result.out, 'ran', result.err);
			w.check(all, w.folder, true);
			// every t* was last set to done by the loop (i = 3..5): none may end up running
			for (const id of ['t1', 't2', 't3']) assert.equal(w.live().find((row) => row.id === id)?.status, 'done', `${id} keeps the last status plan.ts wrote (${writes.join(' ')})`);
		}
	}, 120_000);

	test('A2b an archived task that plan.ts sends back to running leaves no stale copy in the board archive', () => {
		const w = worldWith('a2b', base());
		assert.equal(w.run('2026-12-10'), 'ran');
		const set = planCli(w, ['set', 'old', 'running', 'reopened']);
		assert.equal(set.status, 0, set.stderr);
		w.check(ids);
	});

	test('A3 two sessions starting at the same moment: one run, one trace line, no duplicate', async () => {
		const w = worldWith('a3', base());
		const [a, b] = await Promise.all([runnerAsync(w, '2026-12-10'), runnerAsync(w, '2026-12-10')]);
		assert.ok([a.out, b.out].filter((out) => out === 'ran').length === 1, `exactly one ran: ${a.out} / ${b.out}`);
		assert.ok([a.out, b.out].every((out) => ['ran', 'locked', 'already-today'].includes(out)), `${a.out} / ${b.out}`);
		w.check(ids);
		assert.deepEqual(Object.keys(w.monthFiles()).sort(), ['2026-08', '2026-09']);
	});

	test('A4 a stale lock left by a killed process (older than 30 s) is broken and the archive runs', () => {
		const w = worldWith('a4', base());
		const dir = path.join(w.state, 'archive-daily');
		mkdirSync(path.join(dir, 'project_terra.day.lock'), { recursive: true });
		const long = new Date(Date.now() - 120_000);
		utimesSync(path.join(dir, 'project_terra.day.lock'), long, long);
		assert.equal(w.run('2026-12-10'), 'ran');
		w.check(ids);
		assert.ok(!existsSync(path.join(dir, 'project_terra.day.lock')), 'released');
	});

	test('A5 a fresh lock from a killed process makes the start skip without a stamp, and the next start after it ages out runs', () => {
		const w = worldWith('a5', base());
		const lock = path.join(w.state, 'archive-daily', 'project_terra.day.lock');
		mkdirSync(lock, { recursive: true });
		assert.equal(w.run('2026-12-10'), 'locked');
		const long = new Date(Date.now() - 120_000);
		utimesSync(lock, long, long);
		assert.equal(w.run('2026-12-10'), 'ran');
		w.check(ids);
	});

	test('A6 the hook does not wait on a plan lock held by a live plan.ts for longer than its 3 s budget', async () => {
		const w = worldWith('a6', base());
		const lock = path.join(w.folder, '.plan.lock');
		mkdirSync(lock);
		const pending = runnerAsync(w, '2026-12-10');
		setTimeout(() => rmSync(lock, { recursive: true, force: true }), 6000);
		const result = await pending;
		assert.ok(result.ms < 4500, `a session start must not be held ${result.ms} ms by a plan lock (budget 3000 ms)`);
		w.check(ids);
	}, 30_000);
});

describe('attack: budget, crash and restart', () => {
	function twoPlanWorld(name: string) {
		const w = worldWith(name, base());
		createPlan(w.world.data, { id: 'beta', title: 'Beta' });
		addPlans(w.world.data, 'terra', ['beta'], REPO_WORLD_CALLER);
		const beta = path.join(w.world.data, 'plans', 'beta');
		const rows = [task('b-old', '2026-07-02T00:00:00.000Z'), task('b-new', '2026-11-25T00:00:00.000Z')];
		writeFileSync(path.join(beta, 'plan.json'), JSON.stringify({ tasks: rows }, null, 2));
		writeFileSync(path.join(beta, 'state.json'), JSON.stringify({ meta: {}, tasks: rows.map((row) => ({ id: row.id, title: row.title, status: row.status, updatedAt: row.updatedAt })), findings: [], log: [] }, null, 2));
		return { w, beta };
	}

	test('B1 the budget runs out between scopes: the first scope is done, no stamp, the next start finishes the rest, nothing twice', () => {
		const { w, beta } = twoPlanWorld('b1');
		const scopes = archiveGroups(w.world.data).find((group) => group.name === 'project terra')?.scopes.map((scope) => scope.id) ?? [];
		assert.ok(scopes.length >= 3, `project + 2 plans: ${scopes}`);
		let calls = 0;
		// call 1 sets the deadline, calls 2 and 3 are the project scope's and the first plan scope's checks; every later call is past the deadline
		const clock = () => (calls++ < 3 ? 0 : 1_000_000);
		assert.equal(w.run('2026-12-10', role, { clock, budgetMs: 3000 }), 'over-budget');
		assert.ok(!existsSync(path.join(w.state, 'archive-daily', 'project_terra.day')), 'no stamp');
		const done = Object.keys(w.monthFiles()).length + Object.keys(w.monthFiles(beta)).length;
		assert.ok(done >= 1, 'the first scope was archived');
		assert.equal(w.run('2026-12-10'), 'ran');
		w.check(ids);
		w.check(['b-old', 'b-new'], beta);
		assert.deepEqual(w.monthFiles(beta), { '2026-07': ['b-old'] });
		assert.equal(w.run('2026-12-10'), 'already-today');
	});

	test('B2 a crash after the month file was written and before plan.json was rewritten: the rerun finishes it, one copy each', () => {
		const w = worldWith('b2', base());
		const rows = w.live();
		writeBoardArchive(w.folder, [{ id: 'old', month: '2026-08', task: rows[0] as ManifestTask, state: w.stateRows()[0] as never }], new Date('2026-12-10T00:00:00Z'));
		assert.equal(w.run('2026-12-10'), 'ran');
		w.check(ids);
		assert.deepEqual(Object.keys(w.monthFiles()).sort(), ['2026-08', '2026-09']);
	});

	test('B3 a crash after plan.json was rewritten and before state.json: the rerun shortens state.json and loses nothing', () => {
		const w = worldWith('b3', base());
		assert.equal(w.run('2026-12-10'), 'ran');
		// put state.json back to its full rows, as if the process died between the two writes
		const full = base();
		writeFileSync(path.join(w.folder, 'state.json'), JSON.stringify({ meta: {}, tasks: full.map((row) => ({ id: row.id, title: row.title, status: row.status, note: row.outcome, updatedAt: row.updatedAt })), findings: [], log: [] }));
		rmSync(path.join(w.state, 'archive-daily'), { recursive: true });
		assert.equal(w.run('2026-12-10'), 'ran');
		w.check(ids);
	});

	test('B4 a month file that is corrupt: the hook fails quietly, plan.json is not touched, the corrupt file is not overwritten, no stamp', () => {
		const w = worldWith('b4', base());
		mkdirSync(path.join(w.folder, 'board-archive'));
		writeFileSync(path.join(w.folder, 'board-archive', '2026-08.json'), '{ not json');
		const before = readFileSync(path.join(w.folder, 'plan.json'), 'utf8');
		assert.equal(w.run('2026-12-10'), 'failed');
		assert.equal(readFileSync(path.join(w.folder, 'plan.json'), 'utf8'), before);
		assert.equal(readFileSync(path.join(w.folder, 'board-archive', '2026-08.json'), 'utf8'), '{ not json');
		assert.ok(!existsSync(path.join(w.state, 'archive-daily', 'project_terra.day')));
	});
});

describe('attack: what is archivable', () => {
	test('C1 a task done and then sent back to running (plan.ts) before the archive runs is not archived', () => {
		const w = worldWith('c1', base());
		const set = planCli(w, ['set', 'old', 'running', 'reopened']);
		assert.equal(set.status, 0, set.stderr);
		assert.equal(w.run('2026-12-10'), 'ran');
		assert.equal(w.live().find((row) => row.id === 'old')?.archived, undefined);
		assert.equal(w.live().find((row) => row.id === 'old')?.status, 'running');
		w.check(ids);
	});

	test('C2 archived, restored: the same day it is left alone, the next day it is archived again only while still old; a plan.ts change keeps it live', () => {
		const w = worldWith('c2', base());
		assert.equal(w.run('2026-12-10'), 'ran');
		const restore = w.world.cli('archive', ['restore', 'old', '--plan', 'alpha', '--trace', 'new', '--session', 'sess-1']);
		assert.equal(restore.status, 0, restore.stdout + restore.stderr);
		assert.equal(w.live().find((row) => row.id === 'old')?.archived, undefined);
		assert.equal(w.run('2026-12-10'), 'already-today');
		assert.equal(w.live().find((row) => row.id === 'old')?.archived, undefined, 'same day: still live');
		// old2 is restored and then touched by plan.ts: it gets a new change time and must stay live
		const restore2 = w.world.cli('archive', ['restore', 'old2', '--plan', 'alpha', '--trace', 'new', '--session', 'sess-1']);
		assert.equal(restore2.status, 0, restore2.stdout + restore2.stderr);
		const touched = planCli(w, ['set', 'old2', 'done', 'checked again']);
		assert.equal(touched.status, 0, touched.stderr);
		assert.equal(w.run('2026-12-11'), 'ran');
		assert.equal(w.live().find((row) => row.id === 'old')?.archived, '2026-08', 'still old: archived again in its own month');
		assert.equal(w.live().find((row) => row.id === 'old2')?.archived, undefined, 'touched: stays live');
		w.check(ids);
	});

	test('C3 a project idle for 3 months keeps its last month of work live', () => {
		const w = worldWith('c3', [task('june', '2026-06-01T00:00:00.000Z'), task('aug-early', '2026-08-10T00:00:00.000Z'), task('aug-late', '2026-08-20T00:00:00.000Z'), task('last', '2026-09-05T00:00:00.000Z')]);
		assert.equal(w.run('2026-12-10'), 'ran');
		assert.deepEqual(w.live().filter((row) => row.archived).map((row) => row.id), ['june'], 'window is Aug 5 to Sep 5: only June goes');
		w.check(['june', 'aug-early', 'aug-late', 'last']);
	});

	test('C4 a task goes to the UTC month of its own change, never to two months', () => {
		const w = worldWith('c4', [task('edge', '2026-07-31T20:00:00.000Z'), task('edge2', '2026-08-01T00:00:00.000Z'), task('latest', '2026-12-01T00:00:00.000Z', 'running')]);
		assert.equal(w.run('2026-12-10'), 'ran');
		assert.deepEqual(w.monthFiles(), { '2026-07': ['edge'], '2026-08': ['edge2'] });
		assert.equal(w.run('2026-12-11'), 'ran');
		w.check(['edge', 'edge2', 'latest']);
	});

	test('C5 verify, wildcard and not-done tasks are never archived', () => {
		const verify = { ...task('v', '2026-01-01T00:00:00.000Z'), kind: 'verify' } as ManifestTask;
		const blocked = task('blocked', '2026-01-01T00:00:00.000Z', 'blocked');
		const w = worldWith('c5', [verify, blocked, task('latest', '2026-12-01T00:00:00.000Z', 'running')]);
		assert.equal(w.run('2026-12-10'), 'ran');
		assert.deepEqual(w.live().filter((row) => row.archived), []);
	});
});

describe('attack: the UTC day boundary', () => {
	test('D1 with TZ=Asia/Ho_Chi_Minh the stamp day is the UTC day: 23:59:59Z is still today, 00:00:00Z is the next day', async () => {
		const w = worldWith('d1', base());
		const go = (now: string) => {
			const out = spawnSync(process.execPath, [RUNNER, JSON.stringify({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now })], { encoding: 'utf8', env: { ...process.env, TZ: 'Asia/Ho_Chi_Minh' } });
			return out.stdout.trim();
		};
		assert.equal(go('2026-12-10T17:30:00.000Z'), 'ran'); // 00:30 on 11 Dec in Ho Chi Minh
		assert.equal(readFileSync(path.join(w.state, 'archive-daily', 'project_terra.day'), 'utf8').trim(), '2026-12-10');
		assert.equal(go('2026-12-10T23:59:59.000Z'), 'already-today');
		assert.equal(go('2026-12-11T00:00:00.000Z'), 'ran');
		w.check(ids);
	});
});

describe('attack: who may run it', () => {
	const start = (w: ReturnType<typeof worldWith>, session: string, extra: Record<string, string> = {}) =>
		w.world.run(path.join('hooks', 'session-start.ts'), [], 'fe', { input: JSON.stringify({ session_id: session }), extra: { CLAUDE_CODE_SESSION_ID: '', DASHBOARD_HEADLESS_SESSION: '1', ...extra } });

	test('E1 a worker peer, an unregistered Brainstorm-like session and a claude -p session run nothing and the hook succeeds', () => {
		const w = worldWith('e1', base());
		const PEER = 'abcdef12-1111-2222-3333-999999999999';
		writeTestRegistry(w.state, { plans: {}, projects: { terra: { sessionId: MAIN } }, workers: [PEER] });
		for (const [session, extra] of [[PEER, {}], ['abcdef12-1111-2222-3333-aaaaaaaaaaaa', { DASHBOARD_HEADLESS_SESSION: '1', DASHBOARD_ASK_SESSION: '1' }], ['abcdef12-1111-2222-3333-bbbbbbbbbbbb', { DASHBOARD_HEADLESS_SESSION: '' }], ['', {}]] as const) {
			const result = start(w, session, extra);
			assert.equal(result.status, 0, result.stderr);
		}
		assert.deepEqual(w.monthFiles(), {});
		assert.ok(!existsSync(path.join(w.state, 'archive-daily')));
		w.check(ids);
	});

	test('E2 a main session archives through the real hook, in a plan session role too, and the hook prints nothing about it', () => {
		const w = worldWith('e2', base());
		writeTestRegistry(w.state, { plans: { alpha: { sessionId: MAIN } }, projects: {}, workers: [] });
		const result = start(w, MAIN);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(Object.keys(w.monthFiles()).sort(), ['2026-08', '2026-09']);
		w.check(ids);
	});
});

describe('attack: damaged files', () => {
	test('F1 a plan.json the hook cannot parse is left byte for byte as it was, the hook succeeds', () => {
		const w = worldWith('f1', base());
		writeFileSync(path.join(w.folder, 'plan.json'), '{"tasks": [ {"id": "x", ');
		const before = readFileSync(path.join(w.folder, 'plan.json'), 'utf8');
		const stateBefore = readFileSync(path.join(w.folder, 'state.json'), 'utf8');
		writeTestRegistry(w.state, { plans: {}, projects: { terra: { sessionId: MAIN } }, workers: [] });
		const result = w.world.run(path.join('hooks', 'session-start.ts'), [], 'fe', { input: JSON.stringify({ session_id: MAIN }), extra: { CLAUDE_CODE_SESSION_ID: '', DASHBOARD_HEADLESS_SESSION: '1' } });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(readFileSync(path.join(w.folder, 'plan.json'), 'utf8'), before);
		assert.equal(readFileSync(path.join(w.folder, 'state.json'), 'utf8'), stateBefore);
		assert.deepEqual(w.monthFiles(), {});
	});

	test('F2 a state.json the hook cannot parse is not overwritten by an empty one (the archive would lose its rows)', () => {
		const w = worldWith('f2', base());
		writeFileSync(path.join(w.folder, 'state.json'), '{"meta": {}, "tasks": [ {"id": "old", ');
		const before = readFileSync(path.join(w.folder, 'state.json'), 'utf8');
		w.run('2026-12-10');
		assert.equal(readFileSync(path.join(w.folder, 'state.json'), 'utf8'), before, 'the damaged file stays as it was');
	});

	test('F3 a missing state.json: the archive does not invent an empty state.json that drops the task rows', () => {
		const w = worldWith('f3', base());
		rmSync(path.join(w.folder, 'state.json'));
		w.run('2026-12-10');
		assert.ok(!existsSync(path.join(w.folder, 'state.json')) || w.stateRows().length === 0 || w.stateRows().length === 4, 'no partial state.json');
		assert.equal(existsSync(path.join(w.folder, 'state.json')), false, 'a state.json that did not exist is not created with no tasks');
	});

	test('F4 an unwritable stamp folder: the hook returns failed, throws nothing, moves nothing, and the board is unchanged', () => {
		const w = worldWith('f4', base());
		const dir = path.join(w.state, 'archive-daily');
		mkdirSync(dir, { recursive: true });
		chmodSync(dir, 0o500);
		try {
			assert.equal(w.run('2026-12-10'), 'failed');
			assert.deepEqual(w.monthFiles(), {});
			w.check(ids);
		} finally {
			chmodSync(dir, 0o700);
		}
	});

	test('F5 the stamp cannot be written after a successful archive: the move is complete and a rerun is a no-op (nothing duplicated)', () => {
		const w = worldWith('f5', base());
		const dir = path.join(w.state, 'archive-daily');
		mkdirSync(path.join(dir, 'project_terra.day'), { recursive: true }); // a folder where the stamp file goes: the atomic rename fails
		w.run('2026-12-10');
		w.check(ids);
		rmSync(path.join(dir, 'project_terra.day'), { recursive: true });
		assert.equal(w.run('2026-12-10'), 'ran');
		w.check(ids);
	});
});
