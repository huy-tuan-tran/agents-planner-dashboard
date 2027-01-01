// waitingTaskLine names every task still waiting-user on a closing item: the one its task: field links, and the ones the history shows set
// waiting-user under the item's trace (a task a session set waiting without linking the item).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { waitingTaskLine } from '../../src/task-link.ts';

const root = mkdtempSync(path.join(tmpdir(), 'dashboard-task-link-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const task = (id: string, status: string) => ({ id, phase: 'P', title: id, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status, outcome: '', evidence: '' });
const planWith = (name: string, tasks: Record<string, string>, history: object[], meta?: object): string => {
	const dir = path.join(root, name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: Object.entries(tasks).map(([id, status]) => task(id, status)) }));
	writeFileSync(path.join(dir, 'history.jsonl'), `${history.map((record) => JSON.stringify(record)).join('\n')}\n{half a line`);
	if (meta) writeFileSync(path.join(dir, 'plan-meta.json'), JSON.stringify(meta));
	return dir;
};
const taskLine = (id: string) => `task ${id} is still waiting-user on this item: move it with`;
const lines = (text: string) => (text ? text.split('\n') : []);

test('a task set waiting-user under the trace is named though the item links no task, in both history record shapes, once each', () => {
	const planDir = planWith(
		'a',
		{ 't-1': 'waiting-user', 't-2': 'waiting-user', 't-3': 'done', 't-4': 'waiting-user' },
		[
			{ id: 't-1', from: 'in_progress', to: 'waiting-user', trace: 'tr_a' },
			{ op: 'task.edit', id: 't-2', from: 'in_progress', to: 'waiting-user', trace: 'tr_a' },
			{ id: 't-1', from: 'waiting-user', to: 'waiting-user', trace: 'tr_a' },
			{ id: 't-3', from: 'in_progress', to: 'waiting-user', trace: 'tr_a' },
			{ id: 't-4', from: 'in_progress', to: 'waiting-user', trace: 'tr_other' },
		],
	);
	const out = lines(waitingTaskLine({ item: { task: '' }, planDir, planId: 'alpha', trace: 'tr_a' }));
	assert.equal(out.length, 2, out.join('\n'));
	assert.ok(out[0]?.startsWith(taskLine('t-1')) && out[0].endsWith('--trace tr_a'));
	assert.ok(out[1]?.startsWith(taskLine('t-2')));
});

test('a task both linked and set under the trace is named once; a linked task needs no history', () => {
	const planDir = planWith('b', { 't-1': 'waiting-user', 't-9': 'waiting-user' }, [{ id: 't-1', to: 'waiting-user', trace: 'tr_b' }]);
	assert.equal(lines(waitingTaskLine({ item: { task: 'alpha:t-1' }, planDir, planId: 'alpha', trace: 'tr_b' })).length, 1);
	assert.equal(lines(waitingTaskLine({ item: { task: 't-9' }, planDir, planId: 'alpha', trace: 'tr_none' })).length, 1);
});

test('nothing is named without a history file, or when no task is waiting', () => {
	const planDir = path.join(root, 'c');
	mkdirSync(planDir);
	writeFileSync(path.join(planDir, 'plan.json'), JSON.stringify({ tasks: [task('t-1', 'done')] }));
	assert.equal(waitingTaskLine({ item: { task: '' }, planDir, planId: 'alpha', trace: 'tr_c' }), '');
	const moved = planWith('d', { 't-1': 'done' }, [{ id: 't-1', to: 'waiting-user', trace: 'tr_d' }]);
	assert.equal(waitingTaskLine({ item: { task: 't-1' }, planDir: moved, planId: 'alpha', trace: 'tr_d' }), '');
});

test('a plan-meta historyFile, relative to the project root, names where the history is', () => {
	const planDir = planWith('e', { 't-1': 'waiting-user' }, [], { historyFile: 'elsewhere/history.jsonl' });
	mkdirSync(path.join(root, 'elsewhere'));
	writeFileSync(path.join(root, 'elsewhere', 'history.jsonl'), `${JSON.stringify({ id: 't-1', to: 'waiting-user', trace: 'tr_e' })}\n`);
	const previous = process.env.DASHBOARD_REPO_ROOT;
	process.env.DASHBOARD_REPO_ROOT = root;
	try {
		assert.ok(waitingTaskLine({ item: { task: '' }, planDir, planId: 'alpha', trace: 'tr_e' }).startsWith(taskLine('t-1')));
	} finally {
		if (previous === undefined) delete process.env.DASHBOARD_REPO_ROOT;
		else process.env.DASHBOARD_REPO_ROOT = previous;
	}
});
