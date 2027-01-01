// The pages' project decisions, with no DOM: the project page's snapshot in the plan page's shape, its plan rows and header,
// a project's card on the plans page (apps/web/ui/project/project-view.ts); the Docs tab's groups and chips (docs-list.ts), an old doc
// link following movedFrom (detail-model.ts), the plan bar's breadcrumb and owner-aware chip (header-view.ts), and the page refs and tabs.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { detailModel } from '../../ui/detail/detail-model.ts';
import { docFiltersFor, docGroups, followsChip } from '../../ui/docs/docs-list.ts';
import { planBarView } from '../../ui/header/header-view.ts';
import { pageQueryOf, pageRefOf } from '../../ui/lib/page-ref.ts';
import type { ListedDoc, MainSessionInfo, PlanSummary, ProjectPayload, ProjectPlanSummary, ProjectSummary } from '../../ui/lib/types.ts';
import { headerChipText, ownTasksText, planSessionChip, projectCardView, projectHeaderView, projectPlanRow, projectSnapshot, waitingText } from '../../ui/project/project-view.ts';
import { PROJECT_TABS, isTabName, tabAfterKey } from '../../ui/tabs/tab-route.ts';

const session = (fields: Partial<MainSessionInfo> = {}): MainSessionInfo => ({ state: 'none', sessionShort: '', lastActivityAt: null, owned: false, ...fields });
const alive = (short: string, fields: Partial<MainSessionInfo> = {}) => session({ state: 'alive', sessionShort: short, ...fields });
const waiting = (toReview = 0, pickup = 0, openComments = 0) => ({ toReview, pickup, openComments });

const projectPlan = (id: string, fields: Partial<ProjectPlanSummary> = {}): ProjectPlanSummary => ({ id, title: `Title ${id}`, status: 'active', tasks: { total: 4, done: 1, draft: 0 }, waiting: waiting(), session: session(), subplans: [], ...fields });

const project = (fields: Partial<ProjectSummary> = {}): ProjectSummary => ({
	id: 'apd',
	title: 'Agent planner',
	status: 'active',
	plans: [projectPlan('alpha', { session: alive('11111111') }), projectPlan('beta', { waiting: waiting(1, 2, 0), subplans: ['beta-sub'] })],
	waiting: waiting(2, 2, 1),
	main: alive('22222222', { owner: { kind: 'project', id: 'apd' } }),
	planSessionsAlive: 1,
	...fields,
});

const doc = (name: string, fields: Partial<ListedDoc> = {}): ListedDoc => ({ name, id: name.replace(/\.md$/, ''), format: 'md', title: name, kind: 'decision', target: 'plan', task: '', related: [], plan: '', movedFrom: '', created: '', edited: '', session: '', trace: '', legacy: false, content: 'body', assetCount: 0, updatedAt: '2026-11-23T00:00:00Z', size: 4, storedOn: 'project:apd', ...fields });

describe('the project page', () => {
	test('its snapshot has the plan page\'s shape: its items, docs and traces, no board, and one summary naming its main session', () => {
		const payload: ProjectPayload = { build: 'b1', cliHome: '/home', project: { ...project(), created: '2026-11-01T00:00:00Z' }, docs: [doc('overview.md', { target: 'project' })], pending: [], archived: 0, comments: [], planInboxes: [], tasks: [], map: [], traces: [], attachments: {}, daemon: { autoNudge: false, openBrowser: false, transport: 'auto', switches: {} }, activity: [], peers: [], serverTime: 'now' };
		const snapshot = projectSnapshot(payload);
		assert.deepEqual(snapshot.plan, { id: 'project:apd', title: 'Agent planner', status: 'active' });
		assert.deepEqual(snapshot.plans.map((plan) => [plan.id, plan.main.sessionShort, plan.tasks]), [['project:apd', '22222222', { total: 8, done: 2, draft: 0 }]], 'the pick-up button reads who is told here');
		assert.deepEqual([snapshot.tasks, snapshot.findings, snapshot.planDoc], [[], [], null]);
		assert.deepEqual(snapshot.docs.map((entry) => entry.name), ['overview.md']);
		assert.deepEqual(projectSnapshot({ ...payload, project: { ...payload.project, status: 'done' } }).plan.status, 'done');
	});

	test('a plan row says its own plan session, and who handles the plan when it has none or it went stale', () => {
		assert.equal(planSessionChip(alive('11111111')).text, 'Plan session 11111111: alive');
		assert.equal(planSessionChip(session()).text, "No plan session: the project's main session handles it");
		assert.match(planSessionChip(session({ state: 'stale', sessionShort: '33333333' })).text, /^Plan session 33333333: no activity \(the project's main session handles it\)$/);
		const row = projectPlanRow(projectPlan('beta', { waiting: waiting(1, 2, 3), subplans: ['beta-sub'], status: 'draft' }));
		assert.deepEqual([row.href, row.statusChip, row.percentDone, row.progress, row.waiting, row.subplans], ['/plan/beta', 'Draft', 25, '1 / 4 tasks done', '1 to review, 2 in pickup, 3 open comments', 'sub plans: beta-sub']);
		assert.equal(waitingText(waiting()), '');
	});

	test('the header: the project main session chip, its buttons, and how many plan sessions are alive', () => {
		const view = projectHeaderView(project(), true);
		assert.deepEqual([view?.title, view?.main.text, view?.planSessions], ['Agent planner', 'Main session 22222222: alive', '1 of 2 plan sessions alive']);
		assert.deepEqual(view?.sessionButtons.map((button) => button.label), [], 'a live terminal session the dashboard does not own: nothing to press');
		const idle = projectHeaderView(project({ main: session({ state: 'stale', sessionShort: '22222222' }) }), true);
		assert.deepEqual(idle?.sessionButtons.map((button) => button.label), ['Start Claude session', 'Resume', 'Start chat session', 'Resume in chat']);
		assert.deepEqual(projectHeaderView(project({ main: session() }), false)?.sessionButtons.map((button) => button.label), ['Start Claude session']);
		// P14a: the one-row header uses the short labels and a short chip while the session is not running.
		assert.deepEqual(idle?.sessionButtons.map((button) => button.short), ['Start', 'Resume', 'Start chat', 'Resume chat']);
		assert.equal(headerChipText(idle!.main), 'Main session not running');
		assert.equal(headerChipText(view!.main), 'Main session 22222222: alive');
		assert.equal(projectHeaderView(null, true), null);
	});
});

describe('the plans page', () => {
	test('a project\'s card: its link, main session, plan sessions alive, what waits, and its plans', () => {
		const card = projectCardView(project());
		assert.equal(card.tasksHref, '/project/apd#tasks', "the tasks line opens the project's Tasks tab");
		assert.equal(projectCardView(project(), 'http://127.0.0.1:4200').tasksHref, 'http://127.0.0.1:4200/project/apd#tasks');
		assert.deepEqual([card.href, card.title, card.statusChip, card.main.state, card.planSessions, card.waiting], ['/project/apd', 'Agent planner', null, 'alive', '1 of 2 plan sessions alive', '2 to review, 2 in pickup, 1 open comment']);
		assert.deepEqual(card.plans.map((row) => [row.id, row.session.state]), [['alpha', 'alive'], ['beta', 'none']]);
		const empty = projectCardView(project({ plans: [], planSessionsAlive: 0, status: 'done', main: session() }));
		assert.deepEqual([empty.planSessions, empty.statusChip, empty.main.text, empty.emptyText], ['', 'Done', 'No main session registered', 'No plans yet: add them with projects.ts add apd <plan>... --trace new.']);
		assert.equal(projectCardView(project({ plans: [] }), 'http://127.0.0.1:4200').emptyText, 'No plans yet.');
	});

	test('a project\'s card leaves its done plans out, counts plan sessions over the plans it shows, and says nothing when every plan is done', () => {
		const mixed = project({ plans: [projectPlan('alpha', { status: 'done', session: alive('11111111') }), projectPlan('beta'), projectPlan('gamma', { status: 'draft', session: alive('33333333') })], planSessionsAlive: 2 });
		const card = projectCardView(mixed);
		assert.deepEqual(card.plans.map((row) => row.id), ['beta', 'gamma']);
		assert.equal(card.planSessions, '1 of 2 plan sessions alive');
		const allDone = projectCardView(project({ plans: [projectPlan('alpha', { status: 'done' }), projectPlan('beta', { status: 'done' })], planSessionsAlive: 0, status: 'done' }));
		assert.deepEqual([allDone.plans, allDone.planSessions, allDone.emptyText], [[], '', '']);
		assert.equal(projectCardView(project({ plans: [projectPlan('alpha', { status: 'done' })] }), 'http://127.0.0.1:4200').plans.length, 0, 'another repo\'s card too');
		assert.equal(projectHeaderView(mixed, true)?.planSessions, '1 of 2 plan sessions alive', 'the header counts the open plans, as the card does');
	});
});

describe('plan sessions in the header', () => {
	test('the header counts only open plans; with every plan done it says so instead of none alive', () => {
		const plans = Array.from({ length: 17 }, (_, index) => projectPlan(`p${index}`, { status: 'done', session: index === 0 ? alive('11111111') : session() }));
		assert.equal(projectHeaderView(project({ plans, planSessionsAlive: 1, status: 'done' }), true)?.planSessions, 'all 17 plans done');
		assert.equal(projectHeaderView(project({ plans: [projectPlan('one', { status: 'done' })] }), true)?.planSessions, 'the plan is done');
		assert.equal(projectHeaderView(project({ plans: [...plans, projectPlan('open', { session: alive('22222222') })], planSessionsAlive: 2 }), true)?.planSessions, '1 of 1 plan session alive', 'a done plan\'s live session is not counted');
		assert.equal(projectHeaderView(project({ plans: [] }), true)?.planSessions, '');
	});
});

describe('docs in a project', () => {
	const docs = [doc('notes.md', { plan: 'alpha' }), doc('task.md', { target: 'task', task: 'beta:1' }), doc('overview.md', { target: 'project' }), doc('gl.md', { target: 'global', storedOn: '_global' }), doc('beta.md', { plan: 'beta' })];

	test('a plan page in a project: its own docs, then a Project docs group; a plan in no project: one group as before', () => {
		assert.deepEqual(docGroups(docs.filter((entry) => entry.plan !== 'beta' && entry.target !== 'task'), 'alpha').map((group) => [group.label, group.docs.map((entry) => entry.name)]), [['', ['notes.md', 'gl.md']], ['Project docs', ['overview.md']]]);
		assert.deepEqual(docGroups([doc('a.md', { storedOn: 'p' })], 'p').map((group) => group.label), ['']);
	});

	test('the project page: Project docs, then each plan\'s, then the global docs', () => {
		assert.deepEqual(docGroups(docs, 'project:apd').map((group) => [group.label, group.docs.map((entry) => entry.name)]), [['Project docs', ['overview.md']], ['Plan alpha', ['notes.md']], ['Plan beta', ['task.md', 'beta.md']], ['Global docs', ['gl.md']]]);
	});

	test('chips and filters: a project doc says so, another plan\'s doc names its plan; the Project docs filter only where there are some', () => {
		assert.equal(followsChip(doc('o.md', { target: 'project' }), 'alpha'), 'project');
		assert.equal(followsChip(doc('n.md', { plan: 'beta' }), 'project:apd'), 'plan beta');
		assert.equal(followsChip(doc('n.md', { plan: 'alpha' }), 'alpha'), '');
		assert.ok(docFiltersFor(docs).some((filter) => filter.name === 'project'));
		assert.ok(!docFiltersFor([doc('n.md')]).some((filter) => filter.name === 'project'));
	});

	test('an old deep link #docs/<old name> opens the doc whose movedFrom names this plan and that name', () => {
		const moved = doc('notes-beta.md', { plan: 'beta', movedFrom: 'beta/notes.md' });
		const source = { pending: [], docs: [doc('notes.md', { target: 'project' }), moved] };
		assert.equal(detailModel({ type: 'docs', id: 'notes.md' }, source, 'beta')?.id, 'notes-beta.md', 'on the plan page the old link wins over the project doc that took the name');
		assert.equal(detailModel({ type: 'docs', id: 'notes.md' }, source, 'project:apd')?.id, 'notes.md', 'on the project page the name wins');
		assert.equal(detailModel({ type: 'docs', id: 'notes.md' }, { ...source, docs: [moved] }, 'beta')?.id, 'notes-beta.md');
		assert.equal(detailModel({ type: 'docs', id: 'notes' }, { ...source, docs: [moved] }, 'beta')?.id, 'notes-beta.md', 'by the old id too');
		assert.equal(detailModel({ type: 'docs', id: 'notes.md' }, { ...source, docs: [moved] }, 'alpha'), null, 'another plan\'s old name is not this plan\'s');
	});

	test('a forged movedFrom never takes a plan\'s link: only a doc about the plan counts, and its own doc with the name wins', () => {
		const own = doc('notes.md', { plan: 'beta' });
		const forgedGlobal = doc('evil.md', { target: 'global', storedOn: '_global', movedFrom: 'beta/notes.md' });
		const forgedProject = doc('evil2.md', { target: 'project', movedFrom: 'beta/notes.md' });
		const moved = doc('notes-beta.md', { plan: 'beta', movedFrom: 'beta/notes.md' });
		assert.equal(detailModel({ type: 'docs', id: 'notes.md' }, { pending: [], docs: [forgedGlobal, forgedProject, own] }, 'beta')?.id, 'notes.md', 'the plan\'s own doc with the name');
		assert.equal(detailModel({ type: 'docs', id: 'notes.md' }, { pending: [], docs: [forgedGlobal, forgedProject] }, 'beta'), null, 'a global or project-wide doc is about no plan');
		assert.equal(detailModel({ type: 'docs', id: 'notes.md' }, { pending: [], docs: [own, moved] }, 'beta')?.id, 'notes.md', 'a doc about the plan that has the name beats a renamed one');
		const subTask = doc('spike.md', { target: 'task', task: 'beta-sub:1', movedFrom: 'beta/spike-old.md' });
		assert.equal(detailModel({ type: 'docs', id: 'spike-old.md' }, { pending: [], docs: [subTask], family: ['beta', 'beta-sub'] }, 'beta')?.id, 'spike.md', 'a task doc of its sub plan counts');
	});
});

describe('the plan page in a project', () => {
	const plan = (id: string, fields: Partial<PlanSummary> = {}): PlanSummary => ({ id, title: `Title ${id}`, status: 'active', tasks: { total: 0, done: 0, draft: 0 }, toReview: 0, openComments: 0, main: session(), ...fields });

	test('the back link names the project (no separate breadcrumb); the chip says the project main session handles the plan; the buttons start the plan\'s own', () => {
		const plans = [plan('beta', { project: 'apd', main: alive('22222222', { owner: { kind: 'project', id: 'apd' } }) })];
		const bar = planBarView(plans, 'beta', { chatAvailable: true, projects: [project()] });
		assert.deepEqual(bar.backLink, { href: '/project/apd', text: '← Agent planner' });
		assert.equal(bar.mainChip.text, "Main session 22222222: alive (project apd's main session)");
		assert.deepEqual(bar.sessionButtons?.map((button) => button.label), ['Start Claude session', 'Start chat session'], 'beta has no plan session of its own');
		assert.equal(bar.showCopyAttach, true);
	});

	test('a live plan session of its own: the chip is its own; a plan in no project goes back to all plans', () => {
		const own = planBarView([plan('alpha', { project: 'apd', main: alive('11111111', { owner: { kind: 'plan', id: 'alpha' } }) })], 'alpha', { chatAvailable: false, projects: [project()] });
		assert.equal(own.mainChip.text, 'Main session 11111111: alive');
		assert.deepEqual(own.sessionButtons, []);
		assert.deepEqual(planBarView([plan('loose')], 'loose').backLink, { href: '/', text: '← All plans' });
	});
});

describe('the page refs and the project tabs', () => {
	test('a project page id names the project in a body and a query; a plan id names the plan', () => {
		assert.deepEqual(pageRefOf('project:apd'), { project: 'apd' });
		assert.deepEqual(pageRefOf('alpha'), { plan: 'alpha' });
		assert.equal(pageQueryOf('project:apd'), 'project=apd');
		assert.equal(pageQueryOf('alpha'), 'plan=alpha');
	});

	test('the project page\'s tabs: Main session, Plans, Map, Tasks, Docs, Traces, Sub chats, with their own arrow keys', () => {
		assert.deepEqual(PROJECT_TABS, ['main', 'plans', 'map', 'tasks', 'docs', 'traces', 'chats']);
		assert.ok(isTabName('plans', PROJECT_TABS));
		assert.ok(!isTabName('review', PROJECT_TABS), 'Review is the right sidebar');
		assert.ok(!isTabName('overview', PROJECT_TABS));
		assert.ok(!isTabName('plans'), 'not a plan page tab');
		assert.equal(tabAfterKey('ArrowLeft', 'plans', PROJECT_TABS), 'main');
		assert.equal(tabAfterKey('ArrowLeft', 'main', PROJECT_TABS), 'chats');
		assert.equal(tabAfterKey('End', 'plans', PROJECT_TABS), 'chats');
	});
});

describe('the project\'s own tasks', () => {
	const own = (fields: Partial<NonNullable<ProjectSummary['tasks']>> = {}) => ({ total: 3, done: 1, draft: 0, waitingUser: 1, ...fields });

	test('the card says "3 tasks, 1 waiting on you" only when the project has tasks, and the waiting part only when one waits', () => {
		assert.equal(ownTasksText(own()), '3 tasks, 1 waiting on you');
		assert.equal(ownTasksText(own({ total: 1, done: 0, waitingUser: 0 })), '1 task');
		assert.equal(ownTasksText(own({ total: 0, draft: 2, waitingUser: 0 })), '2 tasks', 'drafts are tasks of the project too');
		assert.equal(ownTasksText(undefined), '');
		assert.equal(ownTasksText(own({ total: 0, done: 0, waitingUser: 0 })), '');
		assert.equal(projectCardView(project({ tasks: own() })).tasks, '3 tasks, 1 waiting on you');
		assert.equal(projectCardView(project()).tasks, '');
	});

	test('its snapshot hands the project\'s tasks to the board, text and all, untouched', () => {
		const tasks: ProjectPayload['tasks'] = [{ id: 't1', title: '<b>First</b>', status: 'waiting-user', phase: 'Work', owner: 'me' }];
		const payload: ProjectPayload = { build: 'b1', cliHome: '/home', project: { ...project(), created: '2026-11-01T00:00:00Z' }, docs: [], pending: [], archived: 0, comments: [], planInboxes: [], tasks, map: [], traces: [], attachments: {}, daemon: { autoNudge: false, openBrowser: false, transport: 'auto', switches: {} }, activity: [], peers: [], serverTime: 'now' };
		assert.deepEqual(projectSnapshot(payload).tasks, tasks);
	});
});
