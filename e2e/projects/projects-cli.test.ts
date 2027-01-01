// projects.ts as a process: every command and every refusal, the trace events it leaves, and what plans.ts and plan.ts show of a plan's project.
// The store's rules in detail run in packages/core/test/projects/projects.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan, extraPlanDir, readPlanMeta, updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { readProject } from '@agent-planner/core/storage/projects.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import type { TraceEvent } from '@agent-planner/core/types/trace.ts';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';
import { captured } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-projects-cli-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A fresh data folder with root plans alpha and beta, and plan gamma whose task 1 has the sub plan "sub". */
function dataFolder(): string {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	mkdirSync(path.join(base, 'hooks'));
	for (const id of ['alpha', 'beta', 'gamma']) createPlan(base, { id, title: `${id[0]?.toUpperCase()}${id.slice(1)}` });
	const manifest: PlanManifest = { tasks: [{ id: '1', status: 'pending', title: 'One' }] };
	writeFileSync(path.join(extraPlanDir(base, 'gamma'), 'plan.json'), JSON.stringify(manifest));
	createPlan(base, { id: 'sub', title: 'Sub', subplanOf: { plan: 'gamma', task: '1' } });
	return base;
}

/** Runs apps/cli/<cli>.ts on `base` as session sess-1; `--trace new` is added unless the arguments carry their own or `noTrace` is set. */
function cli(base: string, name: 'projects' | 'plans' | 'plan', args: string[], { noTrace = false, session = 'sess-1' } = {}) {
	const traced = noTrace || args.includes('--trace') ? args : [...args, '--trace', 'new'];
	return spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli', `${name}.ts`), ...traced], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: path.join(base, 'hooks'), CLAUDE_CODE_SESSION_ID: session } });
}
const projects = (base: string, ...args: string[]) => cli(base, 'projects', args);
const traceOf = (dir: string): TraceEvent[] => (existsSync(path.join(dir, 'trace.jsonl')) ? parseJsonLines<TraceEvent>(readFileSync(path.join(dir, 'trace.jsonl'), 'utf8')) : []);
const actions = (dir: string) => traceOf(dir).map((event) => `${event.action}${event.plan ? `:${event.plan}` : ''}`);
const projectFolder = (base: string, id: string) => path.join(base, 'projects', id);

describe('create', () => {
	test('makes the folder and project.json, traced as project.create; needs a session and a trace', () => {
		const base = dataFolder();
		assert.equal(cli(base, 'projects', ['create', 'apd', 'Agent planner'], { noTrace: true }).status, 2, 'no --trace');
		assert.equal(cli(base, 'projects', ['create', 'apd', 'Agent planner'], { session: '' }).status, 2, 'no session');
		const out = projects(base, 'create', 'apd', 'Agent planner');
		assert.equal(out.status, 0, out.stderr);
		assert.match(out.stdout, /created project apd {2}\(trace tr_\w+\)/);
		assert.match(out.stdout, /projects\.ts" add apd <plan>\.\.\./);
		for (const sub of ['docs', 'pending', 'pickup', 'done', 'project.json', 'history.jsonl', 'trace.jsonl']) assert.ok(existsSync(path.join(projectFolder(base, 'apd'), sub)), sub);
		const [event] = traceOf(projectFolder(base, 'apd'));
		assert.deepEqual([event?.action, event?.target, event?.session, event?.actor, event?.plan], ['project.create', 'project:apd', 'sess-1', 'agent', null]);
		assert.equal(readProject(base, 'apd')?.trace, event?.trace);
	});

	test('refuses a usage error, a duplicate, a bad id and a plan id; plans.ts create refuses a project id', () => {
		const base = dataFolder();
		assert.equal(projects(base, 'create', 'apd').status, 2, 'no title');
		assert.equal(projects(base, 'create', 'apd', 'A').status, 0);
		assert.match(projects(base, 'create', 'apd', 'A').stderr, /project "apd" already exists/);
		assert.match(projects(base, 'create', 'Bad', 'A').stderr, /project id must be/);
		const planId = projects(base, 'create', 'alpha', 'A');
		assert.equal(planId.status, 1);
		assert.match(planId.stderr, /"alpha" is a plan id: plans and projects share one id space/);
		const projectId = cli(base, 'plans', ['create', 'apd', 'A plan']);
		assert.equal(projectId.status, 1);
		assert.match(projectId.stderr, /"apd" is a project id/);
	});
});

describe('title', () => {
	test('renames a project: the title changes, the id stays, history and trace record it; a usage error or an unknown project is refused', () => {
		const base = dataFolder();
		projects(base, 'create', 'apd', 'Rich chat');
		const out = projects(base, 'title', 'apd', 'Agent   planner dashboard');
		assert.equal(out.status, 0, out.stderr);
		assert.match(out.stdout, /project apd is now titled "Agent planner dashboard" {2}\(trace tr_\w+\)/);
		assert.equal(readProject(base, 'apd')?.title, 'Agent planner dashboard');
		assert.equal(readProject(base, 'apd')?.id, 'apd');
		const event = traceOf(projectFolder(base, 'apd')).at(-1);
		assert.deepEqual([event?.action, event?.detail], ['project.title', '"Rich chat" -> "Agent planner dashboard"']);
		assert.match(readFileSync(path.join(projectFolder(base, 'apd'), 'history.jsonl'), 'utf8'), /"change":"title","from":"Rich chat","to":"Agent planner dashboard"/);
		assert.equal(projects(base, 'title', 'apd').status, 2, 'no title');
		assert.notEqual(projects(base, 'title', 'ghost', 'X').status, 0, 'unknown project');
		assert.equal(cli(base, 'projects', ['title', 'apd', 'Y'], { noTrace: true }).status, 2, 'no --trace');
	});
});

describe('membership', () => {
	test('add, move and remove write the plan field, traced in the project and in the plan', () => {
		const base = dataFolder();
		projects(base, 'create', 'apd', 'Agent planner');
		projects(base, 'create', 'other', 'Other');
		const added = projects(base, 'add', 'apd', 'alpha', 'gamma');
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /project apd: added alpha, gamma/);
		assert.match(projects(base, 'add', 'apd', 'alpha').stdout, /nothing added; already in it: alpha/);
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, 'apd');

		const moved = projects(base, 'move', 'alpha', 'other');
		assert.equal(moved.status, 0, moved.stderr);
		assert.match(moved.stdout, /plan alpha moved from project apd to other/);
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, 'other');

		const removed = projects(base, 'remove', 'apd', 'gamma');
		assert.equal(removed.status, 0, removed.stderr);
		assert.match(removed.stdout, /project apd: removed gamma; it has no project now/);
		assert.equal(readPlanMeta(extraPlanDir(base, 'gamma')).project, '');

		assert.deepEqual(actions(projectFolder(base, 'apd')), ['project.create', 'project.add:alpha', 'project.add:gamma', 'project.move:alpha', 'project.remove:gamma']);
		assert.deepEqual(actions(projectFolder(base, 'other')), ['project.create', 'project.move:alpha']);
		assert.deepEqual(actions(extraPlanDir(base, 'alpha')).slice(-2), ['project.add:alpha', 'project.move:alpha']);
		assert.deepEqual(actions(extraPlanDir(base, 'gamma')).slice(-2), ['project.add:gamma', 'project.remove:gamma']);
	});

	test('add refuses a sub plan, an unknown plan and a plan in another project (exit 1); an unknown project or no plan is a usage error (exit 2)', () => {
		const base = dataFolder();
		projects(base, 'create', 'apd', 'Agent planner');
		projects(base, 'create', 'other', 'Other');
		projects(base, 'add', 'other', 'beta');
		const refused = projects(base, 'add', 'apd', 'alpha', 'sub', 'nope', 'beta');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /plan "sub" is a sub plan of gamma:1: it follows its root plan "gamma", add that one instead/);
		assert.match(refused.stderr, /unknown plan "nope"/);
		assert.match(refused.stderr, /plan "beta" is already in project "other" \(a plan belongs to one project\): run {2}projects\.ts move beta apd/);
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, '', 'all or nothing');
		assert.equal(projects(base, 'add', 'nope', 'alpha').status, 2);
		assert.equal(projects(base, 'add', 'apd').status, 2);
	});

	test('move refuses a plan in no project and the project it is in; remove refuses a plan not in the project', () => {
		const base = dataFolder();
		projects(base, 'create', 'apd', 'Agent planner');
		const loose = projects(base, 'move', 'alpha', 'apd');
		assert.equal(loose.status, 1);
		assert.match(loose.stderr, /plan "alpha" is in no project: run {2}projects\.ts add apd alpha/);
		projects(base, 'add', 'apd', 'alpha');
		assert.match(projects(base, 'move', 'alpha', 'apd').stderr, /already in project "apd"/);
		assert.equal(projects(base, 'move', 'alpha', 'nope').status, 2);
		const notIn = projects(base, 'remove', 'apd', 'beta');
		assert.equal(notIn.status, 1);
		assert.match(notIn.stderr, /plan "beta" is not in project "apd"/);
	});

	test('a plan in a project cannot be linked as a sub plan', () => {
		const base = dataFolder();
		projects(base, 'create', 'apd', 'Agent planner');
		projects(base, 'add', 'apd', 'alpha');
		const linked = cli(base, 'plans', ['subplan', 'alpha', '--of', 'gamma:1']);
		assert.equal(linked.status, 1);
		assert.match(linked.stderr, /"alpha" is in project "apd": a sub plan follows its root plan's project/);
	});
});

describe('list, show and status', () => {
	test('list shows each project with its plans and counts the plans without one; plans.ts list tags each plan with its project', () => {
		const base = dataFolder();
		assert.match(projects(base, 'list').stdout, /No projects yet/);
		projects(base, 'create', 'apd', 'Agent planner');
		projects(base, 'create', 'other', 'Other');
		projects(base, 'add', 'apd', 'alpha', 'gamma');
		const listed = projects(base, 'list').stdout;
		assert.match(listed, /^apd {2}Agent planner {2}\| 2 plans: alpha, gamma {2}\| no main session registered$/m);
		assert.match(listed, /^other {2}Other {2}\| 0 plans {2}\| no main session registered$/m);
		assert.match(listed, /^1 plan without a project/m);
		const plans = cli(base, 'plans', ['list']).stdout;
		assert.match(plans, /^alpha {2}Alpha {2}\[project apd\]/m);
		assert.match(plans, /^sub {2}Sub {2}\[project apd\] {2}\[sub plan of gamma:1\]/m, 'a sub plan shows its root plan\'s project');
		assert.match(plans, /^beta {2}Beta {2}\| /m);
	});

	test('show prints each plan with its sub plans, progress, waiting items and registered main session', () => {
		const base = dataFolder();
		projects(base, 'create', 'apd', 'Agent planner');
		projects(base, 'add', 'apd', 'gamma');
		writeFileSync(path.join(extraPlanDir(base, 'gamma'), 'pending', '20261123-review-x.md'), '---\nkind: review\ntitle: X\n---\nb');
		writeFileSync(path.join(base, 'hooks', 'sessions.json'), JSON.stringify({ plans: { gamma: { sessionId: 'abcdef12-1111-2222-3333-444444444444', terminal: null, registeredAt: '' } }, workers: [] }));
		const shown = projects(base, 'show', 'apd');
		assert.equal(shown.status, 0, shown.stderr);
		assert.match(shown.stdout, /^project apd {2}Agent planner {2}\(active, created \d{4}-\d{2}-\d{2}\) {2}\| 0 pending, 0 in pickup {2}\| no main session registered$/m);
		assert.match(shown.stdout, /^ {2}gamma {2}Gamma {2}0\/0 done, 0 running {2}\| 1 pending, 0 in pickup {2}\| main abcdef12 \(\w+\)$/m);
		assert.match(shown.stdout, /^ {4}sub {2}Sub {2}\[sub plan of gamma:1\] .*\| main session: that of gamma$/m);
		assert.equal(projects(base, 'show', 'nope').status, 2);
	});

	test('status switches active and done, traced with what it was; a bad status or project is a usage error', () => {
		const base = dataFolder();
		projects(base, 'create', 'apd', 'Agent planner');
		const done = projects(base, 'status', 'apd', 'done');
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /project apd is now done/);
		assert.equal(readProject(base, 'apd')?.status, 'done');
		assert.match(projects(base, 'list').stdout, /^apd {2}Agent planner \(done\)/m);
		assert.equal(traceOf(projectFolder(base, 'apd')).at(-1)?.detail, 'active -> done');
		assert.equal(projects(base, 'status', 'apd', 'draft').status, 2);
		assert.equal(projects(base, 'status', 'nope', 'done').status, 2);
	});
});

describe('delete and restore', () => {
	test('delete needs --yes, is blocked by items in pickup, moves the folder and takes its plans out; restore puts both back', () => {
		const base = dataFolder();
		projects(base, 'create', 'apd', 'Agent planner');
		projects(base, 'add', 'apd', 'alpha', 'beta');
		assert.equal(projects(base, 'delete', 'apd').status, 2, '--yes is required');
		assert.equal(projects(base, 'delete', 'nope', '--yes').status, 2);
		const pickup = path.join(projectFolder(base, 'apd'), 'pickup', '20261123-review-x.md');
		writeFileSync(pickup, '---\nkind: review\ntitle: X\n---\nb');
		const blocked = projects(base, 'delete', 'apd', '--yes');
		assert.equal(blocked.status, 1);
		assert.match(blocked.stderr, /cannot delete project apd:\n {2}- 1 item is in pickup/);
		rmSync(pickup);

		const deleted = projects(base, 'delete', 'apd', '--yes');
		assert.equal(deleted.status, 0, deleted.stderr);
		assert.match(deleted.stdout, /moved project apd to projects\/_deleted\/apd-\d{14}; plans taken out \(not deleted\): alpha, beta/);
		assert.ok(!existsSync(projectFolder(base, 'apd')));
		assert.equal(readPlanMeta(extraPlanDir(base, 'alpha')).project, '');
		assert.deepEqual(actions(extraPlanDir(base, 'alpha')).slice(-1), ['project.remove:alpha']);
		const name = captured(/^(apd-\d{14}) {3}\(project apd, deleted /m, projects(base, 'deleted').stdout, 1);

		assert.equal(projects(base, 'restore', 'nope').status, 1);
		const restored = projects(base, 'restore', name);
		assert.equal(restored.status, 0, restored.stderr);
		assert.match(restored.stdout, /restored project apd; plans back in it: alpha, beta/);
		assert.equal(readPlanMeta(extraPlanDir(base, 'beta')).project, 'apd');
		assert.match(projects(base, 'deleted').stdout, /No deleted projects/);
		assert.deepEqual(actions(projectFolder(base, 'apd')).slice(-2), ['project.delete', 'project.restore']);
	});
});

describe('drift', () => {
	test('plan.ts drift flags a project field that names no project, and the fix it prints clears it', () => {
		const base = dataFolder();
		updatePlanMeta(extraPlanDir(base, 'alpha'), { project: 'ghost' });
		const drift = cli(base, 'plan', ['--plan', 'alpha', 'drift'], { noTrace: true });
		assert.match(drift.stdout, /plan alpha names project "ghost", which does not exist/);
		assert.match(drift.stdout, /fix: bun ".*projects\.ts" remove ghost alpha/);
		assert.match(cli(base, 'plans', ['list']).stdout, /^alpha {2}Alpha {2}\[names unknown project ghost: see plan\.ts drift\]/m);
		assert.equal(projects(base, 'remove', 'ghost', 'alpha').status, 0);
		assert.match(cli(base, 'plan', ['--plan', 'alpha', 'drift'], { noTrace: true }).stdout, /Board drift: none/);
	});
});
