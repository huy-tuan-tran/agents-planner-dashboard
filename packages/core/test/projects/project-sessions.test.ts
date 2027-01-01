// Projects in the session registry (packages/core/src/storage/sessions.ts): the `projects` map, projectRegistration, one session holding one
// role, a plan session naming its project, and mainSessionFor (who handles a plan) in every case. The routes and hooks run in
// e2e/projects/project-sessions.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { clearStaleChatHosts } from '@agent-planner/core/integrations/daemon.ts';
import { createPlan, extraPlanDir, setPlanStatus } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { STALE_AFTER_MS, mainSessionFor, plansHandledBy, planRegistration, planSessionEntry, projectRegistration, readRegistry, registryPaths, resolveMainSession, rolesOf, updateRegistry, withoutPlanRegistration } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionEntry, OwnerLookup, PeerEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { failed, succeeded } from '@agent-planner/test-support/values.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-sessions-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const PLAN_SESSION = '11111111-aaaa-bbbb-cccc-000000000001';
const PROJECT_SESSION = '22222222-aaaa-bbbb-cccc-000000000002';
const OTHER = '33333333-aaaa-bbbb-cccc-000000000003';
const now = Date.parse('2026-11-23T12:00:00Z');
const fresh = now - 60 * 1000;
const old = now - STALE_AFTER_MS - 1000;

const entry = (sessionId: string, extra: Partial<MainSessionEntry> = {}): MainSessionEntry => ({ sessionId, terminal: null, registeredAt: '', ...extra });
const empty = (): SessionRegistry => ({ plans: {}, projects: {}, workers: [] });

// Plans alpha (root, in project apd), sub (a sub plan of alpha), loose (root, in no project).
const lookup = (activity: Record<string, number | null>): OwnerLookup & { now: number; lastActivityOf: (id: string) => number | null } => ({
	rootOf: (plan) => (plan === 'sub' ? 'alpha' : plan),
	projectOf: (root) => (root === 'alpha' ? 'apd' : ''),
	now,
	lastActivityOf: (id) => activity[id] ?? null,
});
const handler = (registry: SessionRegistry, plan: string, activity: Record<string, number | null>) => {
	const found = mainSessionFor(registry, plan, lookup(activity));
	return found ? `${found.owner.kind}:${found.owner.id}:${found.entry.sessionId.slice(0, 8)}` : 'none';
};

describe('mainSessionFor', () => {
	const both = (): SessionRegistry => ({ plans: { alpha: entry(PLAN_SESSION) }, projects: { apd: entry(PROJECT_SESSION) }, workers: [] });

	test('the plan session while it is alive, also for a sub plan (through its root plan)', () => {
		assert.equal(handler(both(), 'alpha', { [PLAN_SESSION]: fresh }), 'plan:alpha:11111111');
		assert.equal(handler(both(), 'sub', { [PLAN_SESSION]: fresh }), 'plan:alpha:11111111');
	});

	test('the project main session when the plan has no plan session, or when it is stale or unknown', () => {
		const projectOnly: SessionRegistry = { ...empty(), projects: { apd: entry(PROJECT_SESSION) } };
		assert.equal(handler(projectOnly, 'alpha', {}), 'project:apd:22222222');
		assert.equal(handler(projectOnly, 'sub', {}), 'project:apd:22222222');
		assert.equal(handler(both(), 'alpha', { [PLAN_SESSION]: old }), 'project:apd:22222222', 'stale plan session');
		assert.equal(handler(both(), 'alpha', {}), 'project:apd:22222222', 'unknown liveness');
		assert.equal(handler(both(), 'alpha', { [PLAN_SESSION]: old, [PROJECT_SESSION]: old }), 'project:apd:22222222', 'the project entry, alive or not');
	});

	test('a chat plan session is alive while its host runs, whatever its transcript says', () => {
		const chat: SessionRegistry = { ...both(), plans: { alpha: entry(PLAN_SESSION, { engine: 'chat', hostPid: 4242 }) } };
		assert.equal(mainSessionFor(chat, 'alpha', { ...lookup({}), hostRunning: (pid) => pid === 4242 })?.owner.kind, 'plan');
		assert.equal(mainSessionFor(chat, 'alpha', { ...lookup({}), hostRunning: () => false })?.owner.kind, 'project');
	});

	test('no project: the plan keeps its own entry even when stale; nothing registered is none', () => {
		const loose: SessionRegistry = { ...empty(), plans: { loose: entry(OTHER) }, projects: { apd: entry(PROJECT_SESSION) } };
		assert.equal(handler(loose, 'loose', { [OTHER]: old }), 'plan:loose:33333333');
		assert.equal(handler(empty(), 'loose', {}), 'none');
		assert.equal(handler(empty(), 'alpha', {}), 'none', 'in a project with no main session');
		assert.equal(handler({ ...empty(), plans: { alpha: entry(PLAN_SESSION) } }, 'alpha', { [PLAN_SESSION]: old }), 'plan:alpha:11111111', 'its project has no main session');
	});

	test('plansHandledBy: what each session is reminded of', () => {
		const registry = both();
		const plans = ['alpha', 'sub', 'loose'];
		assert.deepEqual(plansHandledBy(registry, PLAN_SESSION, plans, lookup({ [PLAN_SESSION]: fresh })), ['alpha', 'sub']);
		assert.deepEqual(plansHandledBy(registry, PROJECT_SESSION, plans, lookup({ [PLAN_SESSION]: fresh })), []);
		assert.deepEqual(plansHandledBy(registry, PROJECT_SESSION, plans, lookup({ [PLAN_SESSION]: old })), ['alpha', 'sub'], 'a plan session that ends hands its plan back');
	});

	test('resolveMainSession reads the plans, the projects and the registry from disk', () => {
		const base = mkdtempSync(path.join(tmp, 'base-'));
		const state = path.join(base, '.runtime');
		createPlan(base, { id: 'alpha', title: 'Alpha' });
		const manifest: PlanManifest = { tasks: [{ id: '1', status: 'pending', title: 'One' }] };
		writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'plan.json'), JSON.stringify(manifest));
		createPlan(base, { id: 'sub', title: 'Sub', subplanOf: { plan: 'alpha', task: '1' } });
		createProject(base, { id: 'apd', title: 'Agent planner', session: 's', trace: 'tr_abcdefgh1' });
		writeTestRegistry(state, { plans: {}, projects: { apd: { sessionId: PROJECT_SESSION } }, workers: [] });
		assert.equal(resolveMainSession(base, state, 'sub'), null, 'alpha is not in the project yet');
		addPlans(base, 'apd', ['alpha'], { session: 's', trace: 'tr_abcdefgh1' });
		assert.deepEqual(resolveMainSession(base, state, 'sub')?.owner, { kind: 'project', id: 'apd' });
	});
});

describe('a done plan\'s registration ends', () => {
	const peer = { key: 'a'.repeat(32), owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', state: 'opened', plan: 'alpha', taskPlan: 'alpha', openedBy: PLAN_SESSION, tasks: ['1'], dispatchIds: [], worktree: 'current', mode: 'terminal', sessionIds: [], transcriptPaths: [] } as unknown as PeerEntry;
	const done = (plans: string[]) => ({ isDone: (root: string) => plans.includes(root) });

	test('withoutPlanRegistration drops the plan\'s entry and keeps every other one', () => {
		const registry: SessionRegistry = { plans: { alpha: entry(PLAN_SESSION), loose: entry(OTHER) }, projects: { apd: entry(PROJECT_SESSION) }, workers: [] };
		const next = withoutPlanRegistration(registry, 'alpha');
		assert.deepEqual(Object.keys(next.plans), ['loose']);
		assert.deepEqual(next.projects, registry.projects);
		assert.equal(withoutPlanRegistration(registry, 'none'), registry, 'no entry: the same registry');
	});

	test('an entry that still holds peers is kept: dropping it would forget workers that may still run', () => {
		const registry: SessionRegistry = { ...empty(), plans: { alpha: entry(PLAN_SESSION, { peers: { [peer.key]: peer } }) } };
		assert.equal(withoutPlanRegistration(registry, 'alpha'), registry);
	});

	test('a done plan whose session is stale or unknown has no plan session: the project main session handles it, a loose one has none', () => {
		const registry: SessionRegistry = { plans: { alpha: entry(PLAN_SESSION), loose: entry(OTHER) }, projects: { apd: entry(PROJECT_SESSION) }, workers: [] };
		const doneLookup = (activity: Record<string, number | null>) => ({ ...lookup(activity), ...done(['alpha', 'loose']) });
		assert.equal(mainSessionFor(registry, 'loose', doneLookup({ [OTHER]: old })), null, 'a stale session of a done loose plan');
		assert.equal(mainSessionFor(registry, 'loose', doneLookup({})), null, 'an unknown session of a done loose plan');
		assert.deepEqual(mainSessionFor(registry, 'sub', doneLookup({ [PLAN_SESSION]: old }))?.owner, { kind: 'project', id: 'apd' });
		assert.equal(mainSessionFor({ ...registry, projects: {} }, 'alpha', doneLookup({ [PLAN_SESSION]: old })), null, 'a done plan in a project with no main session');
		assert.equal(planSessionEntry(registry, 'alpha', true, { now, lastActivityOf: () => old }), undefined);
		assert.equal(planSessionEntry(registry, 'alpha', false, { now, lastActivityOf: () => old })?.sessionId, PLAN_SESSION, 'a plan not done keeps its stale entry');
	});

	test('a live session keeps its done plan, and a plan not done keeps its live or stale session', () => {
		const registry: SessionRegistry = { plans: { alpha: entry(PLAN_SESSION), loose: entry(OTHER) }, projects: { apd: entry(PROJECT_SESSION) }, workers: [] };
		assert.equal(handler(registry, 'alpha', { [PLAN_SESSION]: fresh }), 'plan:alpha:11111111');
		assert.deepEqual(mainSessionFor(registry, 'alpha', { ...lookup({ [PLAN_SESSION]: fresh }), ...done(['alpha']) })?.owner, { kind: 'plan', id: 'alpha' });
		assert.equal(handler(registry, 'loose', { [OTHER]: old }), 'plan:loose:33333333', 'not done: kept even when stale');
	});

	test('resolveMainSession reads the plan\'s status from disk', () => {
		const base = mkdtempSync(path.join(tmp, 'base-'));
		const state = path.join(base, '.runtime');
		createPlan(base, { id: 'loose', title: 'Loose' });
		writeTestRegistry(state, { plans: { loose: { sessionId: OTHER } }, workers: [] });
		const probe = { now, lastActivityOf: () => old };
		assert.equal(resolveMainSession(base, state, 'loose', probe)?.entry.sessionId, OTHER);
		setPlanStatus(extraPlanDir(base, 'loose'), 'done');
		assert.equal(resolveMainSession(base, state, 'loose', probe), null);
		assert.equal(resolveMainSession(base, state, 'loose', { now, lastActivityOf: () => fresh })?.entry.sessionId, OTHER, 'alive: kept');
	});
});

describe('registration', () => {
	const request = { now, lastActivityOf: (id: string) => (id === OTHER ? old : fresh) };

	test('a project main session registers into projects and keeps the plans; a plan session records its project', () => {
		const withPlan: SessionRegistry = { ...empty(), plans: { loose: entry(OTHER) } };
		const project = succeeded(projectRegistration({ ...request, registry: withPlan, projectId: 'apd', sessionId: PROJECT_SESSION, terminal: 'term_x' }));
		assert.equal(project.registry.projects.apd?.sessionId, PROJECT_SESSION);
		assert.equal(project.registry.projects.apd?.terminal, 'term_x');
		assert.deepEqual(Object.keys(project.registry.plans), ['loose'], 'the plans stay');
		const plan = succeeded(planRegistration({ ...request, registry: project.registry, planId: 'alpha', project: 'apd', sessionId: PLAN_SESSION }));
		assert.equal(plan.registry.plans.alpha?.project, 'apd');
		assert.equal(plan.registry.projects.apd?.sessionId, PROJECT_SESSION, 'the projects stay');
		assert.equal(succeeded(planRegistration({ ...request, registry: empty(), planId: 'loose', sessionId: PLAN_SESSION })).registry.plans.loose?.project, undefined);
	});

	test('one session, one role: refused both ways, naming the role it holds; --force moves it', () => {
		const asProject = succeeded(projectRegistration({ ...request, registry: empty(), projectId: 'apd', sessionId: PROJECT_SESSION })).registry;
		const toPlan = failed(planRegistration({ ...request, registry: asProject, planId: 'alpha', sessionId: PROJECT_SESSION }));
		assert.equal(toPlan.code, 'other-role');
		assert.match(toPlan.error, /already the main session of project "apd": one session holds one role/);
		const asPlan = succeeded(planRegistration({ ...request, registry: empty(), planId: 'alpha', sessionId: PLAN_SESSION })).registry;
		const toProject = failed(projectRegistration({ ...request, registry: asPlan, projectId: 'apd', sessionId: PLAN_SESSION }));
		assert.equal(toProject.code, 'other-role');
		assert.match(toProject.error, /already the plan session of plan "alpha"/);
		const moved = succeeded(projectRegistration({ ...request, registry: asPlan, projectId: 'apd', sessionId: PLAN_SESSION, force: true })).registry;
		assert.deepEqual(rolesOf(moved, PLAN_SESSION), [{ kind: 'project', id: 'apd' }]);
		const second = failed(projectRegistration({ ...request, registry: asProject, projectId: 'other', sessionId: PROJECT_SESSION }));
		assert.equal(second.code, 'already-main', 'main of two projects is the same-kind refusal');
	});

	test('takeover rules as for a plan: a live project session blocks, a stale one is taken over, --force overrides', () => {
		const registry = succeeded(projectRegistration({ ...request, registry: empty(), projectId: 'apd', sessionId: PROJECT_SESSION })).registry;
		const alive = failed(projectRegistration({ ...request, registry, projectId: 'apd', sessionId: PLAN_SESSION }));
		assert.equal(alive.code, 'alive');
		assert.match(alive.error, /project "apd" has a live main session \(22222222\.\.\.\); use --force/);
		const stale = succeeded(projectRegistration({ ...request, lastActivityOf: () => old, registry, projectId: 'apd', sessionId: PLAN_SESSION }));
		assert.ok(stale.takeover);
		assert.equal(stale.registry.projects.apd?.tookOverFrom, PROJECT_SESSION);
		assert.ok(succeeded(projectRegistration({ ...request, registry, projectId: 'apd', sessionId: PLAN_SESSION, force: true })).takeover);
	});

	test('a running chat session of a project is registered again only by its own host', () => {
		const registry: SessionRegistry = { ...empty(), projects: { apd: entry(PROJECT_SESSION, { engine: 'chat', hostPid: 4242 }) } };
		const terminal = failed(projectRegistration({ ...request, registry, projectId: 'apd', sessionId: PROJECT_SESSION, hostRunning: () => true }));
		assert.match(terminal.error, /of project "apd" runs in a dashboard chat session/);
		assert.ok(projectRegistration({ ...request, registry, projectId: 'apd', sessionId: PROJECT_SESSION, engine: 'chat', hostPid: 4242, hostRunning: () => true }).ok);
	});
});

describe('the registry file keeps projects', () => {
	test('readRegistry parses projects; a file without them, or with another shape, reads as none', () => {
		const state = mkdtempSync(path.join(tmp, 'state-'));
		writeTestRegistry(state, { plans: { alpha: { sessionId: PLAN_SESSION } }, projects: { apd: { sessionId: PROJECT_SESSION } }, workers: [] });
		assert.equal(readRegistry(state).projects.apd?.sessionId, PROJECT_SESSION);
		writeTestRegistry(state, { plans: {}, workers: [] });
		assert.deepEqual(readRegistry(state).projects, {});
		writeFileSync(registryPaths(state).file, JSON.stringify({ plans: {}, projects: ['x'], workers: [] }));
		assert.deepEqual(readRegistry(state).projects, {});
	});

	test('updateRegistry round-trips projects through a change that touches only plans or workers', () => {
		const state = mkdtempSync(path.join(tmp, 'state-'));
		writeTestRegistry(state, { plans: { alpha: { sessionId: PLAN_SESSION } }, projects: { apd: { sessionId: PROJECT_SESSION } }, workers: [] });
		updateRegistry(state, (registry) => ({ ...registry, workers: [OTHER] }));
		updateRegistry(state, (registry) => {
			delete registry.plans.alpha;
			return registry;
		});
		assert.equal(readRegistry(state).projects.apd?.sessionId, PROJECT_SESSION);
	});

	test('clearStaleChatHosts (the daemon) keeps projects while it parks a dead plan host', async () => {
		const state = mkdtempSync(path.join(tmp, 'state-'));
		mkdirSync(path.join(state, 'chat-hosts'), { recursive: true });
		writeTestRegistry(state, { plans: { alpha: { sessionId: PLAN_SESSION, engine: 'chat', hostPid: 999999 } }, projects: { apd: { sessionId: PROJECT_SESSION } }, workers: [] });
		assert.deepEqual(await clearStaleChatHosts(state), ['alpha']);
		const registry = readRegistry(state);
		assert.equal(registry.plans.alpha?.hostPid, undefined);
		assert.equal(registry.projects.apd?.sessionId, PROJECT_SESSION);
	});
});
