// plan.ts task add|edit|split and apply with --repo: a task names the project repo its work is in, checked against project.json's repos, defaulting
// to the session's repo; a project with no repos stores nothing. The resolver alone is in packages/core/test/projects/project-repos.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-task-repo-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const plan = (name: string, options?: { listRepos?: boolean }) => {
	const world = repoWorld(tmp, name, options);
	const file = path.join(extraPlanDir(world.data, 'alpha'), 'plan.json');
	return {
		...world,
		file,
		plan: (args: string[], from = 'fe') => world.cli('plan', ['--plan', 'alpha', ...args, '--trace', 'new'], from),
		tasks: () => (JSON.parse(readFileSync(file, 'utf8')) as PlanManifest).tasks,
	};
};
const ADD = ['task', 'add', '--phase', 'Build'];

describe('plan.ts task add --repo', () => {
	test('names the repo, defaults to the session\'s repo, and shows it in tasks and show', () => {
		const w = plan('add');
		const named = w.plan([...ADD, '--id', 't1', '--title', 'API endpoint', '--repo', 'server']);
		assert.equal(named.status, 0, named.stderr);
		assert.equal(w.plan([...ADD, '--id', 't2', '--title', 'Button']).status, 0);
		assert.equal(w.plan([...ADD, '--id', 't3', '--title', 'Plan doc'], 'workspace').status, 0);
		assert.equal(w.plan([...ADD, '--id', 't4', '--title', 'From nowhere'], w.root).status, 0);
		assert.deepEqual(w.tasks().map((task) => [task.id, task.repo]), [['t1', 'server'], ['t2', 'fe'], ['t3', 'workspace'], ['t4', undefined]]);
		const listed = w.cli('plan', ['--plan', 'alpha', 'tasks']).stdout;
		assert.match(listed, /t1\tBuild\tpending\t\tAPI endpoint\t\[repo server\]/);
		assert.doesNotMatch(listed.split('\n').find((line) => line.startsWith('t4')) ?? '', /repo/, 'shown only when set');
		assert.match(w.cli('plan', ['--plan', 'alpha', 'show', 't2']).stdout, /"repo": "fe"/);
	});

	test('refuses a name the project does not list, in the exact wording, and writes nothing', () => {
		const w = plan('refuse');
		const refused = w.plan([...ADD, '--id', 't1', '--title', 'X', '--repo', 'web']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /repo web is not one of project terra's repos: workspace, fe, server/);
		assert.deepEqual(w.tasks(), []);
		for (const bad of ['../fe', 'FE', '/tmp']) assert.equal(w.plan([...ADD, '--id', 't2', '--title', 'X', '--repo', bad]).status, 2, bad);
	});

	test('edit sets, changes and clears the repo; an edit without --repo leaves it', () => {
		const w = plan('edit');
		w.plan([...ADD, '--id', 't1', '--title', 'X']);
		assert.equal(w.plan(['task', 'edit', 't1', '--repo', 'server']).status, 0);
		assert.equal(w.tasks()[0]?.repo, 'server');
		assert.equal(w.plan(['task', 'edit', 't1', '--title', 'Y'], 'workspace').status, 0);
		assert.equal(w.tasks()[0]?.repo, 'server', 'no default on an edit');
		const refused = w.plan(['task', 'edit', 't1', '--repo', 'web']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /repo web is not one of project terra's repos/);
		assert.equal(w.plan(['task', 'edit', 't1', '--repo', '']).status, 0);
		assert.equal(w.tasks()[0]?.repo, undefined);
	});

	test('a split keeps the repo on every part', () => {
		const w = plan('split');
		w.plan([...ADD, '--id', 't1', '--title', 'Big', '--repo', 'server']);
		const split = w.plan(['task', 'split', 't1', '--into', JSON.stringify([{ title: 'Part a' }, { id: 't1b', title: 'Part b' }])]);
		assert.equal(split.status, 0, split.stderr);
		assert.deepEqual(w.tasks().map((task) => [task.id, task.repo]), [['t1', 'server'], ['t1b', 'server']]);
	});

	test('a split part names a repo only from the project\'s list; a part with none keeps the original\'s', () => {
		const w = plan('split-parts');
		w.plan([...ADD, '--id', 't1', '--title', 'Big', '--repo', 'server']);
		const bad = w.plan(['task', 'split', 't1', '--into', JSON.stringify([{ title: 'Part a' }, { id: 't1b', title: 'Part b', repo: 'web' }])]);
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /repo web is not one of project terra's repos: workspace, fe, server/);
		assert.deepEqual(w.tasks().map((task) => task.id), ['t1'], 'nothing changed');
		const split = w.plan(['task', 'split', 't1', '--into', JSON.stringify([{ title: 'Part a' }, { id: 't1b', title: 'Part b', repo: 'fe' }])]);
		assert.equal(split.status, 0, split.stderr);
		assert.deepEqual(w.tasks().map((task) => [task.id, task.repo]), [['t1', 'server'], ['t1b', 'fe']]);
	});

	test('a split part in a project with no repos cannot name one', () => {
		const w = plan('split-plain', { listRepos: false });
		w.plan([...ADD, '--id', 't1', '--title', 'Big']);
		const refused = w.plan(['task', 'split', 't1', '--into', JSON.stringify([{ title: 'Part a' }, { id: 't1b', title: 'Part b', repo: 'anything' }])]);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /project terra lists no repos: --repo needs a project with repos/);
		assert.equal(w.tasks().length, 1);
	});

	test('a project with no repos stores nothing and refuses --repo', () => {
		const w = plan('plain', { listRepos: false });
		assert.equal(w.plan([...ADD, '--id', 't1', '--title', 'X']).status, 0);
		assert.equal('repo' in (w.tasks()[0] ?? {}), false);
		const refused = w.plan([...ADD, '--id', 't2', '--title', 'X', '--repo', 'fe']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /project terra lists no repos: --repo needs a project with repos/);
		assert.equal(w.tasks().length, 1);
	});

	test('tasks on the project itself (--project) take a repo too', () => {
		const w = plan('project');
		const added = w.cli('plan', ['--project', 'terra', ...ADD, '--id', 'p1', '--title', 'Project task', '--repo', 'server', '--trace', 'new']);
		assert.equal(added.status, 0, added.stderr);
		const manifest = JSON.parse(readFileSync(path.join(w.data, 'projects', 'terra', 'plan.json'), 'utf8')) as PlanManifest;
		assert.equal(manifest.tasks[0]?.repo, 'server');
	});
});

describe('plan.ts apply with repo', () => {
	const apply = (w: ReturnType<typeof plan>, ops: unknown[], from = 'fe') => {
		const file = path.join(w.root, 'ops.json');
		writeFileSync(file, JSON.stringify({ ops }));
		return w.plan(['apply', file], from);
	};

	test('add and edit operations take a repo; an add without one gets the session\'s', () => {
		const w = plan('apply');
		const run = apply(w, [{ op: 'add', id: 'a', phase: 'Build', title: 'A', repo: 'server' }, { op: 'add', id: 'b', phase: 'Build', title: 'B' }, { op: 'edit', id: 'b', repo: 'workspace' }]);
		assert.equal(run.status, 0, run.stderr);
		assert.deepEqual(w.tasks().map((task) => [task.id, task.repo]), [['a', 'server'], ['b', 'workspace']]);
	});

	test('one bad repo refuses the whole file and changes nothing', () => {
		const w = plan('apply-refuse');
		const bad = apply(w, [{ op: 'add', id: 'a', phase: 'Build', title: 'A' }, { op: 'add', id: 'b', phase: 'Build', title: 'B', repo: 'web' }]);
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /repo web is not one of project terra's repos: workspace, fe, server/);
		assert.deepEqual(w.tasks(), []);
		const typed = apply(w, [{ op: 'add', id: 'c', phase: 'Build', title: 'C', repo: 7 }]);
		assert.equal(typed.status, 2, 'a repo that is not a string');
		assert.deepEqual(w.tasks(), []);
	});
});
