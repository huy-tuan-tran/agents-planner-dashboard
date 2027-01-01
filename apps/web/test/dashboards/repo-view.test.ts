// The plans page's other dashboards on the machine server (apps/web/ui/plans/repo-view.ts): the filter, each section's chip, notice and plans
// line, a card's joined numbers, and links that stay on this server, under the other dashboard's /d/<name>/.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { defined } from '@agent-planner/test-support/values.ts';
import { loadedChip, otherProjectNeedsMe, repoSections, statsParts } from '../../ui/plans/repo-view.ts';
import { projectCardView, sessionChip } from '../../ui/project/project-view.ts';
import type { DashboardProjectStats, OtherDashboard, OtherProjectSummary } from '../../ui/lib/types.ts';

const NOW = Date.parse('2026-11-25T12:00:00Z');

const stats = (overrides: Partial<DashboardProjectStats> = {}): DashboardProjectStats => ({ toReview: 0, oldestToReviewAt: null, lastActivityAt: null, planSessionsAlive: 0, planSessionsTotal: 0, taskPeersRunning: 0, tasksDone: 0, tasksTotal: 0, waitingUser: 0, blocked: 0, ...overrides });
const session = { state: 'alive' as const, sessionShort: '', lastActivityAt: null, owned: false };

function project(id: string, overrides: Partial<DashboardProjectStats> = {}): OtherProjectSummary {
	return { id, title: id.toUpperCase(), status: 'active', plans: [{ id: `${id}-plan`, title: 'Plan', status: 'active', tasks: { total: 2, done: 1, draft: 0 }, waiting: { toReview: 0, pickup: 0, openComments: 0 }, session, subplans: [] }], waiting: { toReview: 0, pickup: 0, openComments: 0 }, main: session, planSessionsAlive: 1, href: `/d/other/project/${id}`, stats: stats(overrides) };
}

function repo(name: string, overrides: Partial<OtherDashboard> = {}): OtherDashboard {
	return { name, loaded: true, state: 'ok', projects: [], loosePlans: { count: 0, toReview: 0, waitingUser: 0 }, checkedAt: '2026-11-25T11:59:00Z', ...overrides };
}

describe('repoSections', () => {
	const others = [repo('quiet', { projects: [project('calm')] }), repo('busy', { loaded: false, projects: [project('urgent', { toReview: 2 }), project('calm')], loosePlans: { count: 3, toReview: 0, waitingUser: 1 } })];

	test('all: every dashboard with every card, its base on this server and whether it is in use', () => {
		const sections = repoSections(others, 'all');
		assert.deepEqual(sections.map((section) => `${section.name} ${section.base} ${section.chip.text} ${section.projects.length}`), ['quiet /d/quiet in use 1', 'busy /d/busy idle 2']);
		assert.equal(sections[1]?.loosePlans, '3 plans in no project: 1 waiting on you');
	});

	test('this dashboard hides the others; needs me keeps only the cards and lines that need the user', () => {
		assert.deepEqual(repoSections(others, 'this'), []);
		const sections = repoSections(others, 'needs-me');
		assert.deepEqual(sections.map((section) => `${section.name}: ${section.projects.map((one) => one.id).join(',')}`), ['busy: urgent']);
		assert.equal(otherProjectNeedsMe(project('x', { waitingUser: 1 })), true);
		assert.equal(otherProjectNeedsMe(project('x')), false);
	});

	test('a skipped entry says so and links nowhere', () => {
		const [skipped] = repoSections([repo('bad', { state: 'skipped' })], 'all');
		assert.equal(skipped?.notice, 'Skipped: its entry on the list of dashboards fails a check (dashboards.ts list says why).');
		assert.equal(skipped?.base, '');
	});
});

describe('chips and numbers', () => {
	test('the in-use chip', () => {
		assert.deepEqual(loadedChip({ loaded: true }), { state: 'alive', text: 'in use' });
		assert.deepEqual(loadedChip({ loaded: false }), { state: 'none', text: 'idle' });
	});

	test('a card\'s joined numbers', () => {
		const parts = statsParts(stats({ toReview: 2, oldestToReviewAt: '2026-11-23T12:00:00Z', waitingUser: 1, blocked: 1, tasksDone: 3, tasksTotal: 5, planSessionsAlive: 1, planSessionsTotal: 2, taskPeersRunning: 2, lastActivityAt: '2026-11-25T11:00:00Z' }), NOW);
		assert.deepEqual(parts, ['2 to review (oldest 2 days)', '1 task waiting on you', '1 blocked', '3 / 5 tasks done', '2 task peers running', 'last activity 1h ago']);
		assert.deepEqual(statsParts(stats(), NOW), []);
		const card = projectCardView({ ...project('apd'), plans: [{ ...defined(project('apd').plans[0], 'the project\'s plan'), status: 'done' }] }, '/d/other');
		assert.equal(card.planSessions, '', 'a done plan\'s session counts nowhere on another dashboard\'s card, as on this one\'s');
	});

	test('another dashboard\'s card links to its pages on this server and names no session id', () => {
		const card = projectCardView(project('apd'), '/d/other');
		assert.equal(card.href, '/d/other/project/apd');
		assert.deepEqual(card.plans.map((row) => row.href), ['/d/other/plan/apd-plan']);
		assert.equal(card.tasksHref, '/d/other/project/apd#tasks');
		assert.equal(sessionChip(session, 'Main session', 'none').text, 'Main session: alive');
	});
});
