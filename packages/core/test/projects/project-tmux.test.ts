// The dashboard's own tmux session names (packages/core/src/integrations/transports.ts): a project's dashboard-project_<id> can never be a plan's
// dashboard-<plan>, the target pattern takes both, and the old project name dashboard-project-<id> (which plan "project-<id>" uses too) belongs
// to whichever owner registered it last.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { PLAN_ID_RE } from '@agent-planner/core/storage/plans.ts';
import { TMUX_TARGET_RE, dashboardSessionHolder, legacyProjectTmuxSession, planTmuxSession, projectTmuxSession, withOwnTmux } from '@agent-planner/core/integrations/transports.ts';
import type { MainSessionEntry, SessionRegistry } from '@agent-planner/core/types/sessions.ts';

const entry = (sessionId: string, target: string, registeredAt: string, socket?: string): MainSessionEntry => ({ sessionId, terminal: null, tmux: { target, ...(socket && { socket }) }, registeredAt });

describe('dashboard tmux session names', () => {
	test('a project\'s name holds a character no plan id has, so no plan id produces it; both pass the target pattern', () => {
		assert.equal(projectTmuxSession('apd'), 'dashboard-project_apd');
		for (const project of ['x', 'apd', 'a-b', 'x'.repeat(40)]) {
			const name = projectTmuxSession(project);
			const asPlan = name.slice('dashboard-'.length);
			assert.equal(PLAN_ID_RE.test(asPlan), false, `${asPlan} is no plan id`);
			assert.notEqual(name, planTmuxSession(`project-${project}`), 'the plan that used to clash');
		}
		for (const name of [projectTmuxSession('apd'), projectTmuxSession('a'.repeat(40)), planTmuxSession('project-apd'), legacyProjectTmuxSession('apd'), '%7']) assert.ok(TMUX_TARGET_RE.test(name), name);
		for (const bad of ['dashboard-project_', 'dashboard-project_Apd', 'dashboard-plan_x', 'dashboard-project_apd:1', 'dashboard-project_apd.0', 'other']) assert.equal(TMUX_TARGET_RE.test(bad), false, bad);
	});

	test('the old project name belongs to whoever registered it last; only dashboard sessions on the default socket count', () => {
		const old = legacyProjectTmuxSession('apd');
		const project = entry('p-1', old, '2026-11-23T10:00:00.000Z');
		const plan = entry('q-1', old, '2026-11-23T11:00:00.000Z');
		const registry: SessionRegistry = { plans: { 'project-apd': plan }, projects: { apd: project }, workers: [] };
		assert.deepEqual(dashboardSessionHolder(registry, old)?.owner, { kind: 'plan', id: 'project-apd' }, 'the plan started it later');
		assert.equal(withOwnTmux(registry, project).tmux, undefined, 'the project may not type into the plan\'s session');
		assert.equal(withOwnTmux(registry, plan).tmux?.target, old);
		const earlierPlan: SessionRegistry = { ...registry, plans: { 'project-apd': { ...plan, registeredAt: '2026-11-23T09:00:00.000Z' } } };
		assert.deepEqual(dashboardSessionHolder(earlierPlan, old)?.owner, { kind: 'project', id: 'apd' }, 'a project session under the old name stays the project\'s');
		assert.equal(withOwnTmux(earlierPlan, project).tmux?.target, old);
		assert.equal(dashboardSessionHolder(registry, projectTmuxSession('apd')), null, 'nobody registered the new name yet');
		const elsewhere = entry('r-1', old, '2026-11-23T12:00:00.000Z', '/tmp/other.sock');
		assert.deepEqual(dashboardSessionHolder({ ...registry, projects: { ...registry.projects, other: elsewhere } }, old)?.owner, { kind: 'plan', id: 'project-apd' }, 'a session on another tmux server is not a dashboard session');
		const pane = entry('s-1', '%7', '2026-11-23T12:00:00.000Z');
		assert.equal(withOwnTmux(registry, pane), pane, 'a pane a session registered from its own tmux is left as it is');
	});
});
