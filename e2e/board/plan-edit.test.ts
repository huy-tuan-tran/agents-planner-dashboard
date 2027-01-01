// plan.ts structural edits: task add/edit/split/remove/rename/move, apply (atomic), markers, show/tasks,
// note, validation, --dry-run, and the trace rules. Runs the real CLI against a temp plan.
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
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-planedit-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const task = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, wave: null, phase: 'Phase 5', title: `Task ${id}`, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'pending', outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-01-01T00:00:00.000Z', ...extra });
const basePlan = () => ({ planFile: '.agents/plans/alpha.md', tasks: [task('4-1', { phase: 'Phase 4', status: 'done' }), task('5-1', { status: 'done' }), task('5-2', { depends_on: ['5-1'] }), task('5-3', { depends_on: ['5-2'] }), task('5-4', { depends_on: ['5-2', '5-3'] })] });
const MD = ['# Alpha', '', '## Phases', '', '### Phase 4: Canvas', '', '| # | Task | Output |', '|---|---|---|', '| 4-1 | Task 4-1 | stuff |', '', '### Phase 5: Cleanup', '', '| # | Task | Owner | Status |', '| --- | --- | --- | --- |', '| 5-1 | Task 5-1 | MAIN | done |', '', '## Progress Log', '', '### 2026-01-01', '', '- start', ''].join('\n');

describe('the CLI', () => {
	let dir: string;
	let md: string;
	const env = () => {
		const e: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo, CLAUDE_CODE_SESSION_ID: 'edit-session' };
		for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete e[key];
		return e;
	};
	let base: string;
	let repo: string;
	const run = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: env() });
	const read = (file: string) => readFileSync(path.join(dir, file), 'utf8');
	const planJson = () => parseJson<PlanManifest>(read('plan.json'));
	const stateJson = () => parseJson<PlanState>(read('state.json'));
	const snapshot = () => [read('plan.json'), read('state.json'), readFileSync(md, 'utf8')].join('\u0000');

	beforeEach(() => {
		base = mkdtempSync(path.join(tmp, 'base-'));
		repo = mkdtempSync(path.join(tmp, 'repo-'));
		mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
		md = path.join(repo, '.agents', 'plans', 'alpha.md');
		writeFileSync(md, MD);
		dir = createPlan(base, { id: 'alpha', title: 'Alpha', planFile: '.agents/plans/alpha.md' });
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(basePlan(), null, 2));
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ meta: {}, tasks: basePlan().tasks.map((entry, i) => ({ id: entry.id, order: i + 1, phase: entry.phase, title: entry.title, owner: entry.owner, status: entry.status, note: '', updatedAt: 'x' })), findings: [], log: [] }, null, 2));
	});

	test('task add: all fields, state.json and history in step; waiting-user round-trips; refused without a trace', () => {
		const noTrace = run('task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', 'Nine');
		assert.equal(noTrace.status, 2);
		assert.match(noTrace.stderr, /missing trace id/);
		const ok = run('task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', 'Nine', '--owner', 'user', '--depends', '5-3,5-4', '--gate', 'g1', '--gate', 'g2', '--path', 'src/x', '--spec', 'p5.md', '--status', 'waiting-user', '--note', 'ask the user', '--trace', 'new');
		assert.equal(ok.status, 0, ok.stderr);
		const added = defined(planJson().tasks.find((entry) => entry.id === '5-9'), 'added');
		assert.deepEqual([added.depends_on, added.acceptance_gates, added.owned_paths, added.spec_file, added.status, added.outcome], [['5-3', '5-4'], ['g1', 'g2'], ['src/x'], 'p5.md', 'waiting-user', 'ask the user']);
		const row = defined(stateJson().tasks.find((entry) => entry.id === '5-9'), 'row');
		assert.deepEqual([row.status, row.note, row.order, row.owner], ['waiting-user', 'ask the user', 6, 'user'], 'joins the end of Phase 5, so it is the 6th task');
		const history = parseJsonLines<{ op: string; id?: string; session?: string; plan?: string }>(read('history.jsonl')).at(-1);
		assert.deepEqual([history?.op, history?.id, history?.session, history?.plan], ['task.add', '5-9', 'edit-session', 'alpha']);
		assert.match(readFileSync(md, 'utf8'), /\[plan\.ts\] task add 5-9/, 'a Progress Log line was added');
	});

	test('validation failures exit 2 with a clear message and change nothing', () => {
		const before = snapshot();
		const cases: [string[], RegExp][] = [
			[['task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', 'T', '--depends', 'ghost', '--trace', 'new'], /unknown depends_on id "ghost"/],
			[['task', 'add', '--id', '5-1', '--phase', 'Phase 5', '--title', 'T', '--trace', 'new'], /duplicate task id "5-1"/],
			[['task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', '', '--trace', 'new'], /empty title/],
			[['task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', 'T', '--status', 'bogus', '--trace', 'new'], /bad status "bogus"/],
			[['task', 'edit', '5-1', '--depends', '5-4', '--trace', 'new'], /dependency cycle/],
			[['task', 'edit', '5-1', '--trace', 'new'], /nothing to change/],
			[['task', 'remove', '5-2', '--trace', 'new'], /depend on it|depends on it/],
			[['task', 'edit', 'zzz', '--title', 'x', '--trace', 'new'], /no task matches "zzz"/],
			[['task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', 'T', '--bogus', 'x', '--trace', 'new'], /unknown flag --bogus/],
		];
		for (const [args, pattern] of cases) {
			const result = run(...args);
			assert.equal(result.status, 2, args.join(' '));
			assert.match(result.stderr, pattern);
		}
		assert.equal(snapshot(), before, 'no file changed');
	});

	test('task edit, rename, move, remove --rewire-to, split (inline and from a file)', () => {
		assert.equal(run('task', 'edit', '5-3', '--title', 'Renamed title', '--owner', 'Bo', '--status', 'running', '--gate', 'only', '--trace', 'new').status, 0);
		const edited = defined(planJson().tasks.find((entry) => entry.id === '5-3'), 'edited');
		assert.deepEqual([edited.title, edited.owner, edited.status, edited.acceptance_gates], ['Renamed title', 'Bo', 'running', ['only']]);
		assert.equal(stateJson()?.tasks.find((entry) => entry.id === '5-3')?.title, 'Renamed title');
		assert.equal(run('task', 'rename', '5-3', '5-three', '--trace', 'new').status, 0);
		assert.deepEqual(planJson()?.tasks.find((entry) => entry.id === '5-4')?.depends_on, ['5-2', '5-three']);
		assert.ok(stateJson().tasks.some((entry) => entry.id === '5-three'));
		assert.equal(run('task', 'move', '5-4', '--before', '5-2', '--trace', 'new').status, 0, 'order is only display order: moving before a dependency is allowed');
	});

	test('task move reorders plan.json and state.json order; remove with --rewire-to', () => {
		assert.equal(run('task', 'move', '5-3', '--after', '5-4', '--trace', 'new').status, 0);
		assert.deepEqual(planJson().tasks.map((entry) => entry.id), ['4-1', '5-1', '5-2', '5-4', '5-3']);
		assert.deepEqual(stateJson().tasks.map((entry) => [entry.id, entry.order]), [['4-1', 1], ['5-1', 2], ['5-2', 3], ['5-4', 4], ['5-3', 5]]);
		assert.equal(run('task', 'remove', '5-2', '--trace', 'new').status, 2);
		assert.equal(run('task', 'remove', '5-2', '--rewire-to', '5-1', '--trace', 'new').status, 0);
		const plan = planJson();
		assert.deepEqual(plan.tasks.find((entry) => entry.id === '5-4')?.depends_on, ['5-1', '5-3']);
		assert.ok(!stateJson().tasks.some((entry) => entry.id === '5-2'), 'the state.json row is gone too');
	});

	test('task split from inline JSON and from a file', () => {
		const inline = run('task', 'split', '5-2', '--into', JSON.stringify([{ title: 'A' }, { id: '5-2b', title: 'B', depends_on: ['5-2'] }]), '--trace', 'new');
		assert.equal(inline.status, 0, inline.stderr);
		assert.deepEqual(planJson()?.tasks.find((entry) => entry.id === '5-3')?.depends_on, ['5-2b']);
		const file = path.join(tmp, 'split.json');
		writeFileSync(file, JSON.stringify([{ title: 'B1' }, { id: '5-2b2', title: 'B2' }]));
		const fromFile = run('task', 'split', '5-2b', '--into', file, '--trace', 'new');
		assert.equal(fromFile.status, 0, fromFile.stderr);
		assert.ok(planJson().tasks.some((entry) => entry.id === '5-2b2'));
		assert.equal(run('task', 'split', '5-2', '--into', '[{"title":"only one"}]', '--trace', 'new').status, 2);
	});

	test('--dry-run prints a diff for each file and writes nothing', () => {
		const before = snapshot();
		const result = run('task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', 'Dry', '--dry-run', '--trace', 'new');
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /dry run: task add 5-9 \(nothing was written\)/);
		assert.match(result.stdout, /--- plan\.json/);
		assert.match(result.stdout, /\+\s+"id": "5-9"/);
		assert.match(result.stdout, /--- state\.json/);
		assert.match(result.stdout, /\+.*Dry/);
		assert.equal(snapshot(), before);
		assert.throws(() => read('history.jsonl'), /ENOENT/, 'no history written');
	});

	test('apply: a batch lands atomically; one bad operation leaves every file unchanged', () => {
		const good = path.join(tmp, 'good.json');
		writeFileSync(good, JSON.stringify({ ops: [{ op: 'add', id: '5-6', phase: 'Phase 5', title: 'Six', depends_on: ['5-4'] }, { op: 'edit', id: '5-2', owner: 'Zed' }, { op: 'remove', id: '5-4', rewireTo: '5-3' }] }));
		const applied = run('apply', good, '--trace', 'new');
		assert.equal(applied.status, 0, applied.stderr);
		const plan = planJson();
		assert.deepEqual(plan.tasks.map((entry) => entry.id), ['4-1', '5-1', '5-2', '5-3', '5-6']);
		assert.deepEqual(plan.tasks.find((entry) => entry.id === '5-6')?.depends_on, ['5-3'], 'the removal rewired the dependency of the task added just before it');
	});

	test('apply rejects a batch whose final plan is invalid, and changes nothing', () => {
		const before = snapshot();
		const bad = path.join(tmp, 'bad.json');
		writeFileSync(bad, JSON.stringify({ ops: [{ op: 'add', id: '5-6', phase: 'Phase 5', title: 'Fine' }, { op: 'edit', id: '5-2', owner: 'Zed' }, { op: 'add', id: '5-7', phase: 'Phase 5', title: 'Broken', depends_on: ['nope'] }] }));
		const result = run('apply', bad, '--trace', 'new');
		assert.equal(result.status, 2);
		assert.match(result.stderr, /unknown depends_on id "nope"/);
		assert.equal(snapshot(), before, 'all or nothing: the first two valid operations were not applied');
		const failing = path.join(tmp, 'failing-op.json');
		writeFileSync(failing, JSON.stringify({ ops: [{ op: 'add', id: '5-6', phase: 'Phase 5', title: 'Fine' }, { op: 'remove', id: 'ghost' }] }));
		const second = run('apply', failing, '--trace', 'new');
		assert.equal(second.status, 2);
		assert.match(second.stderr, /operation 2 \(remove ghost\): unknown task id "ghost"/);
		assert.equal(snapshot(), before);
		assert.equal(run('apply', path.join(tmp, 'missing.json'), '--trace', 'new').status === 0, false);
	});

	test('markers init wraps the Owner/Status table; later edits and set keep it in step; other-column tables are refused', () => {
		const refuse = run('markers', 'init', '--phase', 'Phase 4', '--trace', 'new');
		assert.equal(refuse.status, 2);
		assert.match(refuse.stderr, /only a "# \| Task \| Owner \| Status" table/);
		assert.equal(run('markers', 'init', '--phase', 'Phase 5', '--dry-run', '--trace', 'new').status, 0);
		assert.ok(!readFileSync(md, 'utf8').includes('plan:phase'), 'dry run wrote nothing');
		assert.equal(run('markers', 'init', '--phase', 'Phase 5', '--trace', 'new').status, 0);
		let text = readFileSync(md, 'utf8');
		assert.match(text, /<!-- plan:phase:Phase 5 -->\n\| # \| Task \| Owner \| Status \|\n\| --- \| --- \| --- \| --- \|\n\| 5-1 \| Task 5-1 \| MAIN \| done \|\n\| 5-2 \|[^\n]*\n[\s\S]*<!-- \/plan:phase -->/, 'regenerated from plan.json (all four Phase 5 tasks)');
		assert.equal(run('markers', 'init', '--phase', 'Phase 5', '--trace', 'new').status, 2, 'already marked');
		assert.equal(run('task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', 'Added later', '--trace', 'new').status, 0);
		assert.match(readFileSync(md, 'utf8'), /\| 5-9 \| Added later \| {2}\| pending \|/);
		assert.equal(run('set', '5-9', 'waiting-user', 'ask', '--trace', 'new').status, 0);
		assert.match(readFileSync(md, 'utf8'), /\| 5-9 \| Added later \| {2}\| waiting-user \|/, '`set` refreshes the table too');
		text = readFileSync(md, 'utf8');
		writeFileSync(md, text.replace('| 5-9 | Added later |  | waiting-user |', '| 5-9 | hand edited drift |  | done |'));
		assert.equal(run('markers', 'sync', '--trace', 'new').status, 0);
		assert.match(readFileSync(md, 'utf8'), /\| 5-9 \| Added later/, 'sync repairs drift');
	});

	test('show, tasks (filters, --json) read without a trace; note appends to the log and the Progress Log', () => {
		const show = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', 'show', '5-2'], { encoding: 'utf8', env: { ...env(), CLAUDE_CODE_SESSION_ID: '' } });
		assert.equal(show.status, 0, show.stderr);
		assert.match(show.stdout, /"id": "5-2"/);
		assert.match(show.stdout, /depended on by: 5-3, 5-4/);
		assert.equal(run('show', 'ghost').status, 2);
		const phase5 = run('tasks', '--phase', 'Phase 5', '--status', 'pending');
		assert.deepEqual(phase5.stdout.trim().split('\n').map((line) => line.split('\t')[0]), ['5-2', '5-3', '5-4']);
		assert.deepEqual(parseJson<ManifestTask[]>(run('tasks', '--owner', 'MAIN', '--status', 'done', '--json').stdout).map((entry) => entry.id), ['4-1', '5-1']);
		assert.equal(run('tasks', '--status', 'blocked').stdout.trim(), '(no tasks match)');
		const note = run('note', 'decision', 'Split phase five into 13 tasks', '--trace', 'new');
		assert.equal(note.status, 0, note.stderr);
		assert.equal(stateJson()?.log[0]?.text, 'Split phase five into 13 tasks');
		assert.match(readFileSync(md, 'utf8'), /\[plan\.ts note:decision\] Split phase five into 13 tasks/);
		assert.equal(run('note', 'decision').status, 2);
	});

	test('--spec: a plain name is a file in specs/; an existing .md path is copied to specs/<task>.md and that name stored; any other path is refused and nothing is written', () => {
		const outside = path.join(repo, 'drafts');
		mkdirSync(outside, { recursive: true });
		writeFileSync(path.join(outside, 't1.md'), '# 5-9: the outside spec\n');
		writeFileSync(path.join(outside, 'notes.txt'), 'not markdown');

		const added = run('task', 'add', '--id', '5-9', '--phase', 'Phase 5', '--title', 'Nine', '--spec', path.join(outside, 't1.md'), '--trace', 'new');
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /spec of task 5-9: copied .*drafts\/t1\.md to specs\/5-9\.md, stored as "5-9\.md"/);
		assert.equal(planJson().tasks.find((entry) => entry.id === '5-9')?.spec_file, '5-9.md');
		const shown = run('spec', '5-9');
		assert.equal(shown.status, 0, shown.stderr);
		assert.match(shown.stdout, /# 5-9: the outside spec/);

		const before = snapshot();
		for (const bad of [path.join(outside, 'notes.txt'), path.join(outside, 'missing.md'), outside]) {
			const refused = run('task', 'edit', '5-2', '--spec', bad, '--trace', 'new');
			assert.equal(refused.status, 2, bad);
			assert.match(refused.stderr, /task 5-2: spec ".*" is a path but not an existing \.md file/);
		}
		assert.equal(snapshot(), before, 'nothing was written');
		assert.ok(!existsSync(path.join(dir, 'specs', '5-2.md')));

		assert.equal(run('task', 'edit', '5-2', '--spec', 'plain.md', '--trace', 'new').status, 0);
		assert.equal(planJson().tasks.find((entry) => entry.id === '5-2')?.spec_file, 'plain.md', 'a plain name keeps its meaning');

		const dry = run('task', 'edit', '5-3', '--spec', path.join(outside, 't1.md'), '--dry-run', '--trace', 'new');
		assert.match(dry.stdout, /\(on write: spec of task 5-3: copies .* to specs\/5-3\.md/);
		assert.ok(!existsSync(path.join(dir, 'specs', '5-3.md')), 'a dry run copies nothing');

		const applyFile = path.join(outside, 'ops.json');
		writeFileSync(applyFile, JSON.stringify({ ops: [{ op: 'edit', id: '5-3', spec: path.join(outside, 't1.md') }, { op: 'add', id: '5-10', phase: 'Phase 5', title: 'Ten', spec_file: path.join(outside, 't1.md') }] }));
		const applied = run('apply', applyFile, '--trace', 'new');
		assert.equal(applied.status, 0, applied.stderr);
		assert.deepEqual(['5-3', '5-10'].map((id) => planJson().tasks.find((entry) => entry.id === id)?.spec_file), ['5-3.md', '5-10.md']);
		assert.match(run('spec', '5-10').stdout, /the outside spec/);
		writeFileSync(applyFile, JSON.stringify({ ops: [{ op: 'edit', id: '5-4', spec: path.join(outside, 'notes.txt') }] }));
		const before2 = snapshot();
		assert.equal(run('apply', applyFile, '--trace', 'new').status, 2);
		assert.equal(snapshot(), before2);
	});
});
