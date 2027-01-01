// `plan.ts archive` (specs/core/data-lifecycle.md, "The board"): done tasks older than the latest active month keep a short row on the board and their full row moves to
// board-archive/YYYY-MM.json; plan.ts show reads the full row back, counts and dependencies still see the task, and a task sent back from done gets its
// full row back. Run as a subprocess against a throwaway plan folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import type { ManifestTask, PlanManifest, PlanState } from '@agent-planner/core/types/plans.ts';

const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli');
const root = mkdtempSync(path.join(tmpdir(), 'board-archive-'));
const planDir = path.join(root, 'data', 'plans', 'tera');
afterAll(() => rmSync(root, { recursive: true, force: true }));

const OLD = '2026-09-10T10:00:00.000Z';
const NEW = new Date().toISOString();
const task = (id: string, status: ManifestTask['status'], updatedAt: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, wave: null, phase: 'P1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: ['src/a.ts'], acceptance_gates: ['gate one'], status, outcome: `outcome of ${id}`, evidence: `evidence of ${id}`, verified_by_coordinator: false, updatedAt, ...extra });
const plan = () => parseJson<PlanManifest>(readFileSync(path.join(planDir, 'plan.json'), 'utf8'));
const state = () => parseJson<PlanState>(readFileSync(path.join(planDir, 'state.json'), 'utf8'));
const byId = (id: string) => defined(plan().tasks.find((entry) => entry.id === id), `task ${id}`);
const planTs = (...args: string[]) => spawnSync(process.execPath, [path.join(cliDir, 'plan.ts'), ...args], { env: { ...process.env, AGENT_PLANNER_DATA: path.join(root, 'data'), DASHBOARD_REPO_ROOT: root, DASHBOARD_HOOK_STATE_DIR: path.join(root, 'hooks'), CLAUDE_CODE_SESSION_ID: 'test-session' }, encoding: 'utf8' });

beforeAll(() => {
	for (const dir of ['pending', 'pickup', 'done']) mkdirSync(path.join(planDir, dir), { recursive: true });
	writeFileSync(path.join(planDir, 'plan.json'), JSON.stringify({ tasks: [task('1-1', 'done', OLD), task('1-2', 'done', NEW), task('1-3', 'pending', OLD, { depends_on: ['1-1'] })] }, null, 2));
	writeFileSync(path.join(planDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: '1-1', title: 'Task 1-1', status: 'done', note: 'outcome of 1-1', updatedAt: OLD }, { id: '1-2', title: 'Task 1-2', status: 'done', note: 'outcome of 1-2', updatedAt: NEW }], findings: [], log: [] }));
});

test('a dry run says what would move and changes nothing; a real run needs a trace', () => {
	const dry = planTs('archive', '--dry-run');
	assert.equal(dry.status, 0, dry.stderr);
	assert.match(dry.stdout, /would archive 1 done task\(s\) older than the latest active month into board-archive\/ \(2026-09\)/);
	assert.equal(byId('1-1').outcome, 'outcome of 1-1');
	assert.ok(!existsSync(path.join(planDir, 'board-archive')));
	assert.equal(planTs('archive').status, 2, 'no --trace: refused before anything is written');
	assert.equal(byId('1-1').outcome, 'outcome of 1-1');
	assert.equal(planTs('archive', '--weeks', '4', '--dry-run').status, 2, 'there is no count to pass');
});

test('the real run keeps a short row for the old done task and its full row in the month file; recent and open tasks are untouched', () => {
	const run = planTs('archive', '--trace', 'new');
	assert.equal(run.status, 0, run.stderr);
	const short = byId('1-1');
	assert.deepEqual([short.status, short.title, short.archived, short.outcome, short.evidence, short.acceptance_gates], ['done', 'Task 1-1', '2026-09', undefined, undefined, undefined]);
	assert.equal(byId('1-2').outcome, 'outcome of 1-2', 'a recent done task is untouched');
	assert.deepEqual(byId('1-3').depends_on, ['1-1'], 'the dependency still points at a task that is on the board, and done');
	const archive = parseJson<{ tasks: Record<string, { plan: ManifestTask; state: { note?: string } | null }> }>(readFileSync(path.join(planDir, 'board-archive', '2026-09.json'), 'utf8'));
	assert.equal(archive.tasks['1-1']?.plan.outcome, 'outcome of 1-1');
	assert.deepEqual(archive.tasks['1-1']?.plan.acceptance_gates, ['gate one']);
	assert.equal(archive.tasks['1-1']?.state?.note, 'outcome of 1-1');
	assert.equal(state().tasks.find((row) => row.id === '1-1')?.note, undefined, 'the board row lost its note');
	assert.match(readFileSync(path.join(planDir, 'history.jsonl'), 'utf8'), /"op":"board.archive"/);
	assert.match(planTs('archive').stdout, /nothing to archive/, 'a second run has nothing left to move');
});

test('plan.ts show prints the full row of an archived task; tasks still lists it', () => {
	const shown = planTs('show', '1-1');
	assert.equal(shown.status, 0, shown.stderr);
	assert.match(shown.stdout, /"outcome": "outcome of 1-1"/);
	assert.match(shown.stdout, /"acceptance_gates": \[\s*"gate one"/);
	assert.match(shown.stdout, /archived 2026-09: the board keeps a short row/);
	assert.match(shown.stdout, /depended on by: 1-3/);
	assert.match(planTs('tasks').stdout, /1-1\tP1\tdone/);
});

test('a task sent back from done gets its full row back and loses the mark', () => {
	const back = planTs('set', '1-1', 'ready', 'needs a second look', '--trace', 'new');
	assert.equal(back.status, 0, back.stderr);
	const row = byId('1-1');
	assert.deepEqual([row.status, row.archived, row.acceptance_gates, row.owned_paths], ['ready', undefined, ['gate one'], ['src/a.ts']]);
	assert.equal(row.evidence, 'needs a second look', 'the new evidence replaces the old');
	assert.equal(state().tasks.find((entry) => entry.id === '1-1')?.archived, undefined);
});
