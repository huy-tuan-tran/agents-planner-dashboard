// `archive.ts` (specs/core/archive.md): status and run --dry-run change nothing, run needs a trace and writes one line per scope that moved, a second run moves
// nothing, list reads the months, and restore brings a task back. Run as a subprocess against a throwaway data folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, test } from 'bun:test';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';

const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli');
const root = mkdtempSync(path.join(tmpdir(), 'archive-cli-'));
const data = path.join(root, 'data');
const planDir = path.join(data, 'plans', 'tera');
afterAll(() => rmSync(root, { recursive: true, force: true }));

const task = (id: string, updatedAt: string): ManifestTask => ({ id, wave: null, phase: 'P1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: [], acceptance_gates: ['gate'], status: 'done', outcome: `outcome of ${id}`, evidence: 'e', verified_by_coordinator: false, updatedAt }) as ManifestTask;
const archiveTs = (...args: string[]) => spawnSync(process.execPath, [path.join(cliDir, 'archive.ts'), ...args], { env: { ...process.env, AGENT_PLANNER_DATA: data, DASHBOARD_REPO_ROOT: root, DASHBOARD_HOOK_STATE_DIR: path.join(root, 'hooks'), CLAUDE_CODE_SESSION_ID: 'test-session' }, encoding: 'utf8' });
const planJson = (): string => readFileSync(path.join(planDir, 'plan.json'), 'utf8');

beforeAll(() => {
	for (const dir of ['pending', 'pickup', 'done']) mkdirSync(path.join(planDir, dir), { recursive: true });
	const rows = [task('1-1', '2026-09-10T10:00:00.000Z'), task('1-2', '2026-12-20T10:00:00.000Z')];
	writeFileSync(path.join(planDir, 'plan.json'), JSON.stringify({ tasks: rows }, null, 2));
	writeFileSync(path.join(planDir, 'state.json'), JSON.stringify({ meta: {}, tasks: rows.map((row) => ({ id: row.id, title: row.title, status: 'done', note: row.outcome, updatedAt: row.updatedAt })), findings: [], log: [] }));
});

test('status and a dry run say what would move, per kind and month, and change nothing', () => {
	const before = planJson();
	const status = archiveTs('status');
	assert.equal(status.status, 0, status.stderr);
	assert.match(status.stdout, /last activity 2026-12-20, everything from 2026-11-20 on stays live; would move 1/);
	assert.match(status.stdout, /2026-09 {2}task: 1/);
	assert.match(status.stdout, /1 item\(s\) would move/);
	assert.match(archiveTs('run', '--dry-run').stdout, /dry run: nothing was moved \(1 would be\)/);
	assert.equal(planJson(), before);
});

test('a real run needs a trace; with one it moves the task, writes a trace line, and a second run moves nothing', () => {
	assert.equal(archiveTs('run').status, 2, 'no --trace: refused before anything is written');
	const run = archiveTs('run', '--trace', 'new');
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /archived 1 item\(s\)/);
	assert.match(readFileSync(path.join(planDir, 'trace.jsonl'), 'utf8'), /"action":"archive.run"/);
	assert.equal(JSON.parse(planJson()).tasks[0].archived, '2026-09');
	const again = archiveTs('run', '--trace', 'new');
	assert.match(again.stdout, /nothing to move/);
	assert.match(again.stdout, /archived 0 item\(s\)/);
});

test('list reads the months and restore gives the task its full row back (a trace line, then nothing left to restore)', () => {
	assert.match(archiveTs('list').stdout, /2026-09 {2}task {2}tera {2}1-1/);
	assert.match(archiveTs('list', '--month', '2026-10').stdout, /0 archived item\(s\) in 2026-10/);
	assert.equal(archiveTs('list', '--month', 'soon').status, 2);
	assert.equal(archiveTs('restore', '1-1').status, 2, 'no --trace: refused');
	const back = archiveTs('restore', '1-1', '--trace', 'new');
	assert.equal(back.status, 0, back.stderr);
	assert.match(back.stdout, /restored task 1-1/);
	const row = JSON.parse(planJson()).tasks[0];
	assert.deepEqual([row.archived, row.outcome, row.acceptance_gates], [undefined, 'outcome of 1-1', ['gate']]);
	assert.match(readFileSync(path.join(planDir, 'trace.jsonl'), 'utf8'), /"action":"archive.restore"/);
	assert.notEqual(archiveTs('restore', '1-1', '--trace', 'new').status, 0);
});
