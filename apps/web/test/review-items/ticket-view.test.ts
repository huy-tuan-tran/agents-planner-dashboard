// An improvement ticket in Review: Approve and Reject in place of Move to pickup, Complete and Discard (apps/web/ui/review/review-view.ts).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { REJECT_CONFIRM_TEXT, approveConfirmText, approveNotice, canComplete, canDecideTicket, ticketTaskContext, isTicket, kindLabel, kindStatus, matchesKindFilter, showKindFilter, isSummary, ticketPageBase, ticketProjectLink, ticketTaskIds, ticketTaskLinks } from '../../ui/review/review-view.ts';

test('a ticket shows the Ticket label and its task ids; any other item keeps its kind and has none', () => {
	const ticket = { kind: 'ticket' as const, improves: ['imp-1', 'imp-2'] };
	assert.deepEqual([isTicket(ticket), kindLabel(ticket), ticketTaskIds(ticket)], [true, 'Ticket', ['imp-1', 'imp-2']]);
	assert.deepEqual([isTicket({ kind: 'review' }), kindLabel({ kind: 'review' }), ticketTaskIds({ kind: 'review', improves: ['x'] })], [false, 'review', []]);
});

test("a ticket's tasks open the project's Tasks tab: a hash on the project page, the project's path from its plans, plain text for a plan in no project", () => {
	const plans = [{ id: 'a', project: 'apd' }, { id: 'loose' }];
	assert.equal(ticketPageBase(true, plans, 'a'), '');
	assert.equal(ticketPageBase(false, plans, 'a'), '/project/apd');
	assert.equal(ticketPageBase(false, plans, 'loose'), null);
	assert.equal(ticketPageBase(false, plans, 'gone'), null);
	assert.deepEqual(ticketTaskLinks(['imp-1'], ''), [{ id: 'imp-1', href: '#tasks/imp-1' }]);
	assert.deepEqual(ticketTaskLinks(['imp-1', 'b c'], '/project/apd'), [{ id: 'imp-1', href: '/project/apd#tasks/imp-1' }, { id: 'b c', href: '/project/apd#tasks/b%20c' }]);
	assert.deepEqual(ticketTaskLinks(['imp-1'], null), [{ id: 'imp-1', href: null }]);
	assert.deepEqual(ticketProjectLink('/project/apd', [{ id: 'apd', title: 'Agent planner' }]), { href: '/project/apd', text: 'Project: Agent planner' });
	assert.equal(ticketProjectLink('', []), null, 'on the project page itself');
	assert.equal(ticketProjectLink(null, []), null);
});

test('Complete is never offered on a ticket, and not on an item the user already completed', () => {
	assert.equal(canComplete({ kind: 'ticket' }), false);
	assert.equal(canComplete({ kind: 'review' }), true);
	assert.equal(canComplete({ kind: 'review', outcome: 'user-complete' }), false);
});

test('the confirm texts and the notice line', () => {
	assert.equal(approveConfirmText(['imp-1', 'imp-2']), "Approve? The project's main session is told to execute imp-1, imp-2.");
	assert.equal(REJECT_CONFIRM_TEXT, 'Reject? The improvement tasks are dropped.');
	assert.match(approveNotice(true), /^Approved\. The main session was messaged/);
	assert.match(approveNotice(false, 'no main session is registered'), /could not be messaged \(no main session is registered\)/);
});

test('Approve and Reject are offered only on a ticket still in Pending review', () => {
	assert.equal(canDecideTicket({ kind: 'ticket', status: 'pending' }), true);
	assert.equal(canDecideTicket({ kind: 'ticket', status: 'pickup' }), false);
	assert.equal(canDecideTicket({ kind: 'ticket', status: 'done' }), false);
	assert.equal(canDecideTicket({ kind: 'review', status: 'pending' }), false);
});

test("a ticket's task context: title, status, cause, source and rule from the project's rows; only the link for an id with no row", () => {
	const tasks = [{ id: 'imp-1', title: 'Tighten hook', status: 'waiting-user', improvement: { cause: 'Repeats X', source: 'plan-a:v1', rule: 'R3' } }, { id: 'other', status: 'done' }];
	const [known, unknown] = ticketTaskContext(['imp-1', 'imp-9'], tasks, '');
	assert.deepEqual(known, { id: 'imp-1', href: '#tasks/imp-1', known: true, title: 'Tighten hook', status: 'waiting-user', statusText: '', cause: 'Repeats X', source: 'plan-a:v1', rule: 'R3' });
	assert.deepEqual(unknown, { id: 'imp-9', href: '#tasks/imp-9', known: false, title: '', status: '', statusText: '', cause: '', source: '', rule: '' });
	const decided = ticketTaskContext(['imp-1', 'imp-2'], [{ id: 'imp-1', status: 'waiting-user', improvementState: 'approved' }, { id: 'imp-2', status: 'waiting-user', improvementState: 'rejected' }], '');
	assert.deepEqual(decided.map((entry) => [entry.status, entry.statusText]), [['pending', 'Approved'], ['draft', 'Rejected']], 'the ticket decides how an improvement task shows');
	assert.deepEqual(ticketTaskContext(['imp-1'], [], '/project/apd').map((entry) => [entry.href, entry.known]), [['/project/apd#tasks/imp-1', false]]);
});

test('Open to decide links the sidebar to the detail page, and both pages share the decision helper, as text only', () => {
	const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui');
	const sidebar = readFileSync(path.join(dir, 'review', 'Pending.svelte'), 'utf8');
	assert.match(sidebar, /'Open to decide'/);
	assert.match(sidebar, /ticket-decision\.ts/);
	const detail = readFileSync(path.join(dir, 'detail', 'TicketDecision.svelte'), 'utf8');
	assert.match(detail, /ticket-decision\.ts/);
	assert.doesNotMatch(detail, /\{@html/);
	assert.doesNotMatch(readFileSync(path.join(dir, 'detail', 'DetailPanel.svelte'), 'utf8'), /\{@html/);
});

test('Pending.svelte wires Approve and Reject for a ticket, as text only', () => {
	const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui', 'review', 'Pending.svelte'), 'utf8');
	assert.match(source, />Approve<\/button>/);
	assert.match(source, />Reject<\/button>/);
	assert.doesNotMatch(source, /\{@html/);
});

test('a ticket decided in chat says so in the archived list, with the user\'s words, and never reads as archived without an answer', async () => {
	const { chatDecision } = await import('../../ui/review/item-outcomes.ts');
	const { CHAT_APPROVED_OUTCOME, CHAT_REJECTED_OUTCOME } = await import('@agent-planner/core/domain/improvement-state.ts');
	assert.deepEqual(chatDecision({ kind: 'ticket', outcome: CHAT_APPROVED_OUTCOME, reason: 'approve imp-8' }), { tag: 'approved in chat', note: 'Approved by you in chat: "approve imp-8".' });
	assert.equal(chatDecision({ kind: 'ticket', outcome: CHAT_REJECTED_OUTCOME, reason: '' })?.tag, 'rejected in chat');
	assert.equal(chatDecision({ kind: 'ticket', outcome: 'discarded', reason: '' }), null);
	assert.equal(chatDecision({ kind: 'review', outcome: CHAT_APPROVED_OUTCOME, reason: 'x' }), null, 'only a ticket');
});

test('a card the user answered in chat says so in the archived list with their words, whatever its kind', async () => {
	const { chatDecision } = await import('../../ui/review/item-outcomes.ts');
	const { ANSWERED_IN_CHAT_OUTCOME } = await import('@agent-planner/core/domain/user-said.ts');
	assert.deepEqual(chatDecision({ kind: 'question', outcome: ANSWERED_IN_CHAT_OUTCOME, reason: 'ship it behind a flag' }), { tag: 'answered in chat', note: 'Answered by you in chat: "ship it behind a flag".' });
	assert.equal(chatDecision({ kind: 'review', outcome: ANSWERED_IN_CHAT_OUTCOME, reason: 'looks good to me' })?.tag, 'answered in chat');
	assert.equal(chatDecision({ kind: 'question', outcome: 'withdrawn', reason: 'dup' }), null, 'withdrawn stays its own tag');
});

test('a session summary has its own Summary tag and colour, its own filter, and a Complete of its own', () => {
	const summary = { kind: 'summary' as const };
	assert.deepEqual([isSummary(summary), kindLabel(summary), kindStatus(summary)], [true, 'Summary', 'summary']);
	assert.deepEqual([kindStatus({ kind: 'review' }), kindStatus({ kind: 'question' })], ['running', 'waiting-user']);
	assert.equal(canComplete(summary), true, 'Mark read is offered');
	const items = [{ kind: 'review' as const }, summary, { kind: 'question' as const }];
	assert.deepEqual(items.filter((item) => matchesKindFilter(item, 'summary')), [summary]);
	assert.equal(items.filter((item) => matchesKindFilter(item, 'all')).length, 3);
	assert.deepEqual([showKindFilter(items), showKindFilter([{ kind: 'review' }])], [true, false]);
});
