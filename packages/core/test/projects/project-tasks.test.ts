// A project's own tasks share its folder with the project store: plan.json and state.json beside project.json, task history lines beside the
// project's own records in history.jsonl. The store has to keep reading its own records, and keep deleting and restoring, with those lines there.
// plan.ts --project runs in e2e/projects/project-tasks-cli.test.ts.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject, deleteProject, plansOfProject, readProjectHistory, restoreProject } from '@agent-planner/core/storage/projects.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-tasks-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const NOW = new Date('2026-11-23T10:00:00Z');

// The lines plan.ts --project appends (appendHistory with the plan field naming the project), plus hostile ones a hand edit could leave.
const TASK_LINES = [
	{ at: NOW.toISOString(), plan: 'project:apd', op: 'task.add', id: 't1', phase: 'Work', title: 'First', session: 'sess-1', trace: 'tr_abcdefgh1' },
	{ at: NOW.toISOString(), plan: 'project:apd', id: 't1', from: 'pending', to: 'running', evidence: 'go', session: 'sess-1', trace: 'tr_abcdefgh1' },
	{ at: NOW.toISOString(), plan: 'project:apd', op: 'task.edit', id: 't1', fields: ['title'], change: 7 },
];

function projectWithTaskHistory(): string {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER, now: NOW });
	addPlans(base, 'apd', ['alpha'], CALLER);
	const history = path.join(projectDir(base, 'apd'), 'history.jsonl');
	appendFileSync(history, `${TASK_LINES.map((line) => JSON.stringify(line)).join('\n')}\n[1,2]\nnot json\n`);
	return base;
}

describe('a project folder that holds tasks', () => {
	test('readProjectHistory returns only the project\'s own records, whatever task lines sit among them', () => {
		const base = projectWithTaskHistory();
		assert.deepEqual(readProjectHistory(projectDir(base, 'apd')).map((record) => record.change), ['create', 'add']);
	});

	test('delete and restore carry the folder, its tasks and its history, and still find the plans to put back', () => {
		const base = projectWithTaskHistory();
		writeFileSync(path.join(projectDir(base, 'apd'), 'plan.json'), JSON.stringify({ tasks: [{ id: 't1', status: 'pending', title: 'First', phase: 'Work' }] }));
		const { movedTo } = deleteProject(base, 'apd', CALLER, NOW);
		assert.ok(existsSync(path.join(movedTo, 'plan.json')), 'the tasks go to the deleted folder with the project');
		const restored = restoreProject(base, path.basename(movedTo), CALLER);
		assert.deepEqual([restored.id, restored.plans], ['apd', ['alpha']]);
		assert.deepEqual(plansOfProject(base, 'apd'), ['alpha']);
		assert.ok(existsSync(path.join(projectDir(base, 'apd'), 'plan.json')));
	});
});
