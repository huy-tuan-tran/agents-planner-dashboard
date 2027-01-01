// What the Task board and the task dialog show (apps/web/ui/task-board/task-board-view.ts): the board and its drafts, the status pills and
// their jumps, the phase groups and rows, the comments that belong to no task, and the detail of one task.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import type { ListedDoc, Task } from '../../ui/lib/types.ts';
import { commentsByTask, dialogTitle, draftRow, nextJump, phaseGroups, splitTasks, statusText, taskDetail, taskPills, taskRow } from '../../ui/task-board/task-board-view.ts';
import type { BoardLabels, JumpMark } from '../../ui/task-board/task-board-view.ts';

const labels: BoardLabels = { status: { done: 'Done', running: 'Running', pending: 'Pending', blocked: 'Blocked', 'waiting-user': 'Waiting on you', draft: 'Draft' }, phaseOrder: ['Phase 0', 'Phase 1', 'Phase 2'] };
const task = (id: string, fields: Partial<Task> = {}): Task => ({ id, phase: 'Phase 1', title: `Task ${id}`, status: 'pending', ...fields });
const comment = (id: string, doc: string): Comment => ({ id, doc }) as unknown as Comment;

describe('the board and its drafts', () => {
	test('a rejected improvement task has a Rejected pill in the draft look, until it is done', () => {
		const rejected = taskRow(task('imp-1', { status: 'waiting-user', kind: 'improvement', improvementState: 'rejected' }), labels);
		assert.deepEqual([rejected.status, rejected.pillText], ['draft', 'Rejected']);
		assert.equal(taskRow(task('imp-1', { status: 'waiting-user', improvementState: 'waiting' }), labels).status, 'waiting-user');
		assert.equal(taskRow(task('imp-1', { status: 'done', improvementState: 'rejected' }), labels).status, 'done');
	});

	test('drafts leave the board, and each list keeps the order the snapshot gave', () => {
		const split = splitTasks([task('a'), task('d1', { status: 'draft' }), task('b', { status: 'done' }), task('d2', { status: 'draft' })]);
		assert.deepEqual(split.board.map((entry) => entry.id), ['a', 'b']);
		assert.deepEqual(split.drafts.map((entry) => entry.id), ['d1', 'd2']);
	});

	test('a status is its label, else itself, else Unknown; only the labels\' own keys are labels', () => {
		assert.equal(statusText(labels, 'running'), 'Running');
		assert.equal(statusText(labels, 'weird'), 'weird');
		assert.equal(statusText(labels, undefined), 'Unknown');
		assert.equal(statusText(labels, 'constructor'), 'constructor');
		assert.equal(statusText(labels, '__proto__'), '__proto__');
	});
});

describe('status pills', () => {
	const board = [task('a', { status: 'running' }), task('b', { status: 'running' }), task('c', { status: 'pending' }), task('d', { status: 'done' }), task('e', { status: 'ready' as Task['status'] })];

	test('one pill per status that still has work, in running, waiting, blocked, pending order; done and ready are not pills', () => {
		const pills = taskPills([...board, task('f', { status: 'waiting-user' })], labels);
		assert.deepEqual(pills.map((pill) => [pill.status, pill.count, pill.text]), [['running', 2, 'Running 2'], ['waiting-user', 1, 'Waiting on you 1'], ['pending', 1, 'Pending 1']]);
		assert.equal(pills[0]?.title, '2 Running tasks: click to jump to one (click again for the next)');
		assert.equal(pills[2]?.title, '1 Pending task: click to jump to one (click again for the next)');
		assert.deepEqual(taskPills([task('d', { status: 'done' })], labels), []);
	});

	test('a clicked pill says which task it showed, until the count changes', () => {
		const jumped: Record<string, JumpMark | undefined> = { running: { cursor: 1, total: 2 }, pending: { cursor: 0, total: 5 } };
		const pills = taskPills(board, labels, jumped);
		assert.equal(pills[0]?.title, '2 of 2 Running: click for the next');
		assert.match(pills[1]?.title ?? '', /^1 Pending task: click to jump/);
		assert.equal(taskPills(board, labels, { constructor: { cursor: 0, total: 1 } }).length, 2, 'a status is only looked up as an own key');
	});

	test('a jump goes to the next task of the status and wraps round; no task, no jump', () => {
		assert.equal(nextJump(undefined, 3), 0);
		assert.equal(nextJump(0, 3), 1);
		assert.equal(nextJump(2, 3), 0);
		assert.equal(nextJump(4, 1), 0);
		assert.equal(nextJump(undefined, 0), null);
	});
});

describe('phase groups and rows', () => {
	test('a phase with open work lists its open tasks and folds its done tasks into one "N done" line; an all-done phase has no inner fold', () => {
		const groups = phaseGroups([
			...Array.from({ length: 42 }, (_, index) => task(`d${index}`, { phase: 'Follow-ups', status: 'done', order: index })),
			task('p', { phase: 'Follow-ups', status: 'pending', order: 99 }),
			task('x', { phase: 'Docs', status: 'done', order: 1 }),
			task('y', { phase: 'Open only', status: 'pending', order: 1 }),
		], labels);
		const followUps = groups.find((group) => group.phase === 'Follow-ups');
		assert.deepEqual(followUps?.openRows.map((row) => row.id), ['p']);
		assert.equal(followUps?.doneRows.length, 42);
		assert.equal(followUps?.doneFold, '42 done');
		assert.equal(followUps?.rows.length, 43, 'rows still holds every task');
		const docs = groups.find((group) => group.phase === 'Docs');
		assert.deepEqual([docs?.folded, docs?.doneFold, docs?.doneRows.length], [true, null, 0]);
		const openOnly = groups.find((group) => group.phase === 'Open only');
		assert.deepEqual([openOnly?.doneFold, openOnly?.openRows.length], [null, 1], 'no done task, no fold line');
	});

	test('known phases in their order, the rest by name, a task with none in Unphased; the titles count done only with several phases', () => {
		const groups = phaseGroups([task('a', { phase: 'Zeta', order: 1 }), task('b', { phase: 'Phase 2', status: 'done', order: 2 }), task('c', { phase: undefined, order: 3 }), task('d', { phase: 'Phase 2', order: 1 }), task('e', { phase: 'Alpha', order: 1 })], labels);
		assert.deepEqual(groups.map((group) => group.title), ['Phase 2 (1/2 done)', 'Alpha (0/1 done)', 'Unphased (0/1 done)', 'Zeta (0/1 done)']);
		assert.deepEqual(groups[0]?.rows.map((row) => row.id), ['d', 'b'], 'tasks by order');
		const single = phaseGroups([task('a'), task('b', { status: 'done' })], labels);
		assert.deepEqual(single.map((group) => group.title), ['Phase 1']);
	});

	test('open work first: groups with running or waiting tasks, then groups with other open tasks, then done groups; in a group, running and waiting rows first', () => {
		const groups = phaseGroups([
			task('a', { phase: 'Phase 0', status: 'done', order: 1 }),
			task('b', { phase: 'Phase 1', status: 'pending', order: 1 }),
			task('c', { phase: 'Phase 2', status: 'done', order: 1 }),
			task('d', { phase: 'Phase 2', status: 'pending', order: 2 }),
			task('e', { phase: 'Phase 2', status: 'blocked', order: 3 }),
			task('f', { phase: 'Phase 2', status: 'running', order: 4 }),
			task('g', { phase: 'Phase 2', status: 'needs-rerun' as Task['status'], order: 5 }),
			task('h', { phase: 'Zeta', status: 'waiting-user', order: 1 }),
		], labels);
		assert.deepEqual(groups.map((group) => group.phase), ['Phase 2', 'Zeta', 'Phase 1', 'Phase 0'], 'known order kept inside each rank');
		assert.deepEqual(groups[0]?.rows.map((row) => row.id), ['e', 'f', 'g', 'c', 'd'], 'running and waiting rows first, each part by order');
		assert.deepEqual(groups.map((group) => group.folded), [false, false, false, true]);
	});

	test('a group whose tasks are all done is folded to one line with its count, also on a board of one phase', () => {
		const docs = Array.from({ length: 6 }, (_, index) => task(`d${index}`, { phase: 'Docs', status: 'done', order: index }));
		const groups = phaseGroups([...docs, ...Array.from({ length: 46 }, (_, index) => task(`t${index}`, { phase: 'Build', status: index < 40 ? 'done' : 'pending', order: index })), task('r', { phase: 'Build', status: 'running', order: 99 })], labels);
		assert.equal(groups.reduce((sum, group) => sum + group.rows.length, 0), 53);
		assert.deepEqual(groups.map((group) => [group.title, group.folded]), [['Build (40/47 done)', false], ['Docs (6/6 done)', true]], 'a plan of many tasks opens on its open work');
		assert.equal(groups[0]?.rows[0]?.id, 'r');
		assert.deepEqual(phaseGroups([task('a', { status: 'done' }), task('b', { status: 'done' })], labels).map((group) => [group.title, group.folded]), [['Phase 1 (2/2 done)', true]]);
		const approved = phaseGroups([task('i', { status: 'waiting-user', improvementState: 'approved' })], labels);
		assert.deepEqual([approved[0]?.folded, approved[0]?.rows[0]?.status], [false, 'pending'], 'an approved ticket is open work, shown as pending');
	});

	test('a row says who works on the task, its sub plan, when it changed and where its comments go', () => {
		const row = taskRow(task('5-1', { owner: 'MAIN', agent: 'abcdef1234567890', agent_kind: 'peer', note: 'n', updatedAt: '2026-01-02T03:04:00.000Z', subplan: { id: 'sub-1', title: 'Sub "one"', status: 'active', done: 4, total: 9 } as Task['subplan'] }), labels);
		assert.equal(row.title, 'Task 5-1');
		assert.equal(row.ariaLabel, 'Open task Task 5-1');
		assert.equal(row.status, 'pending');
		assert.equal(row.pillText, 'Pending');
		assert.equal(row.owner, 'MAIN');
		assert.deepEqual(row.worker, { text: 'peer abcdef12', title: 'A peer session works on this task' });
		assert.deepEqual(row.subplan, { href: '/plan/sub-1', title: 'Open the sub plan "Sub "one""', text: 'sub plan 4/9' });
		assert.notEqual(row.updated, '');
		assert.deepEqual([row.target, row.key, row.quote], ['state:tasks:5-1', 'task:5-1', 'Task 5-1']);
	});

	test('a task without a title shows its id, one with a status the page does not know shows it as it is', () => {
		const row = taskRow(task('x', { title: undefined, status: 'weird' as Task['status'] }), labels);
		assert.deepEqual([row.title, row.ariaLabel, row.pillText, row.quote], ['x', 'Open task x', 'weird', 'x']);
		assert.equal(taskRow(task('y', { status: '' as Task['status'] }), labels).status, 'pending');
		assert.equal(draftRow(task('d', { title: 'Idea' })).ariaLabel, 'Open draft task Idea');
	});
});

describe('comments', () => {
	test('each board task has its own comments, and the ones that belong to none (removed task, a draft) are the orphans', () => {
		const board = [task('a'), task('b')];
		const { byTask, orphans } = commentsByTask([comment('1', 'state:tasks:a'), comment('2', 'state:tasks:gone'), comment('3', 'state:tasks:a'), comment('4', 'state:tasks:d1')], board);
		assert.deepEqual(byTask.get('a')?.map((entry) => entry.id), ['1', '3']);
		assert.deepEqual(byTask.get('b'), []);
		assert.deepEqual(orphans.map((entry) => entry.id), ['2', '4']);
	});

	test('the dialog is titled by the task, else by what the button quoted, else its target', () => {
		const info = { quote: 'Quoted', target: 'state:tasks:a' };
		assert.equal(dialogTitle(task('a'), info), 'Task a');
		assert.equal(dialogTitle(undefined, info), 'Quoted');
		assert.equal(dialogTitle(undefined, { quote: '', target: 'state:tasks:a' }), 'state:tasks:a');
	});
});

describe('a task\'s detail', () => {
	const doc = (fields: Partial<ListedDoc>): ListedDoc => ({ name: 'd.md', title: 'Doc', kind: 'report', target: 'task', task: 'alpha:5-2', ...fields }) as unknown as ListedDoc;
	const context = { planId: 'alpha', docs: [doc({ name: 'mine.md', title: 'Mine' }), doc({ name: 'other.md', task: 'alpha:5-3' }), doc({ name: 'g.md', target: 'global', title: 'Global' })], docKey: (entry: ListedDoc) => (entry.target === 'global' ? `global:${entry.name}` : entry.name) };
	const tasks = [task('5-1', { title: 'First' }), task('5-2', { dependsOn: ['5-1', 'ghost'], gates: ['tests'], paths: ['src/a.ts'], spec: 'spec.md', outcome: 'o', evidence: 'e', note: 'n', verified: true, owner: 'MAIN' }), task('5-3', { dependsOn: ['5-2'], title: undefined })];

	test('it carries the facts, the text, the gates, the paths and the spec', () => {
		const detail = taskDetail(tasks[1] as Task, tasks, labels, context);
		assert.deepEqual([detail.status, detail.statusText, detail.id], ['pending', 'Pending', '5-2']);
		assert.equal(detail.facts, 'Phase 1 · MAIN · verified by the coordinator');
		assert.deepEqual([detail.note, detail.outcome, detail.evidence, detail.gates, detail.paths, detail.spec], ['n', 'o', 'e', ['tests'], ['src/a.ts'], 'spec.md']);
		assert.equal(detail.subplan, null);
	});

	test('a dependency that is a task links to it, any other id stays plain; the tasks that depend on it are listed', () => {
		const detail = taskDetail(tasks[1] as Task, tasks, labels, context);
		assert.deepEqual(detail.dependsOn, [{ id: '5-1', label: '5-1: First' }, { id: 'ghost', label: null }]);
		assert.deepEqual(detail.requiredBy, [{ id: '5-3', label: '5-3: 5-3' }]);
	});

	test('only the docs that follow this task of this plan are listed, each linking to its detail page', () => {
		assert.deepEqual(taskDetail(tasks[1] as Task, tasks, labels, context).docs, [{ href: '#docs/mine.md', text: 'Mine (report)' }]);
		assert.deepEqual(taskDetail(tasks[1] as Task, tasks, labels, { ...context, planId: 'beta' }).docs, []);
	});

	test('a sub plan says whether it ended with a task or was kept open', () => {
		const sub = (fields: object) => task('s', { subplan: { id: 'sub', title: 'Sub', status: 'active', done: 1, total: 2, ...fields } as Task['subplan'] });
		assert.equal(taskDetail(sub({}), [], labels, context).subplan?.after, ' sub plan 1/2');
		assert.equal(taskDetail(sub({ closedBy: { task: 'p-1' } }), [], labels, context).subplan?.after, ' sub plan closed 1/2 (ended with p-1)');
		assert.equal(taskDetail(sub({ keptBy: { task: 'p-1' } }), [], labels, context).subplan?.after, ' sub plan 1/2 (kept open on purpose)');
		assert.equal(taskDetail(sub({}), [], labels, context).subplan?.href, '/plan/sub');
	});
});

test('an improvement task shows from its ticket: Approved and Rejected rows, dialogs and header pills never say Waiting on you', async () => {
	const { improvementLook, taskPills, taskRow } = await import('../../ui/task-board/task-board-view.ts');
	const labels = { status: { 'waiting-user': 'Waiting on you', pending: 'Pending', draft: 'Draft' }, phaseOrder: [] };
	const approved = { id: 'imp-1', status: 'waiting-user', improvementState: 'approved' } as const;
	const rejected = { id: 'imp-2', status: 'waiting-user', improvementState: 'rejected' } as const;
	const waiting = { id: 'imp-3', status: 'waiting-user', improvementState: 'waiting' } as const;
	assert.deepEqual(improvementLook(approved), { status: 'pending', text: 'Approved' });
	assert.deepEqual(improvementLook(rejected), { status: 'draft', text: 'Rejected' });
	assert.equal(improvementLook(waiting), null);
	assert.equal(taskRow(approved as never, labels as never).pillText, 'Approved');
	const pills = taskPills([approved, rejected, waiting] as never, labels as never);
	assert.equal(pills.find((pill) => pill.status === 'waiting-user')?.count, 1, 'only the undecided one waits on the user');
});
