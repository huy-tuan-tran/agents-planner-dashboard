// A `waiting-user` task needs a live card that backs it (domain/waiting-cards.ts); the rule `plan.ts drift`, the hooks and the closing hint share.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { loadDrift, loadProjectDrift } from '@agent-planner/core/domain/plan-drift.ts';
import { type WaitingTask, cardBacks, findUnbackedWaiting, unbackedWaitingTasks } from '@agent-planner/core/domain/waiting-cards.ts';
import { type LiveCard, liveCardsOf } from '@agent-planner/core/storage/live-cards.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';

const waiting = (id: string, extra: Partial<WaitingTask> = {}): WaitingTask => ({ id, status: 'waiting-user', ...extra });
const card = (id: string, task = '', improves: string[] = []) => ({ id, task, improves });
const ids = (tasks: readonly WaitingTask[]) => tasks.map((task) => task.id);

describe('which card backs a waiting task', () => {
	test('a card backs the task it names with --task, as <task> or <plan>:<task>', () => {
		assert.deepEqual(ids(unbackedWaitingTasks({ tasks: [waiting('a-1'), waiting('a-2'), waiting('a-3')], cards: [card('c1', 'a-1'), card('c2', 'alpha:a-2')], scope: 'alpha' })), ['a-3']);
		assert.equal(cardBacks(card('c3', 'beta:a-1'), waiting('a-1'), 'alpha'), false, 'another plan\'s task of the same id is not this task');
	});

	test('a task whose note names the card id is backed: outcome, evidence or the board note', () => {
		for (const field of ['outcome', 'evidence', 'note'] as const) {
			assert.deepEqual(unbackedWaitingTasks({ tasks: [waiting('a-1', { [field]: 'asked in question 20261202-question-cleanup' })], cards: [card('20261202-question-cleanup')], scope: 'alpha' }), [], field);
		}
		assert.deepEqual(ids(unbackedWaitingTasks({ tasks: [waiting('a-1', { note: 'asked in 20261202-question-other' })], cards: [card('20261202-question-cleanup')], scope: 'alpha' })), ['a-1']);
	});

	test('a ticket backs the improvement tasks it asks about, and a verify task is backed by its question', () => {
		assert.deepEqual(unbackedWaitingTasks({ tasks: [waiting('imp-41'), waiting('imp-42')], cards: [card('t1', '', ['imp-41', 'imp-42'])], scope: 'project:apd' }), []);
		const verifyTask = waiting('v-1', { verify: { question: 'q-9' } as WaitingTask['verify'] });
		assert.deepEqual(unbackedWaitingTasks({ tasks: [verifyTask], cards: [card('q-9')], scope: 'alpha' }), []);
	});

	test('only waiting-user tasks count, and a task the user owns is left alone', () => {
		assert.deepEqual(unbackedWaitingTasks({ tasks: [{ id: 'a-1', status: 'running' }, { id: 'a-2', status: 'done' }, waiting('a-3', { owner: 'user' })], cards: [], scope: 'alpha' }), []);
	});

	test('a finding names the task and prints the fix commands', () => {
		const [finding] = findUnbackedWaiting({ tasks: [waiting('a-1')], cards: [], scope: 'alpha', cmd: 'plan.ts --plan alpha', pendingCmd: 'pending.ts --plan alpha' });
		assert.equal(finding?.kind, 'waiting-no-card');
		assert.equal(finding?.task, 'a-1');
		assert.match(finding?.fix ?? '', /plan\.ts --plan alpha finish a-1 '<evidence>'/);
		assert.match(finding?.fix ?? '', /plan\.ts --plan alpha set a-1 pending/);
		assert.match(finding?.fix ?? '', /pending\.ts --plan alpha add question .* --task a-1/);
	});

	test('records of an older shape (no note, no task, no improves, a task row of only id and status) never throw', () => {
		const oldTask = { id: 'a-1', status: 'waiting-user' } as WaitingTask;
		const oldCard = { id: 'c1' } as unknown as LiveCard;
		assert.equal(cardBacks(oldCard, oldTask, 'alpha'), false);
		assert.deepEqual(ids(unbackedWaitingTasks({ tasks: [oldTask, { id: 'a-2', status: 'waiting-user', outcome: 7 as unknown as string }], cards: [oldCard], scope: 'alpha' })), ['a-1', 'a-2']);
	});
});

describe('reading the live cards and the drift of a plan and a project', () => {
	const base = mkdtempSync(path.join(tmpdir(), 'dashboard-waiting-cards-'));
	afterAll(() => rmSync(base, { recursive: true, force: true }));
	const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
	const cardFile = (dir: string, folder: string, id: string, fields: string) => {
		mkdirSync(path.join(dir, folder), { recursive: true });
		writeFileSync(path.join(dir, folder, `${id}.md`), `---\nkind: question\ntitle: A question\ncreated: 2026-12-17T01:00:00.000Z\n${fields}---\n\nbody\n`);
	};
	const board = (dir: string, tasks: object[]) => writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks }));

	test('liveCardsOf reads pending and pickup, skips archived cards, and reads an old card with no task field', () => {
		const dir = path.join(base, 'cards');
		cardFile(dir, 'pending', '20261217-question-a', 'task: a-1\n');
		cardFile(dir, 'pickup', '20261217-question-b', '');
		cardFile(dir, 'done', '20261217-question-c', 'task: a-3\n');
		writeFileSync(path.join(dir, 'pending', 'notes.txt'), 'not a card');
		assert.deepEqual(liveCardsOf(dir).map((live) => [live.id, live.task]), [['20261217-question-a', 'a-1'], ['20261217-question-b', '']]);
		assert.deepEqual(liveCardsOf(path.join(base, 'no-such-folder')), []);
	});

	test('loadDrift flags a waiting task with no card, and not one a pending card backs', () => {
		const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
		board(dir, [{ id: 'a-1', status: 'waiting-user' }, { id: 'a-2', status: 'waiting-user' }]);
		cardFile(dir, 'pending', '20261217-question-a', 'task: a-2\n');
		const findings = loadDrift({ planId: 'alpha', planDir: dir, base, stateDir: path.join(base, '.runtime') });
		assert.deepEqual(findings.map((finding) => `${finding.kind}:${finding.task}`), ['waiting-no-card:a-1']);
	});

	test('loadProjectDrift covers the project\'s own tasks and the plans in it', () => {
		createProject(base, { id: 'apd', title: 'Apd', ...CALLER });
		createPlan(base, { id: 'beta', title: 'Beta' });
		addPlans(base, 'apd', ['beta'], CALLER);
		const own = projectDir(base, 'apd');
		board(own, [{ id: 'p-1', status: 'waiting-user' }, { id: 'p-2', status: 'waiting-user' }]);
		cardFile(own, 'pending', '20261217-question-p', 'task: p-2\n');
		board(createPlan(base, { id: 'gamma', title: 'Gamma' }), [{ id: 'g-1', status: 'waiting-user' }]);
		board(path.join(base, 'plans', 'beta'), [{ id: 'b-1', status: 'waiting-user' }]);
		const lines = loadProjectDrift({ projectId: 'apd', base, stateDir: path.join(base, '.runtime') }).map((finding) => `${finding.task}: ${finding.text.split(':')[0]}`);
		assert.deepEqual(lines, ['p-1: project apd', 'b-1: plan beta'], 'gamma is in no project');
	});
});
