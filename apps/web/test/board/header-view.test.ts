// The plan header's decisions (apps/web/ui/header/header-view.ts): the live indicator, the update check, the headline and progress, the
// attention banner, the comment bar's jump, and everything the plan bar says (status, parent, main session, buttons, other plans).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { formatClock } from '../../ui/lib/format.ts';
import type { InboxItem, MainSessionInfo, PlanSummary, StatePayload } from '../../ui/lib/types.ts';
import { HEADER_BEFORE_SNAPSHOT, attentionView, buildCheck, commentJump, headerView, openCommentCount, otherPlanLinks, planBarView, planLiveIndicator, reviewChipView, sessionButtons, sessionReplyText } from '../../ui/header/header-view.ts';

const main = (fields: Partial<MainSessionInfo> = {}): MainSessionInfo => ({ state: 'alive', sessionShort: '0123abcd', lastActivityAt: null, owned: true, ...fields });

const plan = (id: string, fields: Partial<PlanSummary> = {}): PlanSummary => ({
	id,
	title: `Title of ${id}`,
	status: 'active',
	tasks: { total: 0, done: 0, draft: 0 },
	toReview: 0,
	openComments: 0,
	main: main(),
	...fields,
});

const item = (id: string, kind: string, status = 'pending') => ({ id, kind, status }) as unknown as InboxItem;

test('the live dot is ok under 10 s, stale under 30 s, down after; before any snapshot and while disconnected it is down', () => {
	const at = 1_000_000;
	const read = (age: number, over: Partial<Parameters<typeof planLiveIndicator>[0]> = {}) => planLiveIndicator({ sseConnected: true, lastReceivedAt: at, transport: 'websocket', now: at + age, ...over });
	assert.deepEqual(read(0), { state: 'ok', text: 'updated just now' });
	assert.equal(read(9_999).state, 'ok');
	assert.equal(read(10_000).state, 'stale');
	assert.equal(read(29_999).state, 'stale');
	assert.deepEqual(read(30_000), { state: 'down', text: 'updated 30s ago' });
	assert.deepEqual(read(5_000, { sseConnected: false }), { state: 'down', text: 'disconnected, last update 5s ago' });
	assert.deepEqual(read(0, { lastReceivedAt: 0 }), { state: 'down', text: 'waiting for first update' });
});

test('the indicator names a transport only when it is not the usual WebSocket', () => {
	const read = (transport: '' | 'websocket' | 'sse') => planLiveIndicator({ sseConnected: true, lastReceivedAt: 1000, transport, now: 1000 }).text;
	assert.equal(read('websocket'), 'updated just now');
	assert.equal(read('sse'), 'updated just now (sse)');
	assert.equal(read(''), 'updated just now');
});

test('the update banner needs a build to differ from the one the page loaded with; a snapshot with no build changes nothing', () => {
	assert.deepEqual(buildCheck(null, 'b1'), { loaded: 'b1', stale: false });
	assert.deepEqual(buildCheck('b1', 'b1'), { loaded: 'b1', stale: false });
	assert.deepEqual(buildCheck('b1', 'b2'), { loaded: 'b1', stale: true });
	assert.deepEqual(buildCheck('b1', undefined), { loaded: 'b1', stale: false });
	assert.deepEqual(buildCheck(null, ''), { loaded: null, stale: false });
});

test('before a snapshot the header says it is connecting; after, the phase, headline and progress of the planned (not draft) tasks', () => {
	assert.equal(headerView(null), HEADER_BEFORE_SNAPSHOT);
	assert.deepEqual(headerView({}), { phase: 'Phase unknown', headline: 'No headline yet.', percent: 0, progressLabel: '0 / 0 tasks done', nextAction: '' });
	const tasks = [{ status: 'done' }, { status: 'done' }, { status: 'running' }, { status: 'draft' }, { status: 'draft' }, { status: 'ready' }] as NonNullable<StatePayload['tasks']>;
	assert.deepEqual(headerView({ meta: { phase: 'Phase 2', headline: 'Wiring', nextAction: 'Review the board' }, tasks }), { phase: 'Phase 2', headline: 'Wiring', percent: 50, progressLabel: '2 / 4 tasks done', nextAction: 'Review the board' });
	assert.equal(headerView({ tasks: [{ status: 'done' }, { status: 'running' }, { status: 'ready' }] as NonNullable<StatePayload['tasks']> }).percent, 33, 'rounded');
});

test('the Next row is empty (so hidden) unless the meta has a next action', () => {
	assert.equal(headerView({ meta: { nextAction: '' } }).nextAction, '');
	assert.equal(headerView({ meta: {} }).nextAction, '');
	assert.equal(headerView({ meta: { nextAction: 'Do it' } }).nextAction, 'Do it');
});

test('the attention banner counts what waits by kind, opens the first item, and is silent at zero', () => {
	assert.deepEqual(attentionView(null), { waiting: null, text: '', firstId: '', openLabel: 'Open review' });
	assert.deepEqual(attentionView({ pending: [] }), { waiting: false, text: '', firstId: '', openLabel: 'Open review' });
	assert.deepEqual(attentionView({ pending: [item('a', 'question', 'pickup'), item('b', 'review', 'done')] }), { waiting: false, text: '', firstId: '', openLabel: 'Open review' });
	assert.deepEqual(attentionView({ pending: [item('q1', 'question')] }), { waiting: true, text: '1 question waiting for your review', firstId: 'q1', openLabel: 'Open it' });
	assert.deepEqual(attentionView({ pending: [item('q1', 'question'), item('q2', 'question'), item('r1', 'review'), item('c1', 'comments'), item('c2', 'comments'), item('x', 'review', 'pickup')] }), {
		waiting: true,
		text: '2 questions and 1 review and 2 comment batches waiting for your review',
		firstId: 'q1',
		openLabel: 'Open review',
	});
});

test('the Review chip counts the items to review and says where it goes', () => {
	assert.deepEqual(reviewChipView(0), { text: 'Review', title: 'Scroll to Review' });
	assert.deepEqual(reviewChipView(1), { text: 'Review (1)', title: '1 item waits for your review: scroll to Review' });
	assert.equal(reviewChipView(3).title, '3 items wait for your review: scroll to Review');
});

test('the comment badge counts open comments; it jumps to the detail page of a doc or a review item, and to a tab for the rest', () => {
	assert.equal(openCommentCount(null), 0);
	assert.equal(openCommentCount({ comments: [{ status: 'open' }, { status: 'resolved' }, { status: 'open' }] as StatePayload['comments'] }), 2);
	assert.deepEqual(commentJump('pending:20260101-question-a'), { kind: 'detail', type: 'review', id: '20260101-question-a' });
	assert.deepEqual(commentJump('notes.md'), { kind: 'detail', type: 'docs', id: 'notes.md' });
	assert.deepEqual(commentJump('global:shared.md'), { kind: 'detail', type: 'docs', id: 'global:shared.md' });
	assert.deepEqual(commentJump('plan:L3'), { kind: 'tab', doc: 'plan:L3' });
	assert.deepEqual(commentJump('state:tasks:1-1'), { kind: 'tab', doc: 'state:tasks:1-1' });
	assert.deepEqual(commentJump('state:findings:0'), { kind: 'tab', doc: 'state:findings:0' });
});

test('the session buttons: Stop for a session the dashboard owns, none for one you run, Start (and Resume when one is known) otherwise', () => {
	assert.deepEqual(sessionButtons({ state: 'alive', owned: true }).map((button) => button.label), ['Stop session']);
	assert.deepEqual(sessionButtons({ state: 'alive', owned: false }), []);
	assert.deepEqual(sessionButtons({ state: 'none' }).map((button) => button.label), ['Start Claude session']);
	for (const state of ['stale', 'unknown'] as const) assert.deepEqual(sessionButtons({ state }).map((button) => button.label), ['Start Claude session', 'Resume']);
	const resume = sessionButtons({ state: 'stale' })[1];
	assert.deepEqual([resume?.path, resume?.body], ['/api/session/start', { resume: true }]);
	assert.equal(sessionButtons({ state: 'alive', owned: true })[0]?.path, '/api/session/stop');
});

test('before the plan list arrives the plan bar draws nothing; with it, an unknown plan still offers a session', () => {
	const before = planBarView([], 'demo');
	assert.equal(before.title, null);
	assert.deepEqual(before.statusActions, []);
	assert.equal(before.sessionButtons, null);
	assert.equal(before.showCopyAttach, false);
	assert.deepEqual(before.mainChip, { state: 'none', text: 'No main session registered' });
	const unknown = planBarView([plan('other')], 'demo');
	assert.equal(unknown.title, null);
	assert.deepEqual(unknown.statusActions, []);
	assert.deepEqual(unknown.sessionButtons?.map((button) => button.label), ['Start Claude session']);
	assert.equal(unknown.showCopyAttach, true);
});

test('the status chip and buttons follow the plan status: active is unmarked, draft and done wear a chip and move on', () => {
	const view = (status: PlanSummary['status']) => planBarView([plan('demo', { status })], 'demo');
	assert.equal(view('active').statusChip.hidden, true);
	assert.deepEqual(view('active').statusActions.map((action) => [action.target, action.label]), [['draft', 'Make draft'], ['done', 'Mark plan done']]);
	assert.deepEqual(view('draft').statusChip, { hidden: false, text: 'Draft plan', done: false });
	assert.deepEqual(view('draft').statusActions.map((action) => action.label), ['Activate plan', 'Mark plan done']);
	assert.deepEqual(view('done').statusChip, { hidden: false, text: 'Done plan', done: true });
	assert.deepEqual(view('done').statusActions.map((action) => [action.target, action.label]), [['active', 'Reopen plan']]);
	assert.equal(view('active').title, 'Title of demo - Dashboard');
});

test('the main-session chip says alive, no activity (with the time when known) or not registered', () => {
	const chip = (fields: Partial<MainSessionInfo> | null) => planBarView([plan('demo', fields ? { main: main(fields) } : { main: { state: 'none' } as MainSessionInfo })], 'demo').mainChip;
	assert.deepEqual(chip({}), { state: 'alive', text: 'Main session 0123abcd: alive' });
	assert.deepEqual(chip({ state: 'stale' }), { state: 'stale', text: 'Main session 0123abcd: no activity' });
	const at = '2026-03-04T10:15:00.000Z';
	assert.deepEqual(chip({ state: 'unknown', lastActivityAt: at }), { state: 'unknown', text: `Main session 0123abcd: no activity since ${formatClock(at)}` });
	assert.deepEqual(chip(null), { state: 'none', text: 'No main session registered' });
});

test('a sub plan links back to its parent task, shows its parent as the main session and leaves start, stop and attach to the root plan', () => {
	const plans = [plan('root', { title: 'Root plan' }), plan('child', { parent: 'root', parentTask: '2-1', main: { state: 'none' } as MainSessionInfo })];
	const child = planBarView(plans, 'child');
	assert.deepEqual(child.parentLink, { href: '/plan/root', text: '← Root plan, task 2-1' });
	assert.equal(child.mainChip.text, 'No main session registered for Root plan');
	assert.equal(child.sessionButtons, null);
	assert.equal(child.showCopyAttach, false);
	assert.equal(planBarView([plan('root', { title: 'Root plan' }), plan('child', { parent: 'root', parentTask: '2-1' })], 'child').mainChip.text, "Main session 0123abcd: alive (Root plan's)");
	assert.equal(planBarView(plans, 'root').parentLink, null);
	assert.equal(planBarView([plan('child', { parent: 'gone', parentTask: '1' })], 'child').parentLink?.text, '← gone, task 1', 'a parent that is not listed shows its id');
});

test('the copy-attach button is for a plan of its own with no session running', () => {
	const copy = (state: MainSessionInfo['state']) => planBarView([plan('demo', { main: main({ state }) })], 'demo').showCopyAttach;
	assert.equal(copy('alive'), false);
	for (const state of ['none', 'stale', 'unknown'] as const) assert.equal(copy(state), true, state);
});

test('the other plans list those that wait for you, with their parent, and never this plan', () => {
	const plans = [plan('demo', { toReview: 4 }), plan('quiet'), plan('a', { title: 'Alpha', toReview: 2 }), plan('b', { title: 'Beta', openComments: 1 }), plan('c', { title: 'Gamma', toReview: 1, openComments: 3 }), plan('kid', { title: 'Kid', parent: 'a', openComments: 2 }), plan('orphan', { title: 'Orphan', parent: 'missing', toReview: 1 })];
	assert.deepEqual(
		otherPlanLinks(plans, 'demo').map((link) => [link.href, link.text]),
		[
			['/plan/a', 'Alpha: 2 to review'],
			['/plan/b', 'Beta: 1 open comment'],
			['/plan/c', 'Gamma: 1 to review, 3 open comments'],
			['/plan/kid', 'Alpha › Kid: 2 open comments'],
			['/plan/orphan', 'missing › Orphan: 1 to review'],
		],
	);
	assert.deepEqual(planBarView(plans, 'demo').otherPlans, otherPlanLinks(plans, 'demo'));
});

test('the other plans of the same project come first and are marked; a plan in no project marks none', () => {
	const plans = [plan('demo', { project: 'apd' }), plan('x', { title: 'X', toReview: 1 }), plan('y', { title: 'Y', project: 'apd', toReview: 1 }), plan('z', { title: 'Z', project: 'other', openComments: 1 }), plan('w', { title: 'W', project: 'apd', openComments: 1 })];
	assert.deepEqual(otherPlanLinks(plans, 'demo').map((link) => [link.id, link.sameProject]), [['y', true], ['w', true], ['x', false], ['z', false]]);
	const loose = [plan('demo'), plan('x', { toReview: 1, project: 'apd' }), plan('q', { toReview: 1 })];
	assert.deepEqual(otherPlanLinks(loose, 'demo').map((link) => [link.id, link.sameProject]), [['x', false], ['q', false]], 'no project: the list keeps its order, nothing is marked');
});

test('chat sessions: Stop for a running one, Start chat session (and Resume in chat when one is known) only where the engine is on', () => {
	assert.deepEqual(sessionButtons({ state: 'alive', owned: false, chatState: 'working' }).map((button) => [button.label, button.path, button.body]), [['Stop chat session', '/api/chat/control', { action: 'stop' }]]);
	assert.deepEqual(sessionButtons({ state: 'alive', chatState: 'waiting' }).map((button) => button.label), ['Stop chat session']);
	assert.deepEqual(sessionButtons({ state: 'none' }, true).map((button) => [button.label, button.body]), [['Start Claude session', {}], ['Start chat session', { mode: 'new' }]]);
	assert.deepEqual(sessionButtons({ state: 'stale', chatState: 'stopped' }, true).map((button) => button.label), ['Start Claude session', 'Resume', 'Start chat session', 'Resume in chat']);
	assert.deepEqual(sessionButtons({ state: 'stale', chatState: 'stopped' }).map((button) => button.label), ['Start Claude session', 'Resume'], 'the engine off: no chat buttons');
	const [stop] = sessionButtons({ state: 'alive', chatState: 'idle' });
	const [, start] = sessionButtons({ state: 'none' }, true);
	assert.ok(stop && start);
	assert.equal(sessionReplyText(stop, true, 200, { resumeCommand: 'claude --resume 0123' }), 'Stopped. Continue in a terminal: claude --resume 0123');
	assert.equal(sessionReplyText(start, true, 200, { session: '0123abcd' }), 'Chat session 0123abcd started.');
	assert.equal(sessionReplyText(start, false, 409, { error: 'over the cap' }), 'over the cap');
	assert.equal(sessionReplyText(start, false, 500, {}), 'request failed (500)');
});

test('a chat session shows its state on the main chip, its colour key, no attach command, and only the root plan offers start and stop', () => {
	const chatPlan = (fields: Partial<MainSessionInfo>) => planBarView([plan('demo', { main: main({ owned: false, ...fields }) })], 'demo', { chatAvailable: true });
	assert.deepEqual(chatPlan({ chatState: 'waiting' }).mainChip, { state: 'alive', text: 'Chat session 0123abcd: waiting on you', chat: 'waiting' });
	assert.equal(chatPlan({ state: 'stale', chatState: 'taken-over' }).mainChip.text, 'Chat session 0123abcd: taken over by a terminal');
	assert.equal(chatPlan({ state: 'stale', chatState: 'crashed' }).showCopyAttach, false);
	assert.deepEqual(chatPlan({ chatState: 'idle' }).sessionButtons?.map((button) => button.label), ['Stop chat session']);
	const plans = [plan('root', { title: 'Root plan', main: main({ chatState: 'working' }) }), plan('child', { parent: 'root', parentTask: '1', main: main({ chatState: 'working' }) })];
	assert.equal(planBarView(plans, 'child', { chatAvailable: true }).mainChip.text, "Chat session 0123abcd: working (Root plan's)");
	assert.equal(planBarView(plans, 'child', { chatAvailable: true }).sessionButtons, null);
});

test('another root plan whose chat session waits on you is listed; this page\'s own chat (or its root plan\'s) is not', () => {
	const waiting = main({ chatState: 'waiting' });
	const plans = [plan('demo'), plan('b', { title: 'Beta', main: waiting, toReview: 1 }), plan('b-sub', { title: 'Beta sub', parent: 'b', main: waiting }), plan('root', { title: 'Root', main: waiting }), plan('mine', { parent: 'root', main: waiting })];
	assert.deepEqual(otherPlanLinks(plans, 'demo').map((link) => link.text), ['Beta: chat waiting on you, 1 to review', 'Root: chat waiting on you']);
	assert.deepEqual(otherPlanLinks(plans, 'mine').map((link) => link.text), ['Beta: chat waiting on you, 1 to review'], 'viewing a sub plan: its root plan\'s chat is this page\'s own');
});
