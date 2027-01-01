// A `waiting-user` task that no live card backs is drift: `plan.ts drift` (a plan, and a project with --project), the card commands that name the
// task they leave waiting, and the reminder and Stop hooks. The rule itself: packages/core/test/board/waiting-cards.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { captured } from '@agent-planner/test-support/values.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const appsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-waiting-drift-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const taskRow = (id: string, status: string, extra: object = {}) => ({ id, phase: 'P', title: `Task ${id}`, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status, outcome: '', evidence: '', ...extra });

function world(name: string) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	const stateDir = path.join(base, '.runtime');
	mkdirSync(stateDir, { recursive: true });
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: stateDir, AGENT_PLANNER_PROJECT: base, CLAUDE_CODE_SESSION_ID: 'sess-1' };
	const cli = (name: string, args: string[]) => spawnSync(process.execPath, [path.join(appsDir, 'cli', `${name}.ts`), ...args], { encoding: 'utf8', env });
	const hook = (name: string, input: unknown) => spawnSync(process.execPath, [path.join(appsDir, 'hooks', `${name}.ts`)], { input: JSON.stringify(input), encoding: 'utf8', env });
	const board = (dir: string, tasks: object[]) => writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks }));
	return { base, stateDir, cli, hook, board };
}

describe('plan.ts drift and a waiting-user task', () => {
	test('a waiting task with no card exits 1 with the fixes; a card with --task makes it exit 0 again', () => {
		const w = world('plan');
		const dir = createPlan(w.base, { id: 'alpha', title: 'Alpha' });
		w.board(dir, [taskRow('t-1', 'waiting-user'), taskRow('t-2', 'running', { updatedAt: new Date().toISOString() })]);
		const drift = w.cli('plan', ['--plan', 'alpha', 'drift']);
		assert.equal(drift.status, 1, drift.stdout);
		assert.match(drift.stdout, /task t-1 is "waiting-user" but no live card backs it/);
		assert.match(drift.stdout, /fix: bun ".*plan\.ts" --plan alpha finish t-1 '<evidence>'/);
		assert.match(drift.stdout, /pending\.ts" --plan alpha add question .* --task t-1/);
		const added = w.cli('pending', ['--plan', 'alpha', 'add', 'question', 'Which way?', '--body', QUESTION_BODY, '--task', 't-1', '--trace', 'new']);
		assert.equal(added.status, 0, added.stderr);
		const clean = w.cli('plan', ['--plan', 'alpha', 'drift']);
		assert.equal(clean.status, 0, clean.stdout);
		assert.match(clean.stdout, /Board drift: none/);
	});

	test('drift --project covers the project\'s own tasks and every plan in it', () => {
		const w = world('project');
		createProject(w.base, { id: 'apd', title: 'Apd', ...CALLER });
		w.board(projectDir(w.base, 'apd'), [taskRow('p-1', 'waiting-user'), taskRow('p-2', 'pending')]);
		const dir = createPlan(w.base, { id: 'beta', title: 'Beta' });
		addPlans(w.base, 'apd', ['beta'], CALLER);
		w.board(dir, [taskRow('b-1', 'waiting-user')]);
		const drift = w.cli('plan', ['--project', 'apd', 'drift']);
		assert.equal(drift.status, 1, drift.stderr + drift.stdout);
		assert.match(drift.stdout, /project apd: task p-1 is "waiting-user"/);
		assert.match(drift.stdout, /plan beta: task b-1 is "waiting-user"/);
		assert.match(drift.stdout, /fix: bun ".*plan\.ts" --project apd finish p-1/);
		assert.match(drift.stdout, /fix: bun ".*plan\.ts" --plan beta finish b-1/);
		assert.equal(w.cli('plan', ['--project', 'apd', 'finish', 'p-1', 'answered in chat', '--trace', 'new']).status, 0);
		assert.equal(w.cli('plan', ['--plan', 'beta', 'finish', 'b-1', 'answered in chat', '--trace', 'new']).status, 0);
		const clean = w.cli('plan', ['--project', 'apd', 'drift']);
		assert.equal(clean.status, 0, clean.stdout);
	});
});

describe('closing a card that backed a waiting task', () => {
	test('withdraw names the task and the plan.ts command; a task another live card backs is not named', () => {
		const w = world('withdraw');
		const dir = createPlan(w.base, { id: 'alpha', title: 'Alpha' });
		w.board(dir, [taskRow('t-1', 'waiting-user'), taskRow('t-2', 'waiting-user')]);
		const add = (title: string, task: string) => captured(/added (\S+)/, w.cli('pending', ['--plan', 'alpha', 'add', 'question', title, '--body', QUESTION_BODY, '--task', task, '--trace', 'new']).stdout);
		const first = add('First?', 't-1');
		add('Second?', 't-2');
		add('Second again?', 't-2');
		const withdrawn = w.cli('pending', ['--plan', 'alpha', 'withdraw', first, '--reason', 'settled in chat']);
		assert.equal(withdrawn.status, 0, withdrawn.stderr);
		assert.match(withdrawn.stdout, /task t-1 is still waiting-user on this item: move it with bun ".*plan\.ts" --plan alpha finish t-1 '<evidence>' --trace tr_/);
		const drift = w.cli('plan', ['--plan', 'alpha', 'drift']);
		assert.match(drift.stdout, /task t-1 is "waiting-user" but no live card backs it/);
		assert.doesNotMatch(drift.stdout, /task t-2 is "waiting-user"/);
	});

	test('a task whose note names the card is named when the card is withdrawn', () => {
		const w = world('note');
		const dir = createPlan(w.base, { id: 'alpha', title: 'Alpha' });
		const added = w.cli('pending', ['--plan', 'alpha', 'add', 'question', 'Which?', '--body', QUESTION_BODY, '--trace', 'new']);
		const id = captured(/added (\S+)/, added.stdout);
		w.board(dir, [taskRow('t-1', 'waiting-user', { outcome: `waits on question ${id}` })]);
		assert.equal(w.cli('plan', ['--plan', 'alpha', 'drift']).status, 0, 'the note names a live card');
		const withdrawn = w.cli('pending', ['--plan', 'alpha', 'withdraw', id, '--reason', 'moved to chat']);
		assert.match(withdrawn.stdout, /task t-1 is still waiting-user on this item/);
	});
});

describe('the hooks list the unbacked waiting task', () => {
	test('the reminder prints it as board drift and the Stop hook warns once', () => {
		const w = world('hooks');
		const dir = createPlan(w.base, { id: 'alpha', title: 'Alpha' });
		w.board(dir, [taskRow('t-1', 'waiting-user')]);
		writeFileSync(path.join(w.stateDir, 'sessions.json'), JSON.stringify({ plans: { alpha: { sessionId: 'main-s' } }, workers: [] }));
		const reminder = w.hook('remind', { session_id: 'main-s', prompt: 'hi' }).stdout;
		assert.match(reminder, />>> BOARD DRIFT \(1\)/);
		assert.match(reminder, /task t-1 is "waiting-user" but no live card backs it/);
		const stop = JSON.parse(w.hook('finish-check', { session_id: 'main-s' }).stdout || '{}') as { decision?: string; systemMessage?: string };
		assert.equal(stop.decision, undefined, 'a waiting task only warns');
		assert.match(stop.systemMessage ?? '', /BOARD DRIFT: task t-1 is "waiting-user"/);
		assert.equal(w.cli('plan', ['--plan', 'alpha', 'finish', 't-1', 'done', '--trace', 'new']).status, 0);
		assert.doesNotMatch(w.hook('remind', { session_id: 'main-s', prompt: 'hi' }).stdout, /BOARD DRIFT/);
	});
});
