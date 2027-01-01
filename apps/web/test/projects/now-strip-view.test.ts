// The Now strip at the top of the project page (apps/web/ui/project/now-strip-view.ts): each running task with who works it, its plan's progress,
// its last step and how long ago; each working peer with no running task of its own; the cards waiting on the user; and what it says when
// nothing runs. It reads the project snapshot the Sessions sidebar reads (live.project), with no poller of its own (now-strip-layout.test.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { type NowStripInput, nowStrip } from '../../ui/project/now-strip-view.ts';
import type { InboxItem, MainSessionInfo, PeerSummary, ProjectMapPlan, ProjectMapTask, ProjectPlanInbox, ProjectPlanSummary, ProjectSummary, Task } from '../../ui/lib/types.ts';

const NOW = Date.parse('2026-12-03T10:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const PEER_SESSION = '56e2da88-0000-4000-8000-000000000000';
const NONE: MainSessionInfo = { state: 'none', sessionShort: '', lastActivityAt: null, owned: false };
const waiting = { toReview: 0, pickup: 0, openComments: 0 };
const planRow = (id: string, done: number, total: number): ProjectPlanSummary => ({ id, title: `Plan ${id}`, status: 'active', tasks: { total, done, draft: 0 }, waiting, session: NONE, subplans: [] });
const project = (fields: Partial<ProjectSummary> = {}): ProjectSummary => ({ id: 'apd', title: 'Agent planner', status: 'active', plans: [], waiting, main: NONE, planSessionsAlive: 0, ...fields });
const mapTask = (id: string, fields: Partial<ProjectMapTask> = {}): ProjectMapTask => ({ id, title: `Task ${id}`, status: 'pending', ...fields });
const mapPlan = (id: string, tasks: ProjectMapTask[], fields: Partial<ProjectMapPlan> = {}): ProjectMapPlan => ({ id, title: `Plan ${id}`, status: 'active', tasks, more: 0, ...fields });
const ownTask = (id: string, fields: Partial<Task> = {}): Task => ({ id, title: `Own ${id}`, status: 'pending', ...fields }) as Task;
const peer = (fields: Partial<PeerSummary> = {}): PeerSummary => ({ short: '56e2da88', role: 'task-peer', owner: { kind: 'project', id: 'apd' }, plan: 'project:apd', taskPlan: 'project:apd', tasks: ['p1'], worktree: 'apd-p1', mode: 'terminal', sessions: [PEER_SESSION], state: 'working', reachable: true, lastActivityAt: null, unfinished: true, canShow: true, ...fields });
const card = (id: string, fields: Partial<InboxItem> = {}): InboxItem => ({ id, title: `Card ${id}`, status: 'pending', kind: 'question', ...fields }) as InboxItem;
const inbox = (plan: string, pending: InboxItem[]): ProjectPlanInbox => ({ plan, title: `Plan ${plan}`, pending, comments: [], attachments: {} as ProjectPlanInbox['attachments'] });
const input = (fields: Partial<NowStripInput> = {}): NowStripInput => ({ project: project(), map: [], tasks: [], peers: [], pending: [], planInboxes: [], now: NOW, ...fields });

test('each running task: who works it, its plan\'s progress, its last step and how long ago, and a link to it', () => {
	const strip = nowStrip(input({
		project: project({ plans: [planRow('alpha', 3, 7)], tasks: { total: 4, done: 1, draft: 0, waitingUser: 0 } }),
		map: [mapPlan('alpha', [mapTask('a-1', { status: 'done' }), mapTask('a-2', { status: 'running', agent: PEER_SESSION, agentKind: 'peer', note: 'writing the strip', updatedAt: ago(12), at: ago(30) })])],
		tasks: [ownTask('p2', { status: 'running', agent: 'explorer', agent_kind: 'subagent', updatedAt: ago(90) })],
		peers: [peer({ tasks: ['p9'], lastActivityAt: ago(2) })],
	}));
	assert.deepEqual(strip.running.map((row) => [row.title, row.where, row.who, row.progress, row.step, row.ago, row.href]), [
		['Task a-2', 'Plan alpha', 'peer 56e2da88', '3/7 done', 'writing the strip', '2m ago', '/plan/alpha#task-a-2'],
		['Own p2', 'project', 'agent explorer', '1/4 done', '', '2h ago', '/project/apd#tasks/p2'],
	]);
});

test('the time is the latest of the task\'s last change, its move into running and its peer\'s last activity', () => {
	const row = (fields: Partial<ProjectMapTask>, peers: PeerSummary[] = []) => nowStrip(input({ project: project({ plans: [planRow('alpha', 0, 1)] }), map: [mapPlan('alpha', [mapTask('a-1', { status: 'running', ...fields })])], peers })).running[0];
	assert.equal(row({ updatedAt: ago(5), at: ago(50) })?.ago, '5m ago');
	assert.equal(row({ at: ago(50) })?.ago, '50m ago');
	assert.equal(row({ agent: PEER_SESSION, agentKind: 'peer', updatedAt: ago(40) }, [peer({ lastActivityAt: ago(1) })])?.ago, '1m ago');
	assert.equal(row({})?.ago, '', 'no time on record says nothing');
	assert.equal(row({ agentKind: 'main' })?.who, 'main session');
	assert.equal(row({})?.who, 'nobody named');
});

test("a sub plan's running task shows the sub plan's own progress from the map", () => {
	const strip = nowStrip(input({
		project: project({ plans: [planRow('alpha', 0, 2)] }),
		map: [mapPlan('alpha', [mapTask('a-1')]), mapPlan('alpha-sub', [mapTask('s-1', { status: 'done' }), mapTask('s-2', { status: 'running' }), mapTask('s-3')], { parent: 'alpha', more: 2 })],
	}));
	assert.deepEqual(strip.running.map((row) => [row.where, row.progress]), [['Plan alpha-sub', '1/5 done']]);
});

test('a working peer with no running task listed is a row of its own; a peer whose task is listed, or that is not working, is not', () => {
	const strip = nowStrip(input({
		project: project({ plans: [planRow('alpha', 0, 1)] }),
		map: [mapPlan('alpha', [mapTask('a-1', { status: 'running', agent: PEER_SESSION, agentKind: 'peer' })])],
		peers: [peer(), peer({ short: 'aaaa0001', sessions: ['aaaa0001-0000-4000-8000-000000000000'], tasks: ['apd-x', 'apd-y'], lastActivityAt: ago(3) }), peer({ short: 'aaaa0002', sessions: [], state: 'done' }), peer({ short: 'aaaa0003', sessions: [], state: 'waiting' })],
	}));
	assert.deepEqual(strip.running.map((row) => [row.title, row.who, row.ago, row.href]), [
		['Task a-1', 'peer 56e2da88', '', '/plan/alpha#task-a-1'],
		['apd-x, apd-y', 'peer aaaa0001', '3m ago', '#chats/aaaa0001'],
	]);
});

test('what waits on the user: the cards in Pending review (the project\'s, then each plan\'s), each a link, and the tasks waiting on them', () => {
	const strip = nowStrip(input({
		pending: [card('c1'), card('c2', { status: 'pickup' })],
		planInboxes: [inbox('alpha', [card('c3', { kind: 'review' })])],
		map: [mapPlan('alpha', [mapTask('a-1', { status: 'waiting-user' })])],
		tasks: [ownTask('p1', { status: 'waiting-user' })],
	}));
	assert.deepEqual(strip.waiting.cards.map((row) => [row.title, row.where, row.href]), [['Card c1', 'project', '#review/c1'], ['Card c3', 'Plan alpha', '#review/c3']]);
	assert.equal(strip.waiting.text, '2 cards and 2 tasks wait on you');
	assert.equal(strip.running.length, 0);
	assert.equal(strip.runningText, 'Nothing runs now.');
});

test('empty, it says nothing runs and nothing waits; at most 5 cards are listed, the rest counted', () => {
	const empty = nowStrip(input());
	assert.deepEqual([empty.runningText, empty.waiting.text, empty.running, empty.waiting.cards, empty.waiting.more], ['Nothing runs now.', 'Nothing waits on you.', [], [], 0]);
	const many = nowStrip(input({ pending: ['1', '2', '3', '4', '5', '6', '7'].map((id) => card(`c${id}`)) }));
	assert.deepEqual([many.waiting.cards.length, many.waiting.more, many.waiting.text], [5, 2, '7 cards wait on you']);
	const one = nowStrip(input({ pending: [card('c1')], project: project({ plans: [planRow('alpha', 0, 1)] }), map: [mapPlan('alpha', [mapTask('a-1', { status: 'running' })])] }));
	assert.deepEqual([one.runningText, one.waiting.text], ['1 task runs now.', '1 card waits on you']);
});
