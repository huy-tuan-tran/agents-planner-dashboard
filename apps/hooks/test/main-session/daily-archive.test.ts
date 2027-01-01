// The board archive of the SessionStart hook (apps/hooks/src/daily-archive.ts, specs/core/archive.md, "When it runs"): once a UTC day per project, only for a
// registered main session, silent, locked, within a time budget, and never failing the start.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { runDailyArchive } from '../../src/daily-archive.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-daily-archive-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = 'abcdef12-1111-2222-3333-777777777777';
const task = (id: string, updatedAt: string, status: ManifestTask['status'] = 'done'): ManifestTask => ({ id, wave: null, phase: 'P1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: ['a.ts'], acceptance_gates: ['g'], status, outcome: `outcome of ${id}`, evidence: 'e', verified_by_coordinator: false, updatedAt }) as ManifestTask;

/** The world with plan alpha's board: an old done task (archivable), a done task inside the window, and a recent one that sets the last activity. */
function boardWorld(name: string) {
	const world = repoWorld(tmp, name);
	const folder = path.join(world.data, 'plans', 'alpha');
	const tasks = [task('old', '2026-08-01T00:00:00.000Z'), task('inside', '2026-11-20T00:00:00.000Z'), task('latest', '2026-12-01T00:00:00.000Z', 'running')];
	writeFileSync(path.join(folder, 'plan.json'), JSON.stringify({ tasks }, null, 2));
	writeFileSync(path.join(folder, 'state.json'), JSON.stringify({ meta: {}, tasks: tasks.map((row) => ({ id: row.id, title: row.title, status: row.status, note: row.outcome, updatedAt: row.updatedAt })), findings: [], log: [] }, null, 2));
	const live = () => (JSON.parse(readFileSync(path.join(folder, 'plan.json'), 'utf8')) as { tasks: ManifestTask[] }).tasks;
	const archived = (month: string) => (existsSync(path.join(folder, 'board-archive', `${month}.json`)) ? readFileSync(path.join(folder, 'board-archive', `${month}.json`), 'utf8') : '');
	const traces = () => readTraceEvents(folder).filter((event) => event.action === 'archive.run');
	return { world, folder, live, archived, traces, state: path.join(world.data, '.runtime') };
}
const role = { kind: 'project' as const, id: 'terra' };
const day = (iso: string) => new Date(`${iso}T09:00:00.000Z`);

describe('the daily board archive of a main session start', () => {
	test('a done task older than the window is archived and one inside it is not', () => {
		const w = boardWorld('window');
		assert.equal(runDailyArchive({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day('2026-12-10') }), 'ran');
		assert.match(w.archived('2026-08'), /"old"/, 'the old one is in its month file');
		assert.equal(w.archived('2026-11'), '', 'the one inside the window is not archived');
		assert.equal(w.live().find((row) => row.id === 'inside')?.outcome, 'outcome of inside', 'it keeps its full row');
		assert.notEqual(w.live().find((row) => row.id === 'old')?.outcome, 'outcome of old', 'the old one is a short row on the board');
		assert.equal(w.traces().length, 1, 'one archive.run trace line for the scope that moved');
		assert.match(w.traces()[0]?.detail ?? '', /task old/);
	});

	test('once per UTC day: a second start the same day does nothing, the next day runs again', () => {
		const w = boardWorld('daily');
		const start = (iso: string) => runDailyArchive({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day(iso) });
		assert.equal(start('2026-12-10'), 'ran');
		writeFileSync(path.join(w.folder, 'plan.json'), JSON.stringify({ tasks: [...w.live(), task('late', '2026-08-02T00:00:00.000Z')] }));
		assert.equal(start('2026-12-10'), 'already-today');
		assert.ok(!w.archived('2026-08').includes('"late"'), 'nothing ran');
		assert.equal(start('2026-12-11'), 'ran', 'the next UTC day');
		assert.match(w.archived('2026-08'), /"late"/);
	});

	test('the lock: a session that finds it held skips and leaves no stamp; once released it runs', () => {
		const w = boardWorld('lock');
		const dir = path.join(w.state, 'archive-daily');
		const lock = path.join(dir, 'project_terra.day.lock');
		mkdirSync(lock, { recursive: true });
		assert.equal(runDailyArchive({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day('2026-12-10') }), 'locked');
		assert.ok(!existsSync(path.join(dir, 'project_terra.day')), 'no stamp, the next start tries again');
		assert.equal(w.archived('2026-08'), '');
		rmSync(lock, { recursive: true });
		assert.equal(runDailyArchive({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day('2026-12-10') }), 'ran');
		assert.ok(!existsSync(lock), 'the lock is released');
	});

	test('an error never throws: no stamp, nothing moved', () => {
		const w = boardWorld('error');
		writeFileSync(path.join(w.state, 'archive-daily'), 'a file where the folder should be');
		assert.equal(runDailyArchive({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day('2026-12-10') }), 'failed');
		assert.equal(w.archived('2026-08'), '');
	});

	test('the time budget: over budget it stops before a scope, writes no stamp, and the next start finishes', () => {
		const w = boardWorld('budget');
		let ticks = 0;
		const slow = () => (ticks += 10_000);
		assert.equal(runDailyArchive({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day('2026-12-10'), budgetMs: 3000, clock: slow }), 'over-budget');
		assert.ok(!existsSync(path.join(w.state, 'archive-daily', 'project_terra.day')));
		assert.equal(w.archived('2026-08'), '');
		assert.equal(runDailyArchive({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day('2026-12-10') }), 'ran');
		assert.match(w.archived('2026-08'), /"old"/);
	});

	test('a plan session archives its project', () => {
		const w = boardWorld('plan-role');
		assert.equal(runDailyArchive({ base: w.world.data, stateDir: w.state, role: { kind: 'plan', id: 'alpha' }, sessionId: MAIN, now: day('2026-12-10') }), 'ran');
		assert.match(w.archived('2026-08'), /"old"/);
	});
});

describe('the SessionStart hook', () => {
	const start = (w: ReturnType<typeof boardWorld>, session: string) =>
		w.world.run(path.join('hooks', 'session-start.ts'), [], 'fe', { input: JSON.stringify({ session_id: session }), extra: { CLAUDE_CODE_SESSION_ID: '', DASHBOARD_HEADLESS_SESSION: '1' } });

	test('a registered main session archives and prints no archive line; a second start the same day does nothing', () => {
		const w = boardWorld('hook-main');
		writeTestRegistry(w.state, { plans: {}, projects: { terra: { sessionId: MAIN } }, workers: [] });
		const first = start(w, MAIN);
		assert.equal(first.status, 0, first.stderr);
		assert.doesNotMatch(first.stdout, /archived|archive\.run|archive\.ts|daily archive/i, 'no new line in the session');
		assert.match(w.archived('2026-08'), /"old"/);
		assert.equal(w.traces().length, 1);
		const second = start(w, MAIN);
		assert.equal(second.status, 0, second.stderr);
		assert.equal(w.traces().length, 1, 'still one: no second run today');
	});

	test('a session that is not a main session does nothing', () => {
		const w = boardWorld('hook-other');
		writeTestRegistry(w.state, { plans: {}, projects: { terra: { sessionId: MAIN } }, workers: [] });
		const other = start(w, 'abcdef12-1111-2222-3333-888888888888');
		assert.equal(other.status, 0, other.stderr);
		assert.equal(w.archived('2026-08'), '');
		assert.ok(!existsSync(path.join(w.state, 'archive-daily')));
	});
});

describe('a project and a plan with the same id', () => {
	test('each scope is archived once and only its own tasks go to its own month files (the scope filter is by folder, not id)', () => {
		const w = boardWorld('same-id');
		// The id spaces are shared in normal use; a hand-made folder (or an old one) can still hold both.
		mkdirSync(path.join(w.world.data, 'plans', 'terra'), { recursive: true });
		writeFileSync(path.join(w.world.data, 'plans', 'terra', 'plan-meta.json'), '{"title":"Terra plan","status":"active","project":"terra"}\n');
		const folders = { plan: path.join(w.world.data, 'plans', 'terra'), project: path.join(w.world.data, 'projects', 'terra') };
		for (const [kind, folder] of Object.entries(folders)) {
			mkdirSync(folder, { recursive: true });
			const rows = [task(`${kind}-old`, '2026-08-01T00:00:00.000Z'), task(`${kind}-new`, '2026-12-01T00:00:00.000Z', 'running')];
			writeFileSync(path.join(folder, 'plan.json'), JSON.stringify({ tasks: rows }, null, 2));
			writeFileSync(path.join(folder, 'state.json'), JSON.stringify({ meta: {}, tasks: rows.map((row) => ({ id: row.id, title: row.title, status: row.status, updatedAt: row.updatedAt })), findings: [], log: [] }, null, 2));
		}
		assert.equal(runDailyArchive({ base: w.world.data, stateDir: w.state, role, sessionId: MAIN, now: day('2026-12-10') }), 'ran');
		for (const [kind, folder] of Object.entries(folders)) {
			const month = readFileSync(path.join(folder, 'board-archive', '2026-08.json'), 'utf8');
			assert.match(month, new RegExp(`"${kind}-old"`));
			assert.ok(!month.includes(kind === 'plan' ? '"project-old"' : '"plan-old"'), `${kind} folder holds only its own`);
			assert.equal(readTraceEvents(folder).filter((event) => event.action === 'archive.run').length, 1, `${kind}: one trace line`);
		}
	});
});
