// The CLIs on a project's docs and review items, run as processes: docs.ts with --project and with --plan on a plan in a project, projects.ts
// moving and tracing a plan's docs (project.docs-move) and refusing while one has an open comment, and pending.ts / comments.ts / close.ts with
// --project. The storage rules alone are in packages/core/test/projects/project-docs.test.ts.
import { findArchivedCard } from '@agent-planner/core/storage/archive-index.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { findDoc, planDocsDir, projectDocsDir } from '@agent-planner/core/storage/doc-store.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { captured } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-docs-cli-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

/** Plans alpha (task 1) and beta, project apd; `joined` puts both in it. */
function world(name: string, { joined = true } = {}) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	for (const id of ['alpha', 'beta']) createPlan(base, { id, title: id });
	const manifest: PlanManifest = { tasks: [{ id: '1', status: 'pending', title: 'One' }] };
	writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'plan.json'), JSON.stringify(manifest));
	createProject(base, { id: 'apd', title: 'Agent planner', ...CALLER });
	if (joined) addPlans(base, 'apd', ['alpha', 'beta'], CALLER);
	const run = (cli: string, args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', `${cli}.ts`), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'), AGENT_PLANNER_PROJECT: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
	return { base, run, project: projectDocsDir(base, 'apd') };
}

describe('docs.ts in a project', () => {
	test('--plan on a plan in a project writes to the project folder as that plan\'s doc; --project writes a project doc', () => {
		const w = world('add');
		const planDoc = w.run('docs', ['add', '--plan', 'alpha', '--body', 'Alpha body', '--title', 'Alpha notes', '--name', 'notes.md', '--trace', 'new']);
		assert.equal(planDoc.status, 0, planDoc.stderr);
		assert.match(planDoc.stdout, /added to projects\/apd\/docs\/notes\.md {2}\[md, decision, plan alpha\]/);
		assert.match(planDoc.stdout, /dashboard: project "apd" -> Docs -> notes\.md, and plan "alpha" -> Docs tab/);
		assert.equal(findDoc(w.project, 'notes', { project: 'apd' })?.plan, 'alpha');
		assert.ok(!existsSync(path.join(planDocsDir(w.base, 'alpha'), 'notes.md')), 'never the plan\'s old docs/');
		const projectDoc = w.run('docs', ['add', '--project', 'apd', '--body', 'All of it', '--title', 'Overview', '--name', 'overview.md', '--trace', 'new']);
		assert.equal(projectDoc.status, 0, projectDoc.stderr);
		assert.equal(findDoc(w.project, 'overview', { project: 'apd' })?.target, 'project');
		const taskDoc = w.run('docs', ['add', '--project', 'apd', '--task', 'alpha:1', '--body', 'Task body', '--title', 'Task one', '--name', 'task-one.md', '--trace', 'new']);
		assert.equal(taskDoc.status, 0, taskDoc.stderr);
		assert.equal(w.run('docs', ['add', '--project', 'nope', '--body', 'x', '--trace', 'new']).status, 2);
		assert.equal(w.run('docs', ['add', '--project', 'apd', '--plan', 'alpha', '--body', 'x', '--trace', 'new']).status, 2);
		w.run('docs', ['add', '--plan', 'beta', '--body', 'Beta body', '--title', 'Beta notes', '--name', 'beta-notes.md', '--trace', 'new']);
		const alphaList = w.run('docs', ['list', '--plan', 'alpha']).stdout;
		assert.match(alphaList, /^notes {2}\[md, decision\] {2}plan alpha {2}Alpha notes$/m);
		assert.match(alphaList, /^overview {2}\[md, decision\] {2}project {2}Overview$/m);
		assert.match(alphaList, /^task-one {2}\[md, decision\] {2}task alpha:1 {2}Task one$/m);
		assert.doesNotMatch(alphaList, /beta-notes/, 'another plan\'s doc is not this plan\'s');
		assert.match(w.run('docs', ['list', '--project', 'apd']).stdout, /beta-notes/);
	});

	test('edit keeps the plan a doc follows; retarget --to-project makes it the project\'s; remove and restore stay in the project folder', () => {
		const w = world('edit');
		w.run('docs', ['add', '--plan', 'alpha', '--body', 'First', '--title', 'Notes', '--name', 'notes.md', '--trace', 'new']);
		const edited = w.run('docs', ['edit', 'notes', '--plan', 'alpha', '--body', 'Second', '--trace', 'new']);
		assert.equal(edited.status, 0, edited.stderr);
		assert.deepEqual([findDoc(w.project, 'notes', { project: 'apd' })?.plan, findDoc(w.project, 'notes', { project: 'apd' })?.body.trim()], ['alpha', 'Second']);
		assert.ok(existsSync(path.join(w.project, 'notes.history')), 'the replaced version is kept in the project folder');
		const retargeted = w.run('docs', ['retarget', 'notes', '--plan', 'alpha', '--to-project', '--trace', 'new']);
		assert.equal(retargeted.status, 0, retargeted.stderr);
		assert.equal(findDoc(w.project, 'notes', { project: 'apd' })?.target, 'project');
		assert.equal(w.run('docs', ['remove', 'notes', '--project', 'apd', '--trace', 'new']).status, 0);
		assert.ok(existsSync(path.join(w.project, 'archive', 'notes.md')));
		assert.equal(w.run('docs', ['restore', 'notes', '--project', 'apd', '--trace', 'new']).status, 0);
		assert.ok(existsSync(path.join(w.project, 'notes.md')));
		assert.equal(w.run('docs', ['retarget', 'notes', '--plan', 'alpha', '--to-project', '--global', '--trace', 'new']).status, 2);
		const loose = world('edit-loose', { joined: false });
		assert.match(loose.run('docs', ['retarget', 'x', '--plan', 'alpha', '--to-project', '--trace', 'new']).stderr, /no doc x|--to-project makes the doc its project's own/);
	});
});

describe('projects.ts moves docs', () => {
	test('add and remove move and trace each doc (project.docs-move), a taken name suffixed; an open comment refuses the change', () => {
		const w = world('moves', { joined: false });
		w.run('docs', ['add', '--plan', 'alpha', '--body', 'A', '--title', 'Alpha notes', '--name', 'notes.md', '--trace', 'new']);
		w.run('docs', ['add', '--plan', 'beta', '--body', 'B', '--title', 'Beta notes', '--name', 'notes.md', '--trace', 'new']);
		writeFileSync(path.join(extraPlanDir(w.base, 'beta'), 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'notes.md', block: 0, quote: '', text: 'fix', at: '2026-11-23T00:00:00Z' })}\n`);
		const projects = (...args: string[]) => w.run('projects', [...args, '--trace', 'new']);
		const refused = projects('add', 'apd', 'alpha', 'beta');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /doc notes\.md has an open comment: answer it \(close\.ts resolve\|reject <comment id> --plan beta\)/);
		assert.ok(existsSync(path.join(planDocsDir(w.base, 'alpha'), 'notes.md')), 'all or nothing');
		const resolved = w.run('close', ['resolve', 'c_1', 'done', '--plan', 'beta', '--evidence', 'ok', '--trace', 'new']);
		assert.equal(resolved.status, 0, resolved.stderr);
		const added = projects('add', 'apd', 'alpha', 'beta');
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /moved doc notes\.md of plan alpha: plan alpha's own docs -> project apd$/m);
		assert.match(added.stdout, /moved doc notes\.md of plan beta: plan beta's own docs -> project apd as notes-beta\.md \(movedFrom beta\/notes\.md\)$/m);
		const moveEvents = (dir: string) => readTraceEvents(dir).filter((event) => event.action === 'project.docs-move').map((event) => event.target);
		assert.deepEqual(moveEvents(extraPlanDir(w.base, 'beta')), ['doc:notes-beta.md']);
		assert.deepEqual(moveEvents(path.join(w.base, 'projects', 'apd')), ['doc:notes.md', 'doc:notes-beta.md']);
		const removed = projects('remove', 'apd', 'beta');
		assert.match(removed.stdout, /moved doc notes-beta\.md of plan beta: project apd -> plan beta's own docs as notes\.md \(its old name\)$/m);
		assert.equal(findDoc(planDocsDir(w.base, 'beta'), 'notes', { plan: 'beta' })?.title, 'Beta notes');
	});
});

describe('projects.ts delete and the plans\' docs', () => {
	test('a plan\'s doc with an open comment refuses the delete before anything is written or traced', () => {
		const w = world('delete-refused');
		w.run('docs', ['add', '--plan', 'alpha', '--body', 'A', '--title', 'Alpha notes', '--name', 'notes.md', '--trace', 'new']);
		writeFileSync(path.join(extraPlanDir(w.base, 'alpha'), 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_1', doc: 'notes.md', block: 0, quote: '', text: 'fix', at: '2026-11-23T00:00:00Z' })}\n`);
		const refused = w.run('projects', ['delete', 'apd', '--yes', '--trace', 'new']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /cannot delete project apd:\n {2}- plan alpha: doc notes\.md has an open comment: answer it/);
		assert.ok(existsSync(path.join(w.base, 'projects', 'apd', 'project.json')), 'still there');
		assert.ok(!readTraceEvents(path.join(w.base, 'projects', 'apd')).some((event) => event.action === 'project.delete'), 'no delete traced');
		const resolved = w.run('close', ['resolve', 'c_1', 'done', '--plan', 'alpha', '--evidence', 'ok', '--trace', 'new']);
		assert.equal(resolved.status, 0, resolved.stderr);
		const deleted = w.run('projects', ['delete', 'apd', '--yes', '--trace', 'new']);
		assert.equal(deleted.status, 0, deleted.stderr);
		const movedTo = path.join(w.base, captured(/moved project apd to (projects\/_deleted\/apd-\d{14})/, deleted.stdout, 1));
		assert.deepEqual(readTraceEvents(movedTo).filter((event) => event.action === 'project.delete').length, 1, 'traced once it happened, with the project');
		assert.ok(existsSync(path.join(planDocsDir(w.base, 'alpha'), 'notes.md')), 'the doc went back to its plan');
	});
});

describe('review items and comments of a project', () => {
	test('pending.ts --project adds, lists and moves the project\'s own items; comments.ts and close.ts take it; plan.ts only for its own tasks', () => {
		const w = world('items');
		const added = w.run('pending', ['--project', 'apd', 'add', 'review', 'Project item', '--body', 'Look', '--trace', 'new']);
		assert.equal(added.status, 0, added.stderr);
		const id = captured(/^added (\S+)/m, added.stdout, 1);
		assert.ok(existsSync(path.join(w.base, 'projects', 'apd', 'pending', `${id}.md`)));
		assert.match(w.run('pending', ['--project', 'apd', 'list']).stdout, new RegExp(`${id} {2}review {2}Project item`));
		assert.equal(w.run('pending', ['--plan', 'alpha', 'list']).stdout.includes(id), false, 'not a plan item');
		// The user moves it to pickup on the page; the project's main session claims it and archives it.
		const folder = path.join(w.base, 'projects', 'apd');
		renameSync(path.join(folder, 'pending', `${id}.md`), path.join(folder, 'pickup', `${id}.md`));
		const claimed = w.run('pending', ['--project', 'apd', 'pickup', id, '--note', 'on it']);
		assert.equal(claimed.status, 0, claimed.stderr);
		const done = w.run('close', ['--project', 'apd', 'done', id, 'handled']);
		assert.equal(done.status, 0, done.stderr);
		assert.ok(existsSync((findArchivedCard(path.join(folder, 'done'), id) ?? 'no-card')));
		assert.match(w.run('comments', ['--project', 'apd', 'list']).stdout, /No open comments/);
		const trace = readFileSync(path.join(w.base, 'projects', 'apd', 'trace.jsonl'), 'utf8');
		assert.match(trace, /"action":"item\.add","target":"pending:/);
		const plan = w.run('plan', ['--project', 'apd', 'rework']);
		assert.equal(plan.status, 2);
		assert.match(plan.stderr, /works on a plan only/);
	});
});
