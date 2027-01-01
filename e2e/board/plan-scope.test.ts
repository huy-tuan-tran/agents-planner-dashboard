// Strict vs wildcard tasks, cross-plan references, and glob selectors in plan.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import type { ManifestTask, PlanManifest, PlanState } from '@agent-planner/core/types/plans.ts';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-scope-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const task = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, wave: null, phase: 'Phase 5', title: `Task ${id}`, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'pending', outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-01-01T00:00:00.000Z', ...extra });

describe('the CLI', () => {
	let base: string;
	let repo: string;
	let alpha: string;
	let beta: string;
	const env = () => {
		const e: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo, CLAUDE_CODE_SESSION_ID: 'scope-session' };
		for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete e[key];
		return e;
	};
	const run = (plan: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', plan, ...args], { encoding: 'utf8', env: env() });
	const planOf = (dir: string) => parseJson<PlanManifest>(readFileSync(path.join(dir, 'plan.json'), 'utf8'));
	const stateOf = (dir: string) => parseJson<PlanState>(readFileSync(path.join(dir, 'state.json'), 'utf8'));
	const ids = (dir: string) => planOf(dir).tasks.map((entry) => entry.id);
	const wild = () => parseJson<{ tasks: ManifestTask[] }>(readFileSync(path.join(base, 'wildcard-tasks.json'), 'utf8')).tasks;
	// history.jsonl, one record per edit.
	const historyOf = (dir: string) => parseJsonLines<{ op: string; ids?: string[]; scope?: string }>(readFileSync(path.join(dir, 'history.jsonl'), 'utf8'));
	const everything = () => [planOf(alpha), stateOf(alpha), planOf(beta), existsSync(path.join(base, 'wildcard-tasks.json')) ? readFileSync(path.join(base, 'wildcard-tasks.json'), 'utf8') : ''].map((value) => JSON.stringify(value)).join('|');

	beforeEach(() => {
		base = mkdtempSync(path.join(tmp, 'base-'));
		repo = mkdtempSync(path.join(tmp, 'repo-'));
		mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
		for (const name of ['alpha', 'beta']) writeFileSync(path.join(repo, '.agents', 'plans', `${name}.md`), `# ${name}\n\n## Progress Log\n\n### 2026-01-01\n\n- start\n`);
		alpha = createPlan(base, { id: 'alpha', title: 'Alpha', planFile: '.agents/plans/alpha.md' });
		beta = createPlan(base, { id: 'beta', title: 'Beta', planFile: '.agents/plans/beta.md' });
		const alphaTasks = [task('3-C1', { phase: 'Phase 3' }), task('5-1'), task('5-2', { depends_on: ['5-1'] }), task('5-3', { depends_on: ['5-2'] }), task('5-13', { depends_on: ['5-3'] }), task('15-1')];
		writeFileSync(path.join(alpha, 'plan.json'), JSON.stringify({ planFile: '.agents/plans/alpha.md', tasks: alphaTasks }));
		writeFileSync(path.join(alpha, 'state.json'), JSON.stringify({ meta: {}, tasks: alphaTasks.map((entry, i) => ({ id: entry.id, order: i + 1, phase: entry.phase, title: entry.title, owner: entry.owner, status: 'pending', note: '', updatedAt: 'x' })), findings: [], log: [] }));
		writeFileSync(path.join(beta, 'plan.json'), JSON.stringify({ planFile: '.agents/plans/beta.md', tasks: [task('5-1'), task('b-1')] }));
	});

	describe('glob selectors', () => {
		test('set "5-*" changes exactly this plan\'s matching ids, prints them, and never touches another plan', () => {
			const result = run('alpha', 'set', '5-*', 'done', 'all verified', '--trace', 'new');
			assert.equal(result.status, 0, result.stderr);
			assert.match(result.stdout, /"5-\*" matched 4 tasks: 5-1, 5-2, 5-3, 5-13/);
			const statuses = Object.fromEntries(planOf(alpha).tasks.map((entry) => [entry.id, entry.status]));
			assert.deepEqual(statuses, { '3-C1': 'pending', '5-1': 'done', '5-2': 'done', '5-3': 'done', '5-13': 'done', '15-1': 'pending' }, '15-1 does not match 5-* (whole id)');
			assert.deepEqual(planOf(beta).tasks.map((entry) => entry.status), ['pending', 'pending'], "beta's 5-1 is not touched");
			assert.equal(stateOf(alpha)?.tasks.find((entry) => entry.id === '5-13')?.status, 'done');
		});

		test('zero matches exit 2 (exit 0 with --allow-empty); --dry-run writes nothing', () => {
			const before = everything();
			const none = run('alpha', 'set', 'nope-*', 'done', 'x', '--trace', 'new');
			assert.equal(none.status, 2);
			assert.match(none.stderr, /no task matches "nope-\*"/);
			assert.equal(run('alpha', 'set', 'nope-*', 'done', 'x', '--allow-empty', '--trace', 'new').status, 0);
			const dry = run('alpha', 'set', '5-*', 'done', 'x', '--dry-run', '--trace', 'new');
			assert.equal(dry.status, 0, dry.stderr);
			assert.match(dry.stdout, /matched 4 tasks/);
			assert.match(dry.stdout, /dry run: set 5-\* done \(4 tasks\) \(nothing was written\)/);
			assert.equal(everything(), before);
		});

		test('a qualified selector reads across plans but never writes across them', () => {
			const read = run('alpha', 'tasks', '--id', 'beta:5-*');
			assert.equal(read.status, 0);
			assert.match(read.stdout, /^beta:5-1\t/);
			const write = run('alpha', 'set', 'beta:5-*', 'done', 'x', '--trace', 'new');
			assert.equal(write.status, 2);
			assert.match(write.stderr, /change them with --plan <that plan>/);
			assert.equal(planOf(beta)?.tasks[0]?.status, 'pending');
			const all = run('alpha', 'tasks', '--id', '*:5-1');
			assert.match(all.stdout, /alpha.*|5-1/);
			assert.equal(all.stdout.trim().split('\n').length, 2, '5-1 of alpha and of beta');
		});

		test('task edit "3-C*" and a glob in --depends (expanded and stored); a glob never includes the task itself', () => {
			assert.equal(run('alpha', 'task', 'edit', '3-C*', '--owner', 'Sam', '--trace', 'new').status, 0);
			assert.equal(planOf(alpha)?.tasks[0]?.owner, 'Sam');
			const edit = run('alpha', 'task', 'edit', '15-1', '--depends', '5-*,3-C1', '--trace', 'new');
			assert.equal(edit.status, 0, edit.stderr);
			assert.match(edit.stdout, /--depends "5-\*" expanded to: 5-1, 5-2, 5-3, 5-13/);
			assert.deepEqual(planOf(alpha)?.tasks.find((entry) => entry.id === '15-1')?.depends_on, ['5-1', '5-2', '5-3', '5-13', '3-C1']);
			const self = run('alpha', 'task', 'edit', '5-3', '--depends', '5-*', '--trace', 'new');
			assert.equal(self.status, 2, 'expanding 5-* for 5-3 would include 5-13 which depends on 5-3: a cycle');
			assert.match(self.stderr, /dependency cycle/);
			assert.equal(run('alpha', 'task', 'edit', '15-1', '--depends', 'zzz-*', '--trace', 'new').status, 2, 'a depends glob with no match is an error');
		});

		test('task remove with a glob needs --yes and prints the matched ids first; --dry-run needs neither', () => {
			const before = everything();
			const refused = run('alpha', 'task', 'remove', '5-*', '--trace', 'new');
			assert.equal(refused.status, 2);
			assert.match(refused.stderr, /needs --yes \(matched: 5-1, 5-2, 5-3, 5-13\)/);
			assert.match(refused.stdout, /matched 4 tasks: 5-1, 5-2, 5-3, 5-13/);
			assert.equal(everything(), before);
			assert.equal(run('alpha', 'task', 'remove', '5-*', '--dry-run', '--trace', 'new').status, 0);
			assert.equal(everything(), before);
			const done = run('alpha', 'task', 'remove', '5-*', '--yes', '--trace', 'new');
			assert.equal(done.status, 0, done.stderr);
			assert.deepEqual(ids(alpha), ['3-C1', '15-1']);
			assert.ok(!stateOf(alpha).tasks.some((entry) => entry.id === '5-2'));
			const history = historyOf(alpha).at(-1);
			assert.deepEqual([history?.op, history?.ids], ['task.remove', ['5-1', '5-2', '5-3', '5-13']]);
		});

		test('a glob remove with a dependent outside the group needs --rewire-to', () => {
			assert.equal(run('alpha', 'task', 'add', '--id', '6-1', '--phase', 'Phase 6', '--title', 'After', '--depends', '5-13', '--trace', 'new').status, 0);
			const refused = run('alpha', 'task', 'remove', '5-*', '--yes', '--trace', 'new');
			assert.equal(refused.status, 2);
			assert.match(refused.stderr, /6-1 depend on one of them.*--rewire-to/);
			assert.equal(run('alpha', 'task', 'remove', '5-*', '--yes', '--rewire-to', '3-C1', '--trace', 'new').status, 0);
			assert.deepEqual(planOf(alpha)?.tasks.find((entry) => entry.id === '6-1')?.depends_on, ['3-C1']);
		});

		test('rename, move and split take exact ids, not globs', () => {
			for (const args of [['task', 'rename', '5-*', 'x'], ['task', 'move', '5-*', '--before', '5-1'], ['task', 'split', '5-*', '--into', '[]']]) assert.equal(run('alpha', ...args, '--trace', 'new').status, 2, args.join(' '));
		});
	});

	describe('strict vs wildcard tasks', () => {
		test('a wildcard task is stored once, mirrored into every applicable plan, and listed in its own section', () => {
			const add = run('alpha', 'task', 'add', '--scope', 'wildcard', '--id', 'smoke', '--title', 'Smoke test', '--owner', 'user', '--applies-to', 'alpha', '--trace', 'new');
			assert.equal(add.status, 0, add.stderr);
			assert.deepEqual(wild().map((entry) => [entry.id, entry.scope, entry.applies_to, entry.phase]), [['smoke', 'wildcard', ['alpha'], 'Wildcard']]);
			assert.ok(!ids(alpha).includes('smoke'), 'not stored in the plan');
			const row = defined(stateOf(alpha).tasks.find((entry) => entry.id === 'wildcard.smoke'), 'row');
			assert.deepEqual([row.phase, row.title, row.status], ['Wildcard', 'Smoke test', 'pending']);
			assert.match(readFileSync(path.join(alpha, 'docs', 'plan-status.md'), 'utf8'), /## Wildcard tasks[\s\S]*\| smoke \| Smoke test \| user \| pending/);
			assert.ok(!existsSync(path.join(beta, 'docs', 'plan-status.md')) || !readFileSync(path.join(beta, 'docs', 'plan-status.md'), 'utf8').includes('Wildcard tasks'), 'beta is not in applies_to');
			assert.equal(run('alpha', 'task', 'add', '--scope', 'wildcard', '--id', 'chore', '--title', 'Chore', '--trace', 'new').status, 0);
			assert.deepEqual(wild()?.find((entry) => entry.id === 'chore')?.applies_to, ['*'], 'default: every plan');
			assert.match(readFileSync(path.join(beta, 'docs', 'plan-status.md'), 'utf8'), /Wildcard tasks[\s\S]*chore/);
			const listing = run('alpha', 'tasks');
			assert.match(listing.stdout, /wildcard:smoke\tWildcard\tpending\tuser/);
			const asJson = parseJson<ManifestTask[]>(run('alpha', 'tasks', '--json').stdout);
			assert.deepEqual(asJson.filter((entry) => entry.scope === 'wildcard').map((entry) => entry.id).sort(), ['chore', 'smoke']);
			assert.match(run('alpha', 'show', 'wildcard:smoke').stdout, /"applies_to": \[\s*"alpha"\s*\]/);
		});

		test('wildcard validation: unknown plans, unknown or cross references, bad scope', () => {
			const bad = (args: string[], pattern: RegExp) => {
				const result = run('alpha', 'task', 'add', '--scope', 'wildcard', '--id', 'w', '--title', 'W', ...args, '--trace', 'new');
				assert.equal(result.status, 2, args.join(' '));
				assert.match(result.stderr, pattern);
			};
			bad(['--applies-to', 'gamma'], /unknown plan "gamma"/);
			bad(['--depends', 'alpha:ghost'], /unknown depends_on "alpha:ghost"/);
			bad(['--depends', 'nope:5-1'], /unknown plan "nope"/);
			bad(['--depends', 'ghost'], /unknown depends_on id "ghost"/);
			assert.equal(run('alpha', 'task', 'add', '--scope', 'bogus', '--id', 'w', '--title', 'W', '--trace', 'new').status, 2);
			assert.equal(run('alpha', 'task', 'add', '--id', 'w', '--phase', 'P', '--title', 'W', '--applies-to', 'alpha', '--trace', 'new').status, 2, '--applies-to needs --scope wildcard');
			assert.ok(!existsSync(path.join(base, 'wildcard-tasks.json')), 'nothing was written');
			const ok = run('alpha', 'task', 'add', '--scope', 'wildcard', '--id', 'w', '--title', 'W', '--depends', 'alpha:5-3,beta:b-1', '--trace', 'new');
			assert.equal(ok.status, 0, ok.stderr);
			assert.deepEqual(wild()?.[0]?.depends_on, ['alpha:5-3', 'beta:b-1'], 'a wildcard task may depend on tasks of any plan');
		});

		test('strict tasks may not depend on other plans or wildcard tasks without a qualified reference AND --allow-cross-plan', () => {
			assert.equal(run('alpha', 'task', 'add', '--scope', 'wildcard', '--id', 'smoke', '--title', 'Smoke', '--trace', 'new').status, 0);
			const add = (dep: string, ...extra: string[]) => run('alpha', 'task', 'add', '--id', `x-${Math.random().toString(36).slice(2, 6)}`, '--phase', 'Phase 5', '--title', 'T', '--depends', dep, ...extra, '--trace', 'new');
			const wildcardDep = add('wildcard:smoke');
			assert.equal(wildcardDep.status, 2);
			assert.match(wildcardDep.stderr, /strict tasks cannot depend on a wildcard task \("wildcard:smoke"\) unless you pass --allow-cross-plan/);
			const allowed = add('wildcard:smoke', '--allow-cross-plan');
			assert.equal(allowed.status, 0, allowed.stderr);
			assert.match(add('beta:b-1').stderr, /cannot depend on plan beta \("beta:b-1"\) unless you pass --allow-cross-plan/);
			const betaDep = add('beta:b-1', '--allow-cross-plan');
			assert.equal(betaDep.status, 0, betaDep.stderr);
			const own = add('alpha:5-1');
			assert.equal(own.status, 0, own.stderr);
			assert.match(add('beta:ghost', '--allow-cross-plan').stderr, /unknown depends_on "beta:ghost"/);
			assert.match(add('smoke').stderr, /unknown depends_on id "smoke"/, 'an unqualified id means this plan: a wildcard task must be named wildcard:smoke');
		});

		test('a cycle through a wildcard task is refused', () => {
			assert.equal(run('alpha', 'task', 'add', '--scope', 'wildcard', '--id', 'gate', '--title', 'Gate', '--depends', 'alpha:5-3', '--trace', 'new').status, 0);
			const cycle = run('alpha', 'task', 'edit', '5-1', '--depends', 'wildcard:gate', '--allow-cross-plan', '--trace', 'new');
			assert.equal(cycle.status, 2);
			assert.match(cycle.stderr, /dependency cycle across plans/);
		});

		test('set / edit / remove on wildcard tasks (including globs) keep the wildcard file and every state.json in step', () => {
			for (const id of ['smoke-a', 'smoke-b', 'other']) assert.equal(run('alpha', 'task', 'add', '--scope', 'wildcard', '--id', id, '--title', id, '--trace', 'new').status, 0);
			const set = run('alpha', 'set', 'wildcard:smoke-*', 'done', 'ran it', '--trace', 'new');
			assert.equal(set.status, 0, set.stderr);
			assert.match(set.stdout, /matched 2 tasks: wildcard:smoke-a, wildcard:smoke-b/);
			assert.deepEqual(wild().map((entry) => [entry.id, entry.status]), [['smoke-a', 'done'], ['smoke-b', 'done'], ['other', 'pending']]);
			assert.equal(stateOf(alpha)?.tasks.find((entry) => entry.id === 'wildcard.smoke-a')?.status, 'done');
			assert.equal(stateOf(beta)?.tasks.find((entry) => entry.id === 'wildcard.smoke-b')?.status, 'done', 'mirrored into beta too');
			assert.equal(run('alpha', 'task', 'edit', 'wildcard:other', '--applies-to', 'beta', '--trace', 'new').status, 0);
			assert.ok(!stateOf(alpha).tasks.some((entry) => entry.id === 'wildcard.other'), 'no longer applies to alpha');
			assert.ok(stateOf(beta).tasks.some((entry) => entry.id === 'wildcard.other'));
			assert.equal(run('alpha', 'task', 'remove', 'wildcard:smoke-*', '--trace', 'new').status, 2, 'glob remove needs --yes');
			assert.equal(run('alpha', 'task', 'remove', 'wildcard:smoke-*', '--yes', '--trace', 'new').status, 0);
			assert.deepEqual(wild().map((entry) => entry.id), ['other']);
			const mixed = run('alpha', 'set', '*:*', 'done', 'x', '--trace', 'new');
			assert.equal(mixed.status, 2, 'a mutating selector cannot span plans');
			const history = historyOf(alpha);
			assert.ok(history.some((record) => record.scope === 'wildcard' && record.op === 'task.add'), 'wildcard edits are in the history, marked as wildcard');
		});
	});
});
