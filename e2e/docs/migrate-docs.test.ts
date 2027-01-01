// migrate-docs.ts: reports become docs of kind report, a sub plan's docs move to its root plan, what has open comments stays, and a second run does nothing.
// A plan in a project migrates into the project's docs folder, where a plan doc names its plan.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { parseDoc } from '@agent-planner/core/storage/docs-core.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-migrate-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const base = path.join(tmp, 'base');
createPlan(base, { id: 'alpha', title: 'Alpha' });
createPlan(base, { id: 'alpha-sub', title: 'Sub', subplanOf: { plan: 'alpha', task: 'a-1' } });
const alpha = path.join(base, 'plans', 'alpha');
const sub = path.join(base, 'plans', 'alpha-sub');
writeFileSync(path.join(alpha, 'plan.json'), JSON.stringify({ tasks: [{ id: 'a-1' }, { id: 'a-2' }] }));
writeFileSync(path.join(sub, 'plan.json'), JSON.stringify({ tasks: [{ id: 's-9' }] }));
const report = (title: string, task = '') => `---\ntitle: ${title}\ncreated: 2026-10-01T10:00:00Z\nsession: s-9\ntrace: tr_abcdefgh12\n${task ? `task: ${task}\n` : ''}---\n\nbody of ${title}\n`;
const write = (file: string, text: string | Uint8Array) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};
write(path.join(alpha, 'reports', '20261001-1000-old.md'), report('Old report', 'a-2'));
write(path.join(alpha, 'reports', '20261001-1000-old.assets', 'a.png'), PNG);
write(path.join(alpha, 'reports', '20261001-1000-old.history', '20261001T100000Z.md'), 'v1');
write(path.join(alpha, 'reports', 'archive', '20261001-0900-gone.md'), report('Archived report'));
write(path.join(alpha, 'reports', '20261001-1100-no-task.md'), report('No such task', 'zz-9'));
write(path.join(alpha, 'docs', 'decision.md'), '# A root plan decision\n');
write(path.join(sub, 'docs', 'sub-note.md'), '# Sub note\nhi\n');
write(path.join(sub, 'docs', 'decision.md'), '# Same name as the root plan\'s\n');
write(path.join(sub, 'docs', 'commented.md'), '# Has an open comment\n');
write(path.join(sub, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', trace: 'tr_x', doc: 'commented.md', block: 0, quote: '', text: 'open', at: '2026-10-01T00:00:00Z' })}\n`);
write(path.join(sub, 'reports', '20261002-1000-subrep.md'), report('Sub report', 's-9'));

const migrate = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'migrate-docs.ts'), ...args], { encoding: 'utf8', env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'migrator' } });
const docOf = (dir: string, name: string) => parseDoc(name, readFileSync(path.join(dir, name), 'utf8'), { plan: 'alpha' });

test('a dry run says what would move and changes nothing; a trace is required', () => {
	assert.equal(migrate().status, 2, 'a trace is required');
	const dry = migrate('--dry-run', '--trace', 'new');
	assert.equal(dry.status, 0, dry.stderr);
	assert.match(dry.stdout, /would move 6/);
	assert.ok(existsSync(path.join(alpha, 'reports', '20261001-1000-old.md')) && !existsSync(path.join(alpha, 'docs', '20261001-1000-old.md')));
});

test('reports become docs of kind report (task kept when the plan has it), with images, history and archive; sub plan docs go to the root plan', () => {
	const run = migrate('--trace', 'new');
	assert.equal(run.status, 0, run.stderr);
	const docs = path.join(alpha, 'docs');
	const old = defined(docOf(docs, '20261001-1000-old.md'), 'old');
	assert.deepEqual([old.kind, old.target, old.task, old.title, old.created, old.session, old.trace, old.body], ['report', 'task', 'alpha:a-2', 'Old report', '2026-10-01T10:00:00Z', 's-9', 'tr_abcdefgh12', 'body of Old report']);
	assert.ok(existsSync(path.join(docs, '20261001-1000-old.assets', 'a.png')) && existsSync(path.join(docs, '20261001-1000-old.history', '20261001T100000Z.md')));
	assert.equal(docOf(docs, '20261001-1100-no-task.md')?.target, 'plan', 'a report whose task is gone follows the plan');
	assert.ok(existsSync(path.join(docs, 'archive', '20261001-0900-gone.md')), 'the archive moves too');
	assert.equal(readFileSync(path.join(docs, 'decision.md'), 'utf8'), '# A root plan decision\n', 'a root plan\'s own doc is left as it is');
	const note = defined(docOf(docs, 'sub-note.md'), 'note');
	assert.deepEqual([note.target, note.task, note.title, note.kind], ['task', 'alpha:a-1', 'Sub note', 'decision'], 'a sub plan doc follows the task its sub plan hangs off');
	assert.deepEqual(docOf(docs, 'alpha-sub-decision.md')?.task, 'alpha:a-1', 'a name taken in the root plan gets the sub plan id as a prefix');
	assert.equal(docOf(docs, '20261002-1000-subrep.md')?.task, 'alpha-sub:s-9', 'a sub plan report keeps its own task');
	assert.ok(!existsSync(path.join(alpha, 'reports')), 'the empty reports folder is gone');
});

test('a sub plan doc with an open comment stays, and a second run moves nothing more', () => {
	assert.ok(existsSync(path.join(sub, 'docs', 'commented.md')) && !existsSync(path.join(alpha, 'docs', 'commented.md')));
	const again = migrate('--trace', 'new');
	assert.match(again.stdout, /nothing to move/);
	assert.match(again.stdout, /commented\.md has 1 open comment/);
});

test('a plan in a project migrates into projects/<id>/docs/: a report with no task becomes a plan doc naming the plan; nothing lands in plans/<root>/docs/', () => {
	const projectBase = path.join(tmp, 'project-base');
	createPlan(projectBase, { id: 'gamma', title: 'Gamma' });
	createPlan(projectBase, { id: 'gamma-sub', title: 'Gamma sub', subplanOf: { plan: 'gamma', task: 'g-1' } });
	createProject(projectBase, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
	addPlans(projectBase, 'apd', ['gamma'], { session: 'sess-1', trace: 'tr_abcdefgh1' });
	const gamma = path.join(projectBase, 'plans', 'gamma');
	const gammaSub = path.join(projectBase, 'plans', 'gamma-sub');
	const projectDocs = path.join(projectBase, 'projects', 'apd', 'docs');
	writeFileSync(path.join(gamma, 'plan.json'), JSON.stringify({ tasks: [{ id: 'g-1' }] }));
	write(path.join(gamma, 'reports', '20261003-1000-plain.md'), report('Plain report'));
	write(path.join(gamma, 'reports', '20261003-1000-plain.assets', 'a.png'), PNG);
	write(path.join(gamma, 'reports', '20261003-1100-tasked.md'), report('Tasked report', 'g-1'));
	write(path.join(gammaSub, 'docs', 'sub-note.md'), '# Gamma sub note\nhi\n');
	write(path.join(projectDocs, 'taken.md'), '---\ntitle: Already here\nkind: decision\ntarget: project\ncreated: 2026-10-01T00:00:00Z\n---\n\nproject doc\n');
	write(path.join(gammaSub, 'docs', 'taken.md'), '# Same name as the project doc\n');
	const run = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'migrate-docs.ts'), '--trace', 'new'], { encoding: 'utf8', env: { ...process.env, AGENT_PLANNER_DATA: projectBase, DASHBOARD_PLANS_BASE: projectBase, CLAUDE_CODE_SESSION_ID: 'migrator' } });
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.stdout, /gamma: 20261003-1000-plain\.md -> project apd \(plan gamma\)/);
	const inProject = (name: string) => parseDoc(name, readFileSync(path.join(projectDocs, name), 'utf8'), { project: 'apd' });
	const plain = defined(inProject('20261003-1000-plain.md'), 'the plain report');
	assert.deepEqual([plain.kind, plain.target, plain.plan, plain.task], ['report', 'plan', 'gamma', '']);
	assert.ok(existsSync(path.join(projectDocs, '20261003-1000-plain.assets', 'a.png')), 'its images moved with it');
	assert.deepEqual([inProject('20261003-1100-tasked.md')?.target, inProject('20261003-1100-tasked.md')?.task], ['task', 'gamma:g-1']);
	assert.deepEqual([inProject('sub-note.md')?.target, inProject('sub-note.md')?.task], ['task', 'gamma:g-1'], 'a sub plan doc follows its task, in the project');
	assert.equal(inProject('gamma-sub-taken.md')?.task, 'gamma:g-1', 'a name taken in the project folder gets the sub plan id as a prefix');
	assert.equal(inProject('taken.md')?.target, 'project', 'the project doc is left as it is');
	assert.ok(!existsSync(path.join(gamma, 'docs', '20261003-1000-plain.md')) && !existsSync(path.join(gamma, 'docs', 'sub-note.md')), 'nothing in the root plan\'s own docs/');
});
