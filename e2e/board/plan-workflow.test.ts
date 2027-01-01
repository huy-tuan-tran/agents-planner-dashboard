// The commands that keep the task board in step with the work: set with several ids, start / finish, task add --status, review items that name a
// task (--task), and the drift report. Run as subprocesses against a throwaway plan folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import type { ManifestTask, ManifestTaskStatus, PlanManifest, PlanState } from '@agent-planner/core/types/plans.ts';
import type { StopHookReply } from '@agent-planner/test-support/payloads.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const cliDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'cli');
const root = mkdtempSync(path.join(tmpdir(), 'plan-workflow-'));
// packages/test-support/setup.ts gives every test process its own data folder with one plan, "tera", which is also the default plan.
const planDir = path.join(defined(process.env.AGENT_PLANNER_DATA, 'the data folder from the preload'), 'plans', 'tera');
const planPath = path.join(planDir, 'plan.json');
afterAll(() => rmSync(root, { recursive: true, force: true }));

const task = (id: string, status: ManifestTaskStatus = 'pending'): ManifestTask => ({ id, wave: null, phase: 'Phase 1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: [], acceptance_gates: [], status, outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-01-01T00:00:00.000Z' });
const plan = () => parseJson<PlanManifest>(readFileSync(planPath, 'utf8'));
const state = () => parseJson<PlanState>(readFileSync(path.join(planDir, 'state.json'), 'utf8'));
const byId = (id: string, doc = plan()) => defined(doc.tasks.find((entry) => entry.id === id), `task ${id} in plan.json`);

beforeAll(() => {
	for (const dir of ['pending', 'pickup', 'done']) mkdirSync(path.join(planDir, dir), { recursive: true });
	writeFileSync(planPath, JSON.stringify({ tasks: [task('1-1'), task('1-2'), task('1-3')] }, null, 2));
	writeFileSync(path.join(planDir, 'state.json'), JSON.stringify({ meta: {}, tasks: [], findings: [], log: [] }));
});

// close inherits the trace of the item it closes; every other command starts a new one.
const run = (cli: string, ...args: string[]) => spawnSync(process.execPath, [path.join(cliDir, `${cli}.ts`), ...args, ...(cli === 'close' ? [] : ['--trace', 'new'])], {
	env: { ...process.env, DASHBOARD_REPO_ROOT: root, DASHBOARD_HOOK_STATE_DIR: path.join(root, 'hooks'), CLAUDE_CODE_SESSION_ID: 'test-session' },
	encoding: 'utf8',
});
const plan_ = (...args: string[]) => run('plan', ...args);

test('set takes several ids and changes them in one edit', () => {
	const result = plan_('set', '1-1', '1-2', 'ready', 'dispatch ok');
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual([byId('1-1').status, byId('1-2').status, byId('1-3').status], ['ready', 'ready', 'pending']);
	assert.equal(byId('1-2').evidence, 'dispatch ok');
	assert.deepEqual(state().tasks.map((entry) => entry.id).sort(), ['1-1', '1-2']);
});

test('start sets running and records the agent on plan.json and on the board row; a second start refreshes it', () => {
	const result = plan_('start', '1-1', '1-2', '--agent', 'a1b2', 'icons agent running');
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual([byId('1-1').status, byId('1-1').agent, byId('1-2').agent, byId('1-1').evidence], ['running', 'a1b2', 'a1b2', 'icons agent running']);
	assert.equal(defined(state().tasks.find((entry) => entry.id === '1-1'), 'task 1-1 on the board').agent, 'a1b2');
	const before = defined(byId('1-1').updatedAt, 'the updatedAt of task 1-1');
	assert.equal(plan_('start', '1-1').status, 0);
	assert.ok((byId('1-1').updatedAt ?? '') > before, 'start on a running task refreshes updatedAt');
	assert.equal(byId('1-1').evidence, 'icons agent running', 'no note given: the evidence stays');
});

test('start names its mistakes: an unknown task, or a note that is not last', () => {
	assert.equal(plan_('start', '9-9').status, 2);
	const misplaced = plan_('start', '1-3', 'a note', '1-2');
	assert.equal(misplaced.status, 2);
	assert.match(misplaced.stderr, /not the last argument/);
	assert.equal(byId('1-3').status, 'pending');
});

test('finish sets done with the evidence, clears the agent, and needs evidence', () => {
	assert.equal(plan_('finish', '1-1').status, 2);
	const result = plan_('finish', '1-1', '1-2', 'tsc 0, tests green');
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual([byId('1-1').status, byId('1-1').agent, byId('1-2').status, byId('1-2').evidence], ['done', undefined, 'done', 'tsc 0, tests green']);
	assert.equal(defined(state().tasks.find((entry) => entry.id === '1-1'), 'task 1-1 on the board').agent, undefined);
});

test('task add --status running creates a running task in one call', () => {
	const result = plan_('task', 'add', '--id', '2-1', '--phase', 'Phase 2', '--title', 'Fix wave', '--owner', 'main', '--status', 'running', '--agent', 'zz9');
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual([byId('2-1').status, byId('2-1').agent], ['running', 'zz9']);
});

test('a review item that names a task only links to it: the status never changes, adding or closing', () => {
	const added = run('pending', 'add', 'question', 'Which badge look?', '--body', QUESTION_BODY, '--task', '1-3');
	assert.equal(added.status, 0, added.stderr);
	assert.match(added.stdout, /linked to task 1-3/);
	assert.equal(byId('1-3').status, 'pending');
	const id = captured(/added (\S+)/, added.stdout);
	assert.match(readFileSync(path.join(planDir, 'pending', `${id}.md`), 'utf8'), /\ntask: 1-3\n/);
	assert.doesNotMatch(readFileSync(path.join(planDir, 'pending', `${id}.md`), 'utf8'), /task-was/);
	renameSync(path.join(planDir, 'pending', `${id}.md`), path.join(planDir, 'pickup', `${id}.md`));
	const closed = run('close', 'done', id, 'answered A');
	assert.equal(closed.status, 0, closed.stderr);
	assert.doesNotMatch(closed.stdout, /task 1-3/);
	assert.equal(byId('1-3').status, 'pending');
});

test('--task with an unknown task is refused before any item exists', () => {
	const refused = run('pending', 'add', 'question', 'Ghost?', '--body', 'x', '--task', '9-9');
	assert.equal(refused.status, 2);
	assert.match(refused.stderr, /no such task/);
});

test('drift lists what does not match, with the exact fix, in status and in drift (exit 1)', () => {
	const doc = plan();
	byId('2-1', doc).updatedAt = '2026-01-01T00:00:00.000Z';
	writeFileSync(planPath, JSON.stringify(doc, null, 2));
	const drift = plan_('drift');
	assert.equal(drift.status, 1);
	assert.match(drift.stdout, /task 2-1 has been "running" for \d+ min/);
	assert.match(drift.stdout, /fix: bun ".*plan\.ts" --plan tera start 2-1/);
	assert.match(plan_('status').stdout, /Board drift \(1\)/);
	assert.equal(plan_('finish', '2-1', 'done').status, 0);
	const clean = plan_('drift');
	assert.equal(clean.status, 0);
	assert.match(clean.stdout, /Board drift: none/);
});

test('the reminder hook and the Stop hook put the same drift in front of the main session', () => {
	mkdirSync(path.join(root, 'hooks'), { recursive: true });
	writeFileSync(path.join(root, 'hooks', 'sessions.json'), JSON.stringify({ plans: { tera: { sessionId: 'main-s' } }, workers: [] }));
	assert.equal(plan_('task', 'add', '--id', '3-1', '--phase', 'Phase 3', '--title', 'Old', '--owner', 'main', '--status', 'running').status, 0);
	const doc = plan();
	byId('3-1', doc).updatedAt = '2026-01-01T00:00:00.000Z';
	writeFileSync(planPath, JSON.stringify(doc, null, 2));
	const hook = (name: string, input: unknown) => spawnSync(process.execPath, [path.join(cliDir, '..', 'hooks', `${name}.ts`)], {
		input: JSON.stringify(input),
		env: { ...process.env, DASHBOARD_REPO_ROOT: root, DASHBOARD_HOOK_STATE_DIR: path.join(root, 'hooks'), CLAUDE_PROJECTS_DIR: path.join(root, 'projects') },
		encoding: 'utf8',
	});
	const reminder = hook('remind', { session_id: 'main-s', prompt: 'hi' }).stdout;
	assert.match(reminder, />>> BOARD DRIFT \(1\)/);
	assert.match(reminder, /task 3-1 has been "running"/);
	const stop = parseJson<StopHookReply>(hook('finish-check', { session_id: 'main-s' }).stdout);
	assert.equal(stop.decision, 'block', 'a task running with no update and no subagent is no file lag: it blocks the end of a turn once');
	assert.match(stop.reason ?? '', /- BOARD DRIFT: task 3-1 has been "running".*Fix: `.*plan\.ts" --plan tera start 3-1/);
	assert.match(stop.reason ?? '', /never leave a stale running task as it is: .*set <task> pending/, 'not knowing is no reason to leave it');
	assert.equal(stop.systemMessage, undefined);
	assert.equal(hook('finish-check', { session_id: 'main-s' }).stdout.trim(), '', 'only once per session');
	assert.equal(plan_('finish', '3-1', 'ok').status, 0);
	assert.doesNotMatch(hook('remind', { session_id: 'main-s', prompt: 'hi' }).stdout, /BOARD DRIFT/);
});

test('a stale running task joins a real cleanup item in the Stop hook\'s blocking reason', () => {
	writeFileSync(path.join(root, 'hooks', 'sessions.json'), JSON.stringify({ plans: { tera: { sessionId: 'main-s' } }, workers: [] }));
	assert.equal(plan_('task', 'add', '--id', '3-2', '--phase', 'Phase 3', '--title', 'Old two', '--owner', 'main', '--status', 'running').status, 0);
	const doc = plan();
	byId('3-2', doc).updatedAt = '2026-01-01T00:00:00.000Z';
	writeFileSync(planPath, JSON.stringify(doc, null, 2));
	writeFileSync(path.join(planDir, 'pickup', '20261015-question-left-open.md'), '---\nkind: question\ntitle: Left open\ntrace: tr_stopcheck01\n---\nbody');
	const stop = parseJson<StopHookReply>(spawnSync(process.execPath, [path.join(cliDir, '..', 'hooks', 'finish-check.ts')], {
		input: JSON.stringify({ session_id: 'main-s' }),
		env: { ...process.env, DASHBOARD_REPO_ROOT: root, DASHBOARD_HOOK_STATE_DIR: path.join(root, 'hooks'), CLAUDE_PROJECTS_DIR: path.join(root, 'projects') },
		encoding: 'utf8',
	}).stdout);
	assert.equal(stop.decision, 'block');
	assert.match(stop.reason ?? '', /in PICKUP: 20261015-question-left-open/);
	assert.match(stop.reason ?? '', /BOARD DRIFT: task 3-2 has been "running"/);
	assert.equal(stop.systemMessage, undefined);
});
