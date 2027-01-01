// The project page's Map tab with no DOM: its lanes, the phase groups, the chip colors, quiet done plans and where a chip links
// (apps/web/ui/addons/map/map-view.ts).
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { ProjectMapPlan, ProjectMapTask, Task } from '../../ui/lib/types.ts';
import { chipLook, groupByPhase, LEGEND, mapLanes } from '../../ui/addons/map/map-view.ts';

const ORDER = ['Phase 0', 'Phase 1', 'Phase 2'];
const task = (id: string, fields: Partial<ProjectMapTask> = {}): ProjectMapTask => ({ id, title: `Title ${id}`, status: 'pending', ...fields });
const plan = (id: string, tasks: ProjectMapTask[], fields: Partial<ProjectMapPlan> = {}): ProjectMapPlan => ({ id, title: `Plan ${id}`, status: 'active', tasks, more: 0, ...fields });

describe('chip colors', () => {
	test('a status keeps its own look; the manifest status only refines running and pending', () => {
		assert.deepEqual((['done', 'running', 'waiting-user', 'pending', 'blocked', 'draft'] as const).map((status) => chipLook({ status })), ['done', 'running', 'waiting-user', 'pending', 'blocked', 'draft']);
		assert.equal(chipLook({ status: 'running', manifestStatus: 'needs-rerun' }), 'needs-rerun');
		assert.equal(chipLook({ status: 'pending', manifestStatus: 'ready' }), 'ready');
		assert.equal(chipLook({ status: 'done', manifestStatus: 'ready' }), 'done', 'a stale manifest status never recolors a done task');
	});

	test('a status the page does not know reads as pending, and the legend names every look', () => {
		assert.equal(chipLook({ status: 'weird' as ProjectMapTask['status'] }), 'pending');
		assert.deepEqual(LEGEND.map((entry) => entry.look), ['done', 'running', 'waiting-user', 'needs-rerun', 'ready', 'pending', 'blocked', 'draft', 'rejected']);
	});

	test('a rejected or withdrawn improvement task reads as rejected, unless it is done', () => {
		assert.equal(chipLook({ status: 'waiting-user', improvementState: 'rejected' }), 'rejected');
		assert.equal(chipLook({ status: 'waiting-user', improvementState: 'withdrawn' }), 'rejected');
		assert.equal(chipLook({ status: 'waiting-user', improvementState: 'waiting' }), 'waiting-user');
		assert.equal(chipLook({ status: 'done', improvementState: 'rejected' }), 'done');
		const [group] = groupByPhase([task('i-1', { kind: 'improvement', status: 'waiting-user', improvementState: 'rejected' })], ORDER, () => '#');
		assert.equal(group?.chips[0]?.label, 'i-1: Title i-1 (Rejected, improvement task)');
	});
});

describe('phase groups', () => {
	test('follow the page\'s phase order, then other phases as met, then no phase; tasks keep their order', () => {
		const groups = groupByPhase([task('a', { phase: 'Phase 2' }), task('b', { phase: 'Zeta' }), task('c'), task('d', { phase: 'Phase 0' }), task('e', { phase: 'Phase 2' }), task('f', { phase: 'Alpha' })], ORDER, () => '#');
		assert.deepEqual(groups.map((group) => [group.name, group.chips.map((chip) => chip.id)]), [['Phase 0', ['d']], ['Phase 2', ['a', 'e']], ['Zeta', ['b']], ['Alpha', ['f']], ['', ['c']]]);
	});

	test('a chip says the task id, with the title and status as its label, and a mark on a verify or improvement task', () => {
		const [group] = groupByPhase([task('v-1', { kind: 'verify', status: 'waiting-user', title: 'Check <b>it</b>' }), task('i-1', { kind: 'improvement' })], ORDER, () => '#');
		const [verify, improvement] = group?.chips ?? [];
		assert.deepEqual([verify?.text, verify?.mark, verify?.look], ['v-1', 'verify', 'waiting-user']);
		assert.equal(verify?.label, 'v-1: Check <b>it</b> (Waiting on you, verify task)');
		assert.deepEqual([improvement?.mark, improvement?.label], ['improvement', 'i-1: Title i-1 (Pending, improvement task)']);
	});
});

describe('lanes', () => {
	const plans = [plan('alpha', [task('1', { phase: 'Phase 1', status: 'done' }), task('2', { phase: 'Phase 0', status: 'done' }), task('3', { status: 'draft' })]), plan('alpha-sub', [task('s1')], { parent: 'alpha' }), plan('old', [task('o1', { status: 'done' })], { status: 'done', more: 1 })];
	const projectTasks = [{ id: 'imp-1/x', title: 'An improvement', status: 'pending', kind: 'improvement' }] as Task[];

	test('one lane per plan in the server\'s order, a sub plan marked with its root plan, then the project\'s own tasks', () => {
		const lanes = mapLanes(plans, projectTasks, ORDER);
		assert.deepEqual(lanes.map((lane) => [lane.key, lane.subOf, lane.kind]), [['plan:alpha', '', 'plan'], ['plan:alpha-sub', 'Plan alpha', 'plan'], ['plan:old', '', 'plan'], ['project', '', 'project']]);
		assert.deepEqual(lanes[0]?.phases.map((phase) => phase.name), ['Phase 0', 'Phase 1', ''], 'phase order');
		assert.deepEqual([lanes[0]?.progress, lanes[0]?.statusText], ['2 / 2', 'Active'], 'a draft is not counted');
	});

	test('a project with no own tasks has no project lane', () => {
		assert.deepEqual(mapLanes(plans, [], ORDER).map((lane) => lane.kind), ['plan', 'plan', 'plan']);
		assert.deepEqual(mapLanes([], [], ORDER), []);
	});

	test('a done plan is quiet and every other lane is not; tasks past the server cap are counted', () => {
		const lanes = mapLanes(plans, projectTasks, ORDER);
		assert.deepEqual(lanes.map((lane) => lane.quiet), [false, false, true, false]);
		assert.deepEqual([lanes[2]?.statusText, lanes[2]?.more, lanes[0]?.more], ['Done', '+1 more task not shown', '']);
	});

	test('a plan\'s chips open its plan page and a project task opens its dialog on the Tasks tab', () => {
		const lanes = mapLanes([plan('a b', [task('1')])], projectTasks, ORDER);
		assert.deepEqual([lanes[0]?.href, lanes[0]?.phases[0]?.chips[0]?.href], ['/plan/a%20b', '/plan/a%20b']);
		assert.deepEqual([lanes[1]?.href, lanes[1]?.phases[0]?.chips[0]?.href], [null, '#tasks/imp-1%2Fx']);
	});
});

describe('lane order', () => {
	const day = (n: number): string => new Date(2026, 10, n, 12, 0).toISOString();

	test('plans run newest first by their latest activity, a sub plan under its root, and a plan with no time after the timed ones', () => {
		const plans = [
			plan('old', [task('o-1', { status: 'done', at: day(12) })], { startedAt: day(10) }),
			plan('root', [], { startedAt: day(11) }),
			plan('fresh', [task('f-1', { status: 'done', at: day(24) })], { startedAt: day(20) }),
			plan('sub', [], { parent: 'root', startedAt: day(16) }),
			plan('none', []),
		];
		assert.deepEqual(mapLanes(plans, [], ORDER).map((lane) => lane.key), ['plan:fresh', 'plan:root', 'plan:sub', 'plan:old', 'plan:none']);
	});

	test('a lane\'s tasks are newest first inside their phase, tasks with no time after the timed ones; the project lane stays last', () => {
		const plans = [plan('a', [task('a-1', { phase: 'Phase 1', status: 'done', at: day(12) }), task('a-2', { phase: 'Phase 1' }), task('a-3', { phase: 'Phase 1', status: 'done', at: day(14) })], { startedAt: day(10) })];
		const lanes = mapLanes(plans, [{ id: 'p-1', title: 'Own', status: 'pending' }] as Task[], ORDER);
		assert.deepEqual(lanes[0]?.phases[0]?.chips.map((chip) => chip.id), ['a-3', 'a-1', 'a-2']);
		assert.equal(lanes.at(-1)?.kind, 'project');
	});
});
