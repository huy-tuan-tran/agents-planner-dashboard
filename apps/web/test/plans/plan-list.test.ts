// The plans page's decisions (apps/web/ui/plans/plan-list.ts): which list a plan goes in, which sub plans sit under their parent,
// each card's labels, the plan a global doc opens in, and the live indicator.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { formatClock } from '../../ui/lib/format.ts';
import type { GlobalDocSummary, MainSessionInfo, PlanSummary } from '../../ui/lib/types.ts';
import { globalDocCardView, globalDocHome, groupPlans, liveIndicator, planCardView, sessionLabel } from '../../ui/plans/plan-list.ts';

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

const globalDoc = (name: string, fields: Partial<GlobalDocSummary> = {}): GlobalDocSummary => ({ name, id: name, title: `Doc ${name}`, kind: 'report', format: 'md', related: [], created: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-02T10:00:00.000Z', ...fields });

const ids = (plans: PlanSummary[]) => plans.map((entry) => entry.id);

test('plans go in Active (every status but draft and done), Drafts or Done, keeping the server order', () => {
	const groups = groupPlans([plan('a'), plan('b', { status: 'draft' }), plan('c', { status: 'done' }), plan('d', { status: 'blocked' as PlanSummary['status'] }), plan('e', { status: 'draft' })]);
	assert.deepEqual(ids(groups.active.entries.map((entry) => entry.plan)), ['a', 'd']);
	assert.deepEqual(ids(groups.drafts.entries.map((entry) => entry.plan)), ['b', 'e']);
	assert.deepEqual(ids(groups.done.entries.map((entry) => entry.plan)), ['c']);
	assert.deepEqual([groups.active.count, groups.drafts.count, groups.done.count], [2, 2, 1]);
});

test('no plans: three empty lists', () => {
	const groups = groupPlans([]);
	for (const group of [groups.active, groups.drafts, groups.done]) assert.deepEqual(group, { count: 0, entries: [] });
});

test('a sub plan sits under its parent when the parent is in the same list, and counts in that list', () => {
	const groups = groupPlans([plan('root'), plan('child', { parent: 'root', parentTask: 't1' }), plan('other')]);
	assert.deepEqual(groups.active.entries.map((entry) => [entry.plan.id, ids(entry.subPlans)]), [['root', ['child']], ['other', []]]);
	assert.equal(groups.active.count, 3, 'the count chip includes the sub plan');
});

test('a sub plan whose parent is in another list is listed on its own', () => {
	const groups = groupPlans([plan('root', { status: 'done' }), plan('child', { parent: 'root', parentTask: 't1' })]);
	assert.deepEqual(groups.active.entries.map((entry) => entry.plan.id), ['child']);
	assert.deepEqual(groups.done.entries.map((entry) => [entry.plan.id, ids(entry.subPlans)]), [['root', []]]);
});

test('a sub plan whose parent is not listed at all is listed on its own', () => {
	assert.deepEqual(groupPlans([plan('child', { parent: 'gone', parentTask: 't1' })]).active.entries.map((entry) => entry.plan.id), ['child']);
});

test('the session label: alive, quiet since a time, quiet with no time, none', () => {
	assert.equal(sessionLabel(main()), 'main session 0123abcd: alive');
	const lastActivityAt = '2026-01-01T10:00:00.000Z';
	assert.equal(sessionLabel(main({ state: 'stale', lastActivityAt })), `main session 0123abcd: no activity since ${formatClock(lastActivityAt)}`);
	assert.equal(sessionLabel(main({ state: 'unknown', lastActivityAt })), `main session 0123abcd: no activity since ${formatClock(lastActivityAt)}`);
	assert.equal(sessionLabel(main({ state: 'stale' })), 'main session 0123abcd: no activity');
	assert.equal(sessionLabel(main({ state: 'none' })), 'no main session');
});

test('a card links to its plan page with the id escaped', () => {
	assert.equal(planCardView(plan('a b/c')).href, '/plan/a%20b%2Fc');
});

test('a card: status chip only for a draft or a done plan', () => {
	assert.equal(planCardView(plan('a')).statusChip, null);
	assert.equal(planCardView(plan('a', { status: 'draft' })).statusChip, 'Draft');
	assert.equal(planCardView(plan('a', { status: 'done' })).statusChip, 'Done');
});

test('a card: what needs you lists reviews and open comments, singular and plural', () => {
	assert.equal(planCardView(plan('a')).needsYou, '');
	assert.equal(planCardView(plan('a', { toReview: 2 })).needsYou, '2 to review');
	assert.equal(planCardView(plan('a', { openComments: 1 })).needsYou, '1 open comment');
	assert.equal(planCardView(plan('a', { toReview: 1, openComments: 3 })).needsYou, '1 to review, 3 open comments');
});

test('a card: progress rounds to a whole percent and says so when there are no tasks', () => {
	assert.deepEqual([planCardView(plan('a')).percentDone, planCardView(plan('a')).progress], [0, 'no tasks yet']);
	const third = planCardView(plan('a', { tasks: { total: 3, done: 1, draft: 0 } }));
	assert.deepEqual([third.percentDone, third.progress], [33, '1 / 3 tasks done']);
	assert.equal(planCardView(plan('a', { tasks: { total: 3, done: 2, draft: 0 } })).percentDone, 67);
	assert.equal(planCardView(plan('a', { tasks: { total: 2, done: 2, draft: 0 } })).percentDone, 100);
});

test('a card: draft tasks are named only when there are some', () => {
	assert.equal(planCardView(plan('a')).draftTasks, '');
	assert.equal(planCardView(plan('a', { tasks: { total: 1, done: 0, draft: 1 } })).draftTasks, '1 draft task');
	assert.equal(planCardView(plan('a', { tasks: { total: 3, done: 0, draft: 2 } })).draftTasks, '2 draft tasks');
});

test('a card: the id shows only when the title does not already say it', () => {
	assert.equal(planCardView(plan('alpha', { title: 'alpha' })).planId, '');
	assert.equal(planCardView(plan('alpha', { title: 'Alpha' })).planId, '', 'the comparison ignores case');
	assert.equal(planCardView(plan('alpha', { title: 'The alpha plan' })).planId, 'alpha');
});

test('a card: a top-level plan shows its main session, a sub plan names its parent task and leaves the session to the root', () => {
	assert.deepEqual(planCardView(plan('a')).session, { state: 'alive', label: 'main session 0123abcd: alive' });
	assert.equal(planCardView(plan('a')).subPlanOf, '');
	const child = planCardView(plan('c', { parent: 'a', parentTask: 't1' }));
	assert.equal(child.session, null);
	assert.equal(child.subPlanOf, 'sub plan of a:t1');
	assert.equal(planCardView(plan('c', { parent: 'a', parentTask: 't1', closedBy: { plan: 'a', task: 't1', at: 'x' } })).subPlanOf, 'sub plan of a:t1 (closed)');
});

test('a global doc opens in a plan it relates to, else the first plan not done, else the first plan, else nowhere', () => {
	const plans = [plan('done-one', { status: 'done' }), plan('live'), plan('other')];
	assert.equal(globalDocHome(globalDoc('d', { related: ['other', 'live'] }), plans), 'other', 'the first related plan that exists');
	assert.equal(globalDocHome(globalDoc('d', { related: ['gone', 'live'] }), plans), 'live', 'an unknown related plan is skipped');
	assert.equal(globalDocHome(globalDoc('d'), plans), 'live', 'related to every plan: the first one not done');
	assert.equal(globalDocHome(globalDoc('d'), [plan('x', { status: 'done' }), plan('y', { status: 'done' })]), 'x', 'all done: the first plan');
	assert.equal(globalDocHome(globalDoc('d'), []), undefined);
});

test('a global doc card links into the docs tab of its home plan, escaping the doc name', () => {
	const plans = [plan('live')];
	const card = globalDocCardView(globalDoc('my doc.md', { related: ['live'] }), plans);
	assert.equal(card.href, `/plan/live#docs/${encodeURIComponent('global:my doc.md')}`);
	assert.deepEqual([card.title, card.kind, card.format], ['Doc my doc.md', 'report', 'md']);
	assert.equal(card.related, 'related: live');
});

test('a global doc card says all plans when none is named, dates from created else updatedAt, and is no link without a plan', () => {
	const card = globalDocCardView(globalDoc('d', { created: '', updatedAt: '2026-01-02T10:00:00.000Z' }), []);
	assert.equal(card.related, 'all plans');
	assert.equal(card.href, null);
	assert.equal(card.date, formatClock('2026-01-02T10:00:00.000Z'));
	assert.equal(globalDocCardView(globalDoc('d'), []).date, formatClock('2026-01-01T10:00:00.000Z'));
});

test('the live indicator: connecting until the first reply, then live or not reachable', () => {
	assert.deepEqual(liveIndicator(null), { state: 'down', text: 'connecting' });
	assert.deepEqual(liveIndicator(true), { state: 'ok', text: 'live' });
	assert.deepEqual(liveIndicator(false), { state: 'down', text: 'server not reachable' });
});
