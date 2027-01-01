// plan.ts --project <id>, run as a process: the tasks that live on a project (plan.json and state.json in projects/<id>/), the subset of commands
// it runs, what it refuses, and that an improvement task's kind and block cannot be written by any of them. The storage alone is in
// packages/core/test/projects/project-tasks.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createProject, readProjectHistory } from '@agent-planner/core/storage/projects.ts';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-tasks-cli-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

function world(name: string) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	const dir = projectDir(base, 'apd');
	const run = (args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'plan.ts'), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'), AGENT_PLANNER_PROJECT: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
	const project = (args: string[]) => run(['--project', 'apd', ...args]);
	const manifest = (): PlanManifest => JSON.parse(readFileSync(path.join(dir, 'plan.json'), 'utf8')) as PlanManifest;
	return { base, dir, run, project, manifest };
}

const ADD = ['task', 'add', '--phase', 'Work', '--trace', 'new'];

describe('plan.ts --project: the supported commands', () => {
	test('task add creates plan.json and state.json in the project folder; set, start, finish and log write the same files a plan does', () => {
		const w = world('flow');
		const first = w.project([...ADD, '--id', 't1', '--title', 'First', '--owner', 'me']);
		assert.equal(first.status, 0, first.stderr);
		assert.equal(w.project([...ADD, '--id', 't2', '--title', 'Second', '--depends', 't1']).status, 0);
		assert.deepEqual(w.manifest().tasks.map((task) => [task.id, task.status, task.depends_on]), [['t1', 'pending', []], ['t2', 'pending', ['t1']]]);
		const started = w.project(['start', 't1', 'going', '--trace', 'new']);
		assert.equal(started.status, 0, started.stderr);
		assert.equal(w.manifest().tasks[0]?.status, 'running');
		const finished = w.project(['finish', 't1', 'all done', '--trace', 'new']);
		assert.equal(finished.status, 0, finished.stderr);
		const set = w.project(['set', 't2', 'waiting-user', 'needs the user', '--trace', 'new']);
		assert.equal(set.status, 0, set.stderr);
		assert.match(set.stdout, /t2: pending -> waiting-user/);
		const state = JSON.parse(readFileSync(path.join(w.dir, 'state.json'), 'utf8')) as { tasks: { id: string; status: string }[] };
		assert.deepEqual(state.tasks.map((task) => [task.id, task.status]), [['t1', 'done'], ['t2', 'waiting-user']]);
		const logged = w.project(['log', 'decision', 'tasks live on the project', '--trace', 'new']);
		assert.equal(logged.status, 0, logged.stderr);
		assert.equal((JSON.parse(readFileSync(path.join(w.dir, 'state.json'), 'utf8')) as { log: { text: string }[] }).log[0]?.text, 'tasks live on the project');
		assert.ok(!existsSync(path.join(w.dir, 'docs', 'plan-status.md')), 'a project\'s docs get no plan-status doc');
	});

	test('task edit and task remove change the project\'s tasks; a glob works as it does on a plan', () => {
		const w = world('edit');
		for (const id of ['a1', 'a2', 'b1']) w.project([...ADD, '--id', id, '--title', `Task ${id}`]);
		const edited = w.project(['task', 'edit', 'a1', '--title', 'Renamed', '--note', 'n', '--trace', 'new']);
		assert.equal(edited.status, 0, edited.stderr);
		assert.equal(w.manifest().tasks[0]?.title, 'Renamed');
		assert.equal(w.project(['task', 'remove', 'b1', '--trace', 'new']).status, 0);
		assert.deepEqual(w.manifest().tasks.map((task) => task.id), ['a1', 'a2']);
		assert.equal(w.project(['task', 'remove', 'a*', '--trace', 'new']).status, 2, 'a glob remove needs --yes');
		assert.equal(w.project(['task', 'remove', 'a*', '--yes', '--trace', 'new']).status, 0);
		assert.deepEqual(w.manifest().tasks, []);
	});

	test('status, tasks and show read the project\'s tasks (and tasks --json says which scope they are)', () => {
		const w = world('read');
		w.project([...ADD, '--id', 't1', '--title', 'First']);
		w.project(['set', 't1', 'waiting-user', 'ask', '--trace', 'new']);
		const status = w.project(['status']);
		assert.equal(status.status, 0, status.stderr);
		assert.match(status.stdout, /^Project tasks: apd$/m);
		assert.match(status.stdout, /Tasks: 1 total .* waiting-user 1/);
		assert.match(w.project(['tasks']).stdout, /^t1\tWork\twaiting-user\t\tFirst$/m);
		assert.match(w.project(['show', 't1']).stdout, /"title": "First"/);
		assert.match(w.project(['tasks', '--status', 'done']).stdout, /no tasks match/);
	});

	test('every change leaves a history line and a trace event in the project\'s own files, and readProjectHistory still reads its own records', () => {
		const w = world('history');
		w.project([...ADD, '--id', 't1', '--title', 'First']);
		w.project(['start', 't1', '--trace', 'new']);
		const lines = parseJsonLines<Record<string, unknown>>(readFileSync(path.join(w.dir, 'history.jsonl'), 'utf8'));
		assert.ok(lines.some((line) => line.op === 'task.add' && line.id === 't1' && line.plan === 'project:apd'));
		assert.ok(lines.some((line) => line.id === 't1' && line.to === 'running'));
		assert.deepEqual(readProjectHistory(w.dir).map((record) => record.change), ['create']);
		const actions = readTraceEvents(w.dir).map((event) => event.action);
		assert.ok(actions.includes('plan.edit'));
	});

	test('a change needs a session and a trace, as on a plan', () => {
		const w = world('caller');
		const noTrace = w.project(['task', 'add', '--id', 't1', '--phase', 'Work', '--title', 'First']);
		assert.equal(noTrace.status, 2);
		assert.match(noTrace.stderr, /trace/);
		assert.ok(!existsSync(path.join(w.dir, 'plan.json')));
	});
});

describe('plan.ts --project: what it refuses', () => {
	test('--plan with --project, an unknown project, and a plan-only command each stop with one line', () => {
		const w = world('refuse');
		assert.match(w.run(['--plan', 'alpha', '--project', 'apd', 'status']).stderr, /--project cannot be used together with --plan or --global/);
		assert.match(w.run(['--project', 'nope', 'status']).stderr, /unknown project "nope"/);
		// Wording since the archive core (8bc1d829, "One archive core" in specs/decisions.md): plan.ts archive now runs on a project too, so the list ends "log and archive".
		const line = (args: string[], named: string) => {
			const result = w.project(args);
			assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
			assert.equal(result.stderr.trim(), `plan.ts --project apd runs task add|edit|remove, start, finish, set, status, tasks, show, log, drift and archive; ${named} works on a plan only`);
		};
		line(['rework'], 'rework');
		line(['ready'], 'ready');
		line(['spec', 't1'], 'spec');
		line(['note', 'event', 'x', '--trace', 'new'], 'note');
		line(['apply', '[]', '--trace', 'new'], 'apply');
		line(['markers', 'sync', '--trace', 'new'], 'markers');
		line(['verify', 't1', '--reset', '--trace', 'new'], 'verify');
		line(['task', 'split', 't1', '--into', '[]', '--trace', 'new'], 'task split');
		line(['task', 'rename', 't1', 't9', '--trace', 'new'], 'task rename');
		line(['task', 'move', 't1', '--after', 't2', '--trace', 'new'], 'task move');
	});

	test('verify tasks, wildcard tasks, specs and sub plan flags are refused on a task command; nothing is written', () => {
		const w = world('flags');
		w.project([...ADD, '--id', 't1', '--title', 'First']);
		const before = readFileSync(path.join(w.dir, 'plan.json'), 'utf8');
		for (const extra of [['--verify', 't1'], ['--rounds', '2'], ['--scope', 'wildcard'], ['--applies-to', '*'], ['--spec', 'spec.md'], ['--allow-cross-plan']]) {
			const result = w.project([...ADD, '--id', 't9', '--title', 'Nine', ...extra]);
			assert.equal(result.status, 2, `${extra.join(' ')}: ${result.stdout}`);
			assert.match(result.stderr, /works on a plan only/);
		}
		assert.equal(w.project(['finish', 't1', 'done', '--close-subplan', '--trace', 'new']).status, 2);
		assert.equal(readFileSync(path.join(w.dir, 'plan.json'), 'utf8'), before);
	});

	test('a selector naming a plan finds no task, so a project task never depends on or changes a plan\'s', () => {
		const w = world('plan-ref');
		writeFileSync(path.join(w.base, 'plans', 'alpha', 'plan.json'), JSON.stringify({ tasks: [{ id: 'p1', status: 'pending', title: 'P', phase: 'x' }] }));
		const edit = w.project(['task', 'edit', 'alpha:p1', '--title', 'Hijacked', '--trace', 'new']);
		assert.equal(edit.status, 2);
		const depends = w.project([...ADD, '--id', 't1', '--title', 'First', '--depends', 'alpha:p1']);
		assert.equal(depends.status, 2);
		assert.equal(JSON.parse(readFileSync(path.join(w.base, 'plans', 'alpha', 'plan.json'), 'utf8')).tasks[0].title, 'P');
	});
});

describe('plan.ts --project: improvement tasks', () => {
	const improvement: ManifestTask = {
		id: 'imp-1',
		status: 'pending',
		title: 'Improve it',
		phase: 'Improvements',
		kind: 'improvement',
		improvement: { ticket: 'ticket-1', cause: 'a cause', source: 'alpha', proposedBy: { session: 'sess-9', trace: 'tr_zzzzzzzz9', repo: '/repo' } },
	};

	test('no command or field creates one, changes the kind, or writes the improvement block; an existing one survives other edits unchanged', () => {
		const w = world('improvement');
		w.project([...ADD, '--id', 't1', '--title', 'First']);
		const manifest = w.manifest();
		manifest.tasks.push(improvement);
		writeFileSync(path.join(w.dir, 'plan.json'), JSON.stringify(manifest));
		for (const field of ['--kind', '--improvement', '--ticket', '--cause']) {
			assert.equal(w.project([...ADD, '--id', 't8', '--title', 'Eight', field, 'improvement']).status, 2, field);
			assert.equal(w.project(['task', 'edit', 'imp-1', field, 'x', '--trace', 'new']).status, 2, field);
		}
		assert.equal(w.manifest().tasks.some((task) => task.id === 't8'), false);
		const edited = w.project(['task', 'edit', 'imp-1', '--title', 'Retitled', '--trace', 'new']);
		assert.equal(edited.status, 0, edited.stderr);
		const other = w.project(['set', 't1', 'running', 'x', '--trace', 'new']);
		assert.equal(other.status, 0, other.stderr);
		const kept = w.manifest().tasks.find((task) => task.id === 'imp-1');
		assert.equal(kept?.title, 'Retitled');
		assert.equal(kept?.kind, 'improvement');
		assert.deepEqual(kept?.improvement, improvement.improvement);
	});
});
