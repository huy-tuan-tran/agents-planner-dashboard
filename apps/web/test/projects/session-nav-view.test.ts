// The Sessions sidebar (apps/web/ui/sessions/session-nav-view.ts): which active sessions it lists, the state each shows (working, idle, waiting
// on you), where one click goes, and that an ended session is not listed. The layout (it fits beside the page at 1440px and folds away at phone
// width) is pinned in apps/web/test/projects/session-nav-layout.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { NAV_STATE_TEXT, type SessionNavInput, sessionNav, navCount } from '../../ui/sessions/session-nav-view.ts';
import type { MainSessionInfo, OtherDashboard, OtherProjectSummary, PeerSummary, PlanSummary, ProjectPlanSummary, ProjectSummary } from '../../ui/lib/types.ts';

const NOW = Date.parse('2026-12-03T10:00:00.000Z');
const ago = (seconds: number): string => new Date(NOW - seconds * 1000).toISOString();
const session = (fields: Partial<MainSessionInfo> = {}): MainSessionInfo => ({ state: 'alive', sessionShort: 'aaaa1111', lastActivityAt: ago(10), owned: false, ...fields });
const NONE = session({ state: 'none', sessionShort: '', lastActivityAt: null });
const waiting = (toReview = 0) => ({ toReview, pickup: 0, openComments: 0 });
const planRow = (id: string, fields: Partial<ProjectPlanSummary> = {}): ProjectPlanSummary => ({ id, title: `Plan ${id}`, status: 'active', tasks: { total: 1, done: 0, draft: 0 }, waiting: waiting(), session: NONE, subplans: [], ...fields });
const project = (fields: Partial<ProjectSummary> = {}): ProjectSummary => ({ id: 'apd', title: 'Agent planner', status: 'active', plans: [], waiting: waiting(), main: session(), planSessionsAlive: 0, ...fields });
const peer = (fields: Partial<PeerSummary> = {}): PeerSummary => ({ short: 'cccc3333', role: 'task-peer', owner: { kind: 'project', id: 'apd' }, plan: 'project:apd', taskPlan: 'project:apd', tasks: ['p1'], worktree: 'apd-p1', mode: 'terminal', sessions: ['cccc3333-0000-4000-8000-000000000000'], state: 'working', reachable: true, lastActivityAt: null, unfinished: true, canShow: true, ...fields });
const other = (name: string, projects: Partial<OtherProjectSummary>[]): OtherDashboard => ({
	name,
	loaded: true,
	state: 'ok',
	loosePlans: { count: 0, toReview: 0, waitingUser: 0 },
	checkedAt: ago(0),
	projects: projects.map((fields) => ({
		...project({ main: session({ sessionShort: '', lastActivityAt: null }) }),
		href: `/d/${name}/project/${fields.id ?? 'apd'}`,
		stats: { toReview: 0, oldestToReviewAt: null, lastActivityAt: null, planSessionsAlive: 0, planSessionsTotal: 0, taskPeersRunning: 0, tasksDone: 0, tasksTotal: 0, waitingUser: 0, blocked: 0 },
		...fields,
	})),
});
const input = (fields: Partial<SessionNavInput> = {}): SessionNavInput => ({ page: 'project:apd', projects: [project()], plans: [], peers: [], others: [], now: NOW, ...fields });
const flat = (fields: Partial<SessionNavInput> = {}) => sessionNav(input(fields)).flatMap((group) => group.sessions);

test("on a project page it lists the project's main session, each live plan session and each open peer, with one click to each", () => {
	const groups = sessionNav(input({
		projects: [project({ plans: [planRow('alpha', { session: session({ sessionShort: 'bbbb2222' }) }), planRow('beta')] })],
		peers: [peer()],
	}));
	assert.deepEqual(groups.map((group) => group.title), ['Agent planner']);
	assert.deepEqual(groups[0]?.sessions.map((row) => [row.kind, row.name, row.href, row.current]), [
		['main', 'Main session', '/project/apd#sessions', true],
		['plan', 'Plan alpha', '/plan/alpha#sessions', false],
		['peer', 'Peer cccc3333 · p1', '#chats/cccc3333', false],
	]);
});

test('ended sessions are not listed: no session, a stale or unknown one, a chat host that stopped, crashed or was taken over, a closed, exited or failed peer', () => {
	const rows = flat({
		projects: [project({
			main: session({ state: 'stale' }),
			plans: [
				planRow('none'),
				planRow('unknown', { session: session({ state: 'unknown' }) }),
				planRow('stopped', { session: session({ chatState: 'stopped' }) }),
				planRow('crashed', { session: session({ chatState: 'crashed' }) }),
				planRow('taken', { session: session({ chatState: 'taken-over' }) }),
				planRow('live', { session: session({ sessionShort: 'bbbb2222' }) }),
			],
		})],
		peers: [peer({ short: 'dddd0001', state: 'closed', unfinished: false }), peer({ short: 'dddd0002', state: 'exited' }), peer({ short: 'dddd0003', state: 'failed' }), peer({ short: 'dddd0004', state: 'done', unfinished: false })],
	});
	assert.deepEqual(rows.map((row) => row.name), ['Plan live', 'Peer dddd0004 · p1'], 'a peer that reported done is still open (its worker lives until the main session closes it)');
});

test('the state: a prompt waiting is waiting on you; recent activity is working; a live session with cards to review is waiting on you; else idle', () => {
	const state = (main: MainSessionInfo, toReview = 0) => flat({ projects: [project({ main, waiting: waiting(toReview) })] })[0]?.state;
	assert.equal(state(session({ lastActivityAt: ago(30) })), 'working');
	assert.equal(state(session({ lastActivityAt: ago(600) })), 'idle');
	assert.equal(state(session({ lastActivityAt: null })), 'idle');
	assert.equal(state(session({ lastActivityAt: ago(600) }), 2), 'waiting', "the project's own cards in Pending review");
	assert.equal(state(session({ lastActivityAt: ago(30) }), 2), 'working', 'a session at work is working, whatever waits');
	assert.equal(state(session({ chatState: 'waiting', lastActivityAt: ago(5) })), 'waiting', 'a chat session with a prompt card open');
	assert.equal(state(session({ chatState: 'working', lastActivityAt: ago(900) })), 'working');
	assert.equal(state(session({ chatState: 'starting' })), 'working');
	assert.equal(state(session({ chatState: 'idle', lastActivityAt: ago(5) })), 'idle');
	// P13a: Brainstorm asks and summaries wait in Pending review but do not need the user; only the other cards do.
	const onlyAsks = (main: MainSessionInfo) => flat({ projects: [project({ main, waiting: { toReview: 2, needsYou: 0, pickup: 0, openComments: 0 } })] })[0]?.state;
	assert.equal(onlyAsks(session({ lastActivityAt: ago(600) })), 'idle', 'asks and summaries only: idle, not waiting on you');
	assert.equal(flat({ projects: [project({ main: session({ lastActivityAt: ago(600) }), waiting: { toReview: 3, needsYou: 1, pickup: 0, openComments: 0 } })] })[0]?.state, 'waiting', 'a review or question card waits');
	assert.deepEqual(NAV_STATE_TEXT, { working: 'working', idle: 'idle', waiting: 'waiting on you' });
});

test("the project main session waits on you only for the project's own cards: a plan's cards make that plan's session wait", () => {
	const rows = flat({
		projects: [project({
			main: session({ lastActivityAt: ago(600) }),
			waiting: waiting(3),
			plans: [planRow('alpha', { waiting: waiting(3), session: session({ sessionShort: 'bbbb2222', lastActivityAt: ago(600) }) })],
		})],
	});
	assert.deepEqual(rows.map((row) => [row.name, row.state]), [['Main session', 'idle'], ['Plan alpha', 'waiting']]);
});

test('a peer: working or launching is working, waiting on a prompt is waiting on you, reported done or start unknown is idle; a chat peer says so', () => {
	const rows = flat({ peers: [peer({ short: 'eeee0001', state: 'launching' }), peer({ short: 'eeee0002', state: 'waiting' }), peer({ short: 'eeee0003', state: 'done' }), peer({ short: 'eeee0004', state: 'unknown', mode: 'chat' })] });
	assert.deepEqual(rows.slice(1).map((row) => [row.name, row.state, row.kind]), [
		['Peer eeee0001 · p1', 'working', 'peer'],
		['Peer eeee0002 · p1', 'waiting', 'peer'],
		['Peer eeee0003 · p1', 'idle', 'peer'],
		['Chat peer eeee0004 · p1', 'idle', 'chat'],
	]);
});

test('a chat session (the chat engine) is listed as one, with the chat host state', () => {
	const rows = flat({ projects: [project({ main: session({ chatState: 'waiting' }), plans: [planRow('alpha', { session: session({ chatState: 'idle' }) })] })] });
	assert.deepEqual(rows.map((row) => [row.kind, row.name, row.state]), [['chat', 'Main session (chat)', 'waiting'], ['chat', 'Plan alpha (chat)', 'idle']]);
});

test("a plan session's peer is not listed twice: its plan's row carries it, and its prompt makes that row wait", () => {
	const rows = flat({
		projects: [project({ plans: [planRow('alpha', { session: session({ sessionShort: 'bbbb2222', lastActivityAt: ago(600) }) })] })],
		peers: [peer({ short: 'bbbb2222', role: 'plan-session', owner: { kind: 'plan', id: 'alpha' }, plan: 'alpha', taskPlan: 'alpha', tasks: [], state: 'waiting' })],
	});
	assert.deepEqual(rows.map((row) => [row.name, row.state]), [['Main session', 'working'], ['Plan alpha', 'waiting']]);
});

test('a plan-session peer whose plan shows no session yet is listed as the peer, opening its window', () => {
	const rows = flat({ peers: [peer({ short: 'bbbb2222', role: 'plan-session', owner: { kind: 'plan', id: 'alpha' }, plan: 'alpha', taskPlan: 'alpha', tasks: [] })] });
	assert.deepEqual(rows.slice(1).map((row) => [row.name, row.href]), [['Plan session bbbb2222 · plan alpha', '#chats/bbbb2222']]);
});

test("on a plan page the plan's own session is the current row, and the project's other sessions are one click away", () => {
	const rows = flat({ page: 'alpha', projects: [project({ plans: [planRow('alpha', { session: session({ sessionShort: 'bbbb2222' }) }), planRow('beta', { session: session({ sessionShort: 'bbbb3333' }) })] })] });
	assert.deepEqual(rows.map((row) => [row.name, row.href, row.current]), [
		['Main session', '/project/apd#sessions', false],
		['Plan alpha', '/plan/alpha#sessions', true],
		['Plan beta', '/plan/beta#sessions', false],
	]);
});

test("a plan in no project: the live plan sessions of the dashboard's loose root plans (no sub plan, none in a project)", () => {
	const plan = (id: string, fields: Partial<PlanSummary> = {}): PlanSummary => ({ id, title: `Plan ${id}`, status: 'active', tasks: { total: 0, done: 0, draft: 0 }, toReview: 0, openComments: 0, main: session(), ...fields });
	const groups = sessionNav(input({ page: 'solo', projects: [], plans: [plan('solo'), plan('other', { toReview: 1, main: session({ lastActivityAt: ago(900) }) }), plan('sub', { parent: 'solo', parentTask: '1' }), plan('inproject', { project: 'apd' }), plan('quiet', { main: NONE })] }));
	assert.deepEqual(groups.map((group) => group.title), ['Plans']);
	assert.deepEqual(groups[0]?.sessions.map((row) => [row.name, row.state, row.current, row.href]), [['Plan solo', 'working', true, '/plan/solo#sessions'], ['Plan other', 'waiting', false, '/plan/other#sessions']]);
});

test("other dashboards on the machine server: each live project main session, under its dashboard's name, opening that dashboard's page", () => {
	const groups = sessionNav(input({
		others: [
			other('axie', [{ id: 'terrarium', title: 'Terrarium', waiting: waiting(2) }, { id: 'quiet', title: 'Quiet', main: NONE }]),
			other('lab', [{ id: 'busy', title: 'Busy', stats: { toReview: 0, oldestToReviewAt: null, lastActivityAt: ago(20), planSessionsAlive: 0, planSessionsTotal: 0, taskPeersRunning: 0, tasksDone: 0, tasksTotal: 0, waitingUser: 0, blocked: 0 } }]),
			{ ...other('skipped', [{ id: 'x' }]), state: 'skipped' },
		],
	}));
	assert.deepEqual(groups.map((group) => group.title), ['Agent planner', 'axie', 'lab']);
	assert.deepEqual(groups.slice(1).map((group) => group.sessions.map((row) => [row.name, row.state, row.href, row.kind])), [
		[['Terrarium', 'waiting', '/d/axie/project/terrarium#sessions', 'other']],
		[['Busy', 'working', '/d/lab/project/busy#sessions', 'other']],
	]);
});

test('the count on the fold says how many are listed and how many wait on you', () => {
	const groups = sessionNav(input({ peers: [peer({ state: 'waiting' }), peer({ short: 'eeee0001' })] }));
	assert.deepEqual(navCount(groups), { listed: 3, waiting: 1 });
	assert.deepEqual(navCount([]), { listed: 0, waiting: 0 });
});
