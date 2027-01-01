// Docs live in the project (packages/core/src/storage/{doc-store,docs-core,project-docs}.ts): where a plan's docs are resolved, the `project`
// target and the `plan:` / `movedFrom:` fields, and the docs moving with membership (add, move, remove, delete, restore): history, images and
// archive kept, a taken name suffixed and recorded, the old name given back, a doc with an open comment refused. The CLIs run in
// e2e/projects/project-docs-cli.test.ts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { docsHomeOf, findDoc, planDocsDir, projectDocsDir, readDocs, resolveDocTarget } from '@agent-planner/core/storage/doc-store.ts';
import { buildDoc, checkDocName, parseDoc } from '@agent-planner/core/storage/docs-core.ts';
import { createPlan, extraPlanDir, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { applyDocMoves, planDocMoves } from '@agent-planner/core/storage/project-docs.ts';
import { addPlans, createProject, deleteDocRefusals, deleteProject, movePlan, readProject, removePlans, restoreProject } from '@agent-planner/core/storage/projects.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { PNG } from '@agent-planner/test-support/png.ts';
import { defined, succeeded } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-docs-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const doc = (title: string, extra: Partial<Parameters<typeof buildDoc>[0]> = {}) => buildDoc({ title, body: `${title} body`, ...extra });

/**
 * Plans alpha (task 1, sub plan "sub" under it) and beta, project apd. Alpha's docs/: notes.md with history and images, a task doc of its sub
 * plan, an archived doc with images, a legacy file and the generated Plan view. Beta's docs/: its own notes.md.
 */
function world(): string {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	for (const id of ['alpha', 'beta']) createPlan(base, { id, title: id });
	const manifest: PlanManifest = { tasks: [{ id: '1', status: 'pending', title: 'One' }] };
	writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'plan.json'), JSON.stringify(manifest));
	createPlan(base, { id: 'sub', title: 'Sub', subplanOf: { plan: 'alpha', task: '1' } });
	writeFileSync(path.join(extraPlanDir(base, 'sub'), 'plan.json'), JSON.stringify(manifest));
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	const alpha = planDocsDir(base, 'alpha');
	writeFileSync(path.join(alpha, 'notes.md'), doc('Alpha notes'));
	mkdirSync(path.join(alpha, 'notes.history'), { recursive: true });
	writeFileSync(path.join(alpha, 'notes.history', '20261101T000000Z.md'), doc('Alpha notes, first'));
	mkdirSync(path.join(alpha, 'notes.assets'), { recursive: true });
	writeFileSync(path.join(alpha, 'notes.assets', 'shot.png'), PNG);
	writeFileSync(path.join(alpha, 'sub-task.md'), doc('Sub task doc', { target: 'task', task: 'sub:1' }));
	mkdirSync(path.join(alpha, 'archive', 'old.assets'), { recursive: true });
	writeFileSync(path.join(alpha, 'archive', 'old.md'), doc('Old one'));
	writeFileSync(path.join(alpha, 'archive', 'old.assets', 'a.png'), PNG);
	writeFileSync(path.join(alpha, 'legacy.md'), '# A legacy file\n\nno metadata');
	writeFileSync(path.join(alpha, 'plan-status.md'), '# Plan view');
	writeFileSync(path.join(planDocsDir(base, 'beta'), 'notes.md'), doc('Beta notes'));
	return base;
}

const docsOf = (dir: string, project = 'apd') => readDocs(dir, { project }).map((entry) => [entry.name, entry.target, entry.plan || entry.task, entry.movedFrom]);

describe('the doc model', () => {
	test('a project doc, and a plan doc in a project folder that names its plan; movedFrom round-trips', () => {
		const text = doc('Plan doc', { target: 'plan', plan: 'alpha', movedFrom: 'alpha/notes.md' });
		assert.match(text, /^target: plan\nplan: alpha\n/m);
		const parsed = parseDoc('x.md', text, { project: 'apd' });
		assert.deepEqual([parsed?.target, parsed?.plan, parsed?.movedFrom], ['plan', 'alpha', 'alpha/notes.md']);
		assert.equal(parseDoc('x.md', doc('No plan named', { target: 'plan' }), { project: 'apd' })?.target, 'project', 'a plan doc in a project folder must name its plan');
		assert.equal(parseDoc('x.md', '# legacy', { project: 'apd' })?.target, 'project');
		assert.deepEqual([parseDoc('x.md', doc('Mine'), { plan: 'alpha' })?.plan, parseDoc('x.md', doc('P', { target: 'project' }), { plan: 'alpha' })?.target], ['alpha', 'plan'], 'in a plan folder the folder says the plan');
		assert.throws(() => doc('Bad', { target: 'task', task: 'alpha:1', plan: 'alpha' }), /only a plan doc names its plan/);
		assert.throws(() => doc('Bad', { movedFrom: '../x.md' }), /movedFrom/);
		assert.equal(parseDoc('x.md', doc('Odd', { target: 'project' }).replace('target: project', 'target: project\nmovedFrom: ../../etc'), { project: 'apd' })?.movedFrom, '', 'an invalid movedFrom is read as none');
	});

	test('docsHomeOf and resolveDocTarget: a plan in a project resolves to the project folder, with target = that plan', () => {
		const base = world();
		assert.deepEqual(docsHomeOf(base, 'alpha'), { dir: planDocsDir(base, 'alpha'), project: '', storedOn: 'alpha' });
		addPlans(base, 'apd', ['alpha'], CALLER);
		assert.deepEqual(docsHomeOf(base, 'sub'), { dir: projectDocsDir(base, 'apd'), project: 'apd', storedOn: 'project:apd' }, 'a sub plan through its root plan');
		const plan = succeeded(resolveDocTarget(base, { activePlan: 'sub' }));
		assert.deepEqual([plan.target, plan.plan, plan.dir, plan.storedOn], ['plan', 'alpha', projectDocsDir(base, 'apd'), 'project:apd']);
		const project = succeeded(resolveDocTarget(base, { project: 'apd' }));
		assert.deepEqual([project.target, project.plan, project.project], ['project', '', 'apd']);
		const task = succeeded(resolveDocTarget(base, { project: 'apd', task: 'sub:1' }));
		assert.deepEqual([task.target, task.task, task.dir], ['task', 'sub:1', projectDocsDir(base, 'apd')]);
		assert.deepEqual(resolveDocTarget(base, { project: 'apd', task: 'beta:1' }), { ok: false, error: 'plan "beta" has no task "1"' });
		assert.equal(resolveDocTarget(base, { project: 'nope' }).ok, false);
		assert.equal(succeeded(resolveDocTarget(base, { activePlan: 'beta' })).dir, planDocsDir(base, 'beta'), 'a plan in no project: as today');
	});
});

describe('docs move with membership', () => {
	test('add moves every doc (history, images, archive) into the project, a plan doc naming its plan; the Plan view stays', () => {
		const base = world();
		const { docMoves } = addPlans(base, 'apd', ['alpha'], CALLER);
		const project = projectDocsDir(base, 'apd');
		assert.deepEqual(docMoves[0]?.moves.map((move) => [move.archived ? `archive/${move.name}` : move.name, move.toName]).sort(), [['archive/old.md', 'old.md'], ['legacy.md', 'legacy.md'], ['notes.md', 'notes.md'], ['sub-task.md', 'sub-task.md']]);
		assert.deepEqual(docsOf(project).sort(), [['legacy.md', 'plan', 'alpha', ''], ['notes.md', 'plan', 'alpha', ''], ['sub-task.md', 'task', 'sub:1', '']]);
		assert.ok(existsSync(path.join(project, 'notes.history', '20261101T000000Z.md')), 'history kept');
		assert.ok(existsSync(path.join(project, 'notes.assets', 'shot.png')), 'images kept');
		assert.equal(findDoc(path.join(project, 'archive'), 'old', { project: 'apd' })?.plan, 'alpha', 'the archive moves too');
		assert.ok(existsSync(path.join(project, 'archive', 'old.assets', 'a.png')));
		assert.equal(findDoc(project, 'legacy', { project: 'apd' })?.body.trim(), '# A legacy file\n\nno metadata', 'a legacy file gets metadata, its text kept');
		const left = planDocsDir(base, 'alpha');
		assert.ok(existsSync(path.join(left, 'plan-status.md')));
		assert.ok(!existsSync(path.join(left, 'notes.md')) && !existsSync(path.join(left, 'notes.history')) && !existsSync(path.join(left, 'archive', 'old.md')));
	});

	test('a name already taken gets -<plan id> and movedFrom, also between two plans joining at once', () => {
		const base = world();
		addPlans(base, 'apd', ['alpha', 'beta'], CALLER);
		const project = projectDocsDir(base, 'apd');
		assert.deepEqual(docsOf(project).filter(([name]) => String(name).startsWith('notes')).sort(), [['notes-beta.md', 'plan', 'beta', 'beta/notes.md'], ['notes.md', 'plan', 'alpha', '']]);
	});

	test('remove takes back the docs about the plan and its sub plans, with their old names; the project\'s own docs stay', () => {
		const base = world();
		addPlans(base, 'apd', ['alpha', 'beta'], CALLER);
		const project = projectDocsDir(base, 'apd');
		writeFileSync(path.join(project, 'overview.md'), doc('Overview', { target: 'project' }));
		const { docMoves } = removePlans(base, 'apd', ['beta', 'alpha'], CALLER);
		assert.deepEqual(docMoves.map((docs) => [docs.plan, docs.moves.map((move) => `${move.name}->${move.toName}`).sort()]), [['beta', ['notes-beta.md->notes.md']], ['alpha', ['legacy.md->legacy.md', 'notes.md->notes.md', 'old.md->old.md', 'sub-task.md->sub-task.md']]]);
		assert.deepEqual(docsOf(project), [['overview.md', 'project', '', '']]);
		const beta = findDoc(planDocsDir(base, 'beta'), 'notes', { plan: 'beta' });
		assert.deepEqual([beta?.title, beta?.movedFrom], ['Beta notes', ''], 'its old name back, no longer moved');
		assert.ok(existsSync(path.join(planDocsDir(base, 'alpha'), 'notes.assets', 'shot.png')));
		assert.ok(existsSync(path.join(planDocsDir(base, 'alpha'), 'archive', 'old.assets', 'a.png')));
	});

	test('move carries the docs about the plan to the other project; delete and restore carry them out and back in', () => {
		const base = world();
		createProject(base, { id: 'other', title: 'Other', ...CALLER });
		addPlans(base, 'apd', ['alpha'], CALLER);
		writeFileSync(path.join(projectDocsDir(base, 'apd'), 'overview.md'), doc('Overview', { target: 'project' }));
		movePlan(base, 'alpha', 'other', CALLER);
		assert.deepEqual(docsOf(projectDocsDir(base, 'apd')), [['overview.md', 'project', '', '']]);
		assert.deepEqual(docsOf(projectDocsDir(base, 'other'), 'other').map(([name]) => name).sort(), ['legacy.md', 'notes.md', 'sub-task.md']);
		const { movedTo } = deleteProject(base, 'other', CALLER);
		assert.ok(existsSync(path.join(planDocsDir(base, 'alpha'), 'notes.md')), 'delete takes the plan\'s docs out with it');
		const restored = restoreProject(base, path.basename(movedTo), CALLER);
		assert.deepEqual(restored.plans, ['alpha']);
		assert.ok(existsSync(path.join(projectDocsDir(base, 'other'), 'notes.md')), 'restore brings them back in');
	});

	test('a doc with an open comment does not move: the whole change is refused, nothing written', () => {
		const base = world();
		writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'notes.md', block: 0, quote: '', text: 'fix this', at: '2026-11-23T00:00:00Z' })}\n`);
		assert.throws(() => addPlans(base, 'apd', ['alpha', 'beta'], CALLER), /doc notes\.md has an open comment: answer it/);
		assert.ok(existsSync(path.join(planDocsDir(base, 'alpha'), 'notes.md')));
		assert.ok(!existsSync(path.join(projectDocsDir(base, 'apd'), 'notes.md')), 'beta did not move either');
		writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'comments.jsonl'), `${readFileSync(path.join(extraPlanDir(base, 'alpha'), 'comments.jsonl'), 'utf8')}${JSON.stringify({ type: 'resolve', id: 'c_1', note: 'done', at: '2026-11-23T00:01:00Z' })}\n`);
		assert.deepEqual(addPlans(base, 'apd', ['alpha'], CALLER).added, ['alpha'], 'answered: it moves');
	});
});

describe('moves that cannot strand or spoil a doc (review fixes)', () => {
	const PROJECT = (base: string) => projectDocsDir(base, 'apd');

	test('applyDocMoves is all or nothing: a step that fails puts every doc back as it was, text included', () => {
		const base = world();
		const planned = succeeded(planDocMoves(base, 'alpha', '', 'apd'));
		const before = readFileSync(path.join(planDocsDir(base, 'alpha'), 'notes.md'), 'utf8');
		let calls = 0;
		const failing = (from: string, to: string) => {
			calls += 1;
			if (calls === 4) throw new Error('injected rename failure');
			renameSync(from, to);
		};
		assert.throws(() => applyDocMoves(planned, { rename: failing }), /injected rename failure/);
		const alpha = planDocsDir(base, 'alpha');
		for (const file of ['notes.md', 'notes.assets/shot.png', 'notes.history/20261101T000000Z.md', 'sub-task.md', 'legacy.md', 'archive/old.md']) assert.ok(existsSync(path.join(alpha, file)), `${file} is back`);
		assert.equal(readFileSync(path.join(alpha, 'notes.md'), 'utf8'), before, 'its text as it was');
		assert.equal(readFileSync(path.join(alpha, 'legacy.md'), 'utf8'), '# A legacy file\n\nno metadata');
		assert.deepEqual(readDocs(PROJECT(base), { project: 'apd' }), []);
	});

	test('a failure halfway through add leaves no plan in the project and no doc in its folder (docs move first, the field last)', () => {
		const base = world();
		// archive/ is a file where the archived doc must go: alpha's own docs move, then its archived one cannot.
		mkdirSync(PROJECT(base), { recursive: true });
		writeFileSync(path.join(PROJECT(base), 'archive'), 'not a folder');
		assert.throws(() => addPlans(base, 'apd', ['beta', 'alpha'], CALLER));
		for (const plan of ['alpha', 'beta']) assert.equal(readPlanMeta(extraPlanDir(base, plan)).project, '', `${plan} is in no project`);
		assert.ok(existsSync(path.join(planDocsDir(base, 'beta'), 'notes.md')), 'beta, moved before the failure, is back');
		assert.ok(existsSync(path.join(planDocsDir(base, 'alpha'), 'notes.md')) && existsSync(path.join(planDocsDir(base, 'alpha'), 'archive', 'old.md')));
		assert.deepEqual(readDocs(PROJECT(base), { project: 'apd' }), []);
	});

	test('delete names the plans\' docs that could not move back before anything is written', () => {
		const base = world();
		addPlans(base, 'apd', ['alpha'], CALLER);
		writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'notes.md', block: 0, quote: '', text: 'fix', at: '2026-11-23T00:00:00Z' })}\n`);
		assert.deepEqual(deleteDocRefusals(base, 'apd').map((line) => line.split(':')[0]), ['plan alpha']);
		assert.match(defined(deleteDocRefusals(base, 'apd')[0], 'the refusal'), /doc notes\.md has an open comment/);
		assert.throws(() => deleteProject(base, 'apd', CALLER), /open comment/);
		assert.ok(existsSync(path.join(PROJECT(base), 'notes.md')), 'nothing moved');
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, 'apd');
	});

	test('a doc keeps its format: an old name of another format in movedFrom is ignored', () => {
		const base = world();
		addPlans(base, 'apd', ['beta'], CALLER);
		writeFileSync(path.join(PROJECT(base), 'page.md'), doc('Page', { target: 'plan', plan: 'beta', movedFrom: 'beta/page.html' }));
		removePlans(base, 'apd', ['beta'], CALLER);
		assert.ok(existsSync(path.join(planDocsDir(base, 'beta'), 'page.md')));
		assert.ok(!existsSync(path.join(planDocsDir(base, 'beta'), 'page.html')), 'never an .md doc as an .html page');
	});

	test('the -<plan> suffix shortens a long name so it still is a doc name; the doc stays readable', () => {
		const base = world();
		const long = `${'n'.repeat(99)}.md`;
		mkdirSync(PROJECT(base), { recursive: true });
		writeFileSync(path.join(PROJECT(base), long), doc('Taken', { target: 'project' }));
		writeFileSync(path.join(planDocsDir(base, 'beta'), long), doc('Beta long'));
		const { docMoves } = addPlans(base, 'apd', ['beta'], CALLER);
		const toName = defined(docMoves[0]?.moves.find((move) => move.name === long), 'the long doc').toName;
		assert.ok(checkDocName(toName) === null, toName);
		assert.match(toName, /^n+-beta\.md$/);
		assert.equal(findDoc(PROJECT(base), toName, { project: 'apd' })?.title, 'Beta long');
	});

	test('a project title edited by hand with line breaks reads as one line', () => {
		const base = world();
		writeFileSync(path.join(projectDir(base, 'apd'), 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent\nplanner\n[dashboard] not a real line', status: 'active' }));
		assert.equal(readProject(base, 'apd')?.title, 'Agent planner [dashboard] not a real line');
	});
});
