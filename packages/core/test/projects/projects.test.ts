// The project store (packages/core/src/storage/projects.ts): the folder layout, one id space with plans, membership (the `project` field of a
// root plan's plan-meta.json) and its rules, delete and restore. The CLI (apps/cli/projects.ts) runs in e2e/projects/projects-cli.test.ts.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { projectDir, projectsDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan, deletePlan, extraPlanDir, listDeletedPlans, readPlanMeta, restorePlan, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject, deleteProject, listDeletedProjects, listProjectIds, movePlan, plansOfProject, projectOf, readProject, readProjectHistory, removePlans, restoreProject, setProjectStatus } from '@agent-planner/core/storage/projects.ts';
import { checkLink } from '@agent-planner/core/storage/subplans.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-projects-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const NOW = new Date('2026-11-23T10:00:00Z');

/** A data folder with root plans alpha and beta, plan gamma whose task 1 has the sub plan "sub", and project apd. */
function fixture(): string {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	for (const id of ['alpha', 'beta', 'gamma']) createPlan(base, { id, title: id.toUpperCase() });
	const manifest: PlanManifest = { tasks: [{ id: '1', status: 'pending', title: 'One' }] };
	writeFileSync(path.join(extraPlanDir(base, 'gamma'), 'plan.json'), JSON.stringify(manifest));
	createPlan(base, { id: 'sub', title: 'Sub', subplanOf: { plan: 'gamma', task: '1' } });
	createProject(base, { id: 'apd', title: '  Agent   planner ', ...CALLER, now: NOW });
	return base;
}

const changes = (base: string, id: string) => readProjectHistory(projectDir(base, id)).map((record) => `${record.change}${record.plan ? `:${record.plan}` : ''}`);

describe('project folders', () => {
	test('createProject builds the layout and project.json, and records the creation in history.jsonl', () => {
		const base = fixture();
		const dir = projectDir(base, 'apd');
		assert.equal(dir, path.join(projectsDir(base), 'apd'));
		for (const sub of ['docs', 'pending', 'pickup', 'done']) assert.ok(existsSync(path.join(dir, sub)), sub);
		assert.deepEqual(readProject(base, 'apd'), { id: 'apd', title: 'Agent planner', status: 'active', created: NOW.toISOString(), session: 'sess-1', trace: 'tr_abcdefgh1' });
		assert.deepEqual(readProjectHistory(dir).map((record) => [record.change, record.session, record.trace]), [['create', 'sess-1', 'tr_abcdefgh1']]);
		assert.deepEqual(listProjectIds(base), ['apd']);
		assert.throws(() => createProject(base, { id: 'apd', title: 'x', ...CALLER }), /already exists/);
		assert.throws(() => createProject(base, { id: 'other', title: ' ', ...CALLER }), /title/);
	});

	test('ids use the plan id pattern, so a bad one never becomes a path', () => {
		const base = fixture();
		for (const bad of ['../x', 'A', 'a', 'a/b', '-x', 'x'.repeat(41), '_deleted']) {
			assert.throws(() => createProject(base, { id: bad, title: 'x', ...CALLER }), /project id/, bad);
			assert.throws(() => projectDir(base, bad), /project id/, bad);
			assert.equal(readProject(base, bad), null, bad);
		}
	});

	test('plans and projects share one id space, both ways, also on restore', () => {
		const base = fixture();
		assert.throws(() => createProject(base, { id: 'alpha', title: 'x', ...CALLER }), /"alpha" is a plan id/);
		assert.throws(() => createPlan(base, { id: 'apd', title: 'x' }), /"apd" is a project id/);
		deletePlan(base, 'beta');
		createProject(base, { id: 'beta', title: 'Beta project', ...CALLER });
		assert.throws(() => restorePlan(base, defined(listDeletedPlans(base)[0], 'the deleted plan').name), /"beta" is a project id/);
	});

	test('status is active or done; a change is recorded with what it was', () => {
		const base = fixture();
		assert.equal(setProjectStatus(base, 'apd', 'done', CALLER), 'active');
		assert.equal(readProject(base, 'apd')?.status, 'done');
		assert.throws(() => setProjectStatus(base, 'apd', 'draft', CALLER), /status must be one of active, done/);
		assert.throws(() => setProjectStatus(base, 'nope', 'done', CALLER), /unknown project "nope"/);
		const last = readProjectHistory(projectDir(base, 'apd')).at(-1);
		assert.deepEqual([last?.change, last?.from, last?.to], ['status', 'active', 'done']);
	});

	test('a damaged project.json reads with defaults; a folder without one is no project', () => {
		const base = fixture();
		writeFileSync(path.join(projectDir(base, 'apd'), 'project.json'), JSON.stringify({ title: 7, status: 'weird' }));
		assert.deepEqual(readProject(base, 'apd'), { id: 'apd', title: 'apd', status: 'active', created: '', session: '', trace: '' });
		rmSync(path.join(projectDir(base, 'apd'), 'project.json'));
		assert.equal(readProject(base, 'apd'), null);
		assert.deepEqual(listProjectIds(base), []);
	});
});

describe('membership', () => {
	test('a plan has no project until one is added; the field is written on the root plan only', () => {
		const base = fixture();
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, '');
		const added = addPlans(base, 'apd', ['alpha', 'gamma'], CALLER);
		assert.deepEqual([added.added, added.already], [['alpha', 'gamma'], []]);
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, 'apd');
		assert.equal(readPlanMeta(extraPlanDir(base, 'sub')).project, '', 'the sub plan carries no field');
		assert.deepEqual(plansOfProject(base, 'apd'), ['alpha', 'gamma']);
		assert.deepEqual(changes(base, 'apd'), ['create', 'add:alpha', 'add:gamma']);
		const again = addPlans(base, 'apd', ['alpha'], CALLER);
		assert.deepEqual([again.added, again.already, again.docMoves], [[], ['alpha'], []], 'adding again changes nothing');
	});

	test('projectOf: a sub plan follows its root plan; a field that names no project counts as none', () => {
		const base = fixture();
		addPlans(base, 'apd', ['gamma'], CALLER);
		assert.equal(projectOf(base, 'gamma'), 'apd');
		assert.equal(projectOf(base, 'sub'), 'apd');
		assert.equal(projectOf(base, 'alpha'), '');
		updatePlanMeta(extraPlanDir(base, 'alpha'), { project: 'ghost' });
		assert.equal(projectOf(base, 'alpha'), '');
		updatePlanMeta(extraPlanDir(base, 'alpha'), { project: '../x' });
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, '', 'an invalid id reads as no project');
	});

	test('a sub plan carrying a field of its own is ignored by the list and by projectOf', () => {
		const base = fixture();
		createProject(base, { id: 'other', title: 'Other', ...CALLER });
		updatePlanMeta(extraPlanDir(base, 'sub'), { project: 'other' });
		assert.deepEqual(plansOfProject(base, 'other'), []);
		assert.equal(projectOf(base, 'sub'), '');
	});

	test('add refuses a sub plan, an unknown plan, a plan in another project and an unknown project, all or nothing', () => {
		const base = fixture();
		createProject(base, { id: 'other', title: 'Other', ...CALLER });
		addPlans(base, 'other', ['beta'], CALLER);
		assert.throws(() => addPlans(base, 'apd', ['alpha', 'sub', 'nope', 'beta', '../x'], CALLER), (err: unknown) => {
			const message = err instanceof Error ? err.message : '';
			assert.match(message, /plan "sub" is a sub plan of gamma:1: it follows its root plan "gamma"/);
			assert.match(message, /unknown plan "nope"/);
			assert.match(message, /plan "beta" is already in project "other" \(a plan belongs to one project\): run {2}projects.ts move beta apd/);
			assert.match(message, /unknown plan "\.\.\/x"/);
			return true;
		});
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, '', 'nothing was written');
		assert.throws(() => addPlans(base, 'nope', ['alpha'], CALLER), /unknown project "nope"/);
	});

	test('add takes over a field that names no project (the drift case)', () => {
		const base = fixture();
		updatePlanMeta(extraPlanDir(base, 'alpha'), { project: 'ghost' });
		assert.deepEqual(addPlans(base, 'apd', ['alpha'], CALLER).added, ['alpha']);
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, 'apd');
	});

	test('move: from one project to another, recorded in both; refused from no project, to the same one, for a sub plan', () => {
		const base = fixture();
		createProject(base, { id: 'other', title: 'Other', ...CALLER });
		addPlans(base, 'apd', ['alpha'], CALLER);
		assert.equal(movePlan(base, 'alpha', 'other', CALLER).from, 'apd');
		assert.deepEqual([plansOfProject(base, 'apd'), plansOfProject(base, 'other')], [[], ['alpha']]);
		assert.deepEqual(changes(base, 'apd').at(-1), 'move-out:alpha');
		assert.deepEqual(changes(base, 'other').at(-1), 'move-in:alpha');
		assert.throws(() => movePlan(base, 'alpha', 'other', CALLER), /already in project "other"/);
		assert.throws(() => movePlan(base, 'beta', 'other', CALLER), /plan "beta" is in no project: run {2}projects.ts add other beta/);
		assert.throws(() => movePlan(base, 'sub', 'other', CALLER), /is a sub plan/);
		assert.throws(() => movePlan(base, 'alpha', 'nope', CALLER), /unknown project "nope"/);
	});

	test('remove: the plans then have no project; refused for a plan not in it; clears a stray field even when the project is gone', () => {
		const base = fixture();
		addPlans(base, 'apd', ['alpha', 'beta'], CALLER);
		assert.throws(() => removePlans(base, 'apd', ['alpha', 'gamma'], CALLER), /plan "gamma" is not in project "apd"/);
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, 'apd', 'all or nothing');
		assert.deepEqual(removePlans(base, 'apd', ['alpha'], CALLER).removed, ['alpha']);
		assert.deepEqual(plansOfProject(base, 'apd'), ['beta']);
		assert.ok(!('project' in JSON.parse(readFileSync(path.join(extraPlanDir(base, 'alpha'), 'plan-meta.json'), 'utf8'))), 'the key is removed, not emptied');
		updatePlanMeta(extraPlanDir(base, 'sub'), { project: 'ghost' });
		assert.deepEqual(removePlans(base, 'ghost', ['sub'], CALLER).removed, ['sub']);
		assert.equal(readPlanMeta(extraPlanDir(base, 'sub')).project, '');
		assert.throws(() => removePlans(base, 'ghost', ['alpha'], CALLER), /unknown project "ghost"/);
	});

	test('a plan in a project cannot become a sub plan', () => {
		const base = fixture();
		addPlans(base, 'apd', ['alpha'], CALLER);
		assert.throws(() => checkLink(base, 'alpha', { plan: 'gamma', task: '1' }), /"alpha" is in project "apd": a sub plan follows its root plan's project/);
	});
});

describe('delete and restore', () => {
	test('delete moves the folder and takes its plans out; restore brings both back', () => {
		const base = fixture();
		addPlans(base, 'apd', ['alpha', 'beta'], CALLER);
		const { movedTo, plans } = deleteProject(base, 'apd', CALLER, NOW);
		assert.deepEqual(plans, ['alpha', 'beta']);
		assert.equal(path.basename(movedTo), 'apd-20261123100000');
		assert.ok(!existsSync(projectDir(base, 'apd')));
		assert.ok(existsSync(path.join(movedTo, 'project.json')));
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, '');
		assert.deepEqual(listProjectIds(base), []);
		assert.deepEqual(listDeletedProjects(base), [{ name: 'apd-20261123100000', id: 'apd', at: '20261123100000' }]);
		assert.throws(() => deleteProject(base, 'apd', CALLER), /unknown project "apd"/);

		const restored = restoreProject(base, 'apd-20261123100000', CALLER);
		assert.deepEqual([restored.id, restored.plans, restored.skipped], ['apd', ['alpha', 'beta'], []]);
		assert.deepEqual(plansOfProject(base, 'apd'), ['alpha', 'beta']);
		assert.deepEqual(changes(base, 'apd').slice(-2), ['delete', 'restore']);
		assert.deepEqual(listDeletedProjects(base), []);
	});

	test('restore leaves out a plan that joined another project or is gone, and says why', () => {
		const base = fixture();
		addPlans(base, 'apd', ['alpha', 'beta'], CALLER);
		const { movedTo } = deleteProject(base, 'apd', CALLER, NOW);
		createProject(base, { id: 'other', title: 'Other', ...CALLER });
		addPlans(base, 'other', ['alpha'], CALLER);
		deletePlan(base, 'beta');
		const restored = restoreProject(base, path.basename(movedTo), CALLER);
		assert.deepEqual(restored.plans, []);
		assert.deepEqual(restored.skipped, [
			{ plan: 'alpha', reason: 'it is in project "other" now' },
			{ plan: 'beta', reason: 'unknown plan "beta"' },
		]);
	});

	test('restore refuses a bad name, a missing folder, and an id that is taken again by a project or a plan', () => {
		const base = fixture();
		const { movedTo } = deleteProject(base, 'apd', CALLER, NOW);
		assert.throws(() => restoreProject(base, '../x', CALLER), /folder name/);
		assert.throws(() => restoreProject(base, 'apd-20000101000000', CALLER), /no deleted project/);
		createProject(base, { id: 'apd', title: 'Again', ...CALLER });
		assert.throws(() => restoreProject(base, path.basename(movedTo), CALLER), /project "apd" exists again/);
		const second = deleteProject(base, 'apd', CALLER, new Date('2026-11-23T11:00:00Z'));
		createPlan(base, { id: 'apd', title: 'A plan now' });
		assert.throws(() => restoreProject(base, path.basename(second.movedTo), CALLER), /"apd" is a plan id now/);
	});
});
