// The detail page's one action bar (apps/web/ui/detail/detail-actions.ts): which buttons each kind shows and the one order they share.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';
import { type ActionInput, type ListFooterInput, askListActions, detailActions, listFooter, placementOf, slotClass } from '../../ui/detail/detail-actions.ts';

const base: ActionInput = { kind: 'review', closable: true, decidable: false, completing: false, askLive: false, transformRequested: false, askPending: false };
const ask = (over: Partial<ActionInput> = {}): ActionInput => ({ ...base, kind: 'ask', askLive: true, askPending: true, ...over });
const ids = (input: ActionInput) => detailActions(input).map((action) => `${action.slot}:${action.id}`);

test('a question or a review has Mark complete as its one primary', () => {
	assert.deepEqual(ids({ ...base, kind: 'question' }), ['primary:mark-complete']);
	assert.deepEqual(ids(base), ['primary:mark-complete']);
	assert.deepEqual(ids({ ...base, closable: false }), [], 'an archived or completed card has no action');
});

test('a ticket has Reject then Approve, only while it waits for the user', () => {
	assert.deepEqual(ids({ ...base, kind: 'ticket', closable: false, decidable: true }), ['secondary:reject', 'primary:approve']);
	assert.deepEqual(ids({ ...base, kind: 'ticket', closable: false }), []);
});

test('a summary keeps one line: Status then Complete session, nothing else (no Discard, no Mark read)', () => {
	assert.deepEqual(ids({ ...base, kind: 'summary' }), ['secondary:status', 'primary:complete-session']);
	assert.deepEqual(ids({ ...base, kind: 'summary', completing: true }), [], 'once Complete session is pressed the row says it is completing');
});

test('an open ask: Delete apart first, then Mark complete and Mark ready, Turn into a task the one primary', () => {
	assert.deepEqual(ids(ask()), ['danger:delete', 'secondary:mark-complete', 'secondary:mark-ready', 'primary:turn-into-task']);
	assert.deepEqual(ids(ask({ askStatus: 'open' })), ids(ask()));
});

test('a ready ask swaps Mark ready for Reopen and keeps the same places', () => {
	assert.deepEqual(ids(ask({ askStatus: 'ready' })), ['danger:delete', 'secondary:mark-complete', 'secondary:reopen', 'primary:turn-into-task']);
});

test('a parked idea cannot become a task: Mark complete is its primary, Delete stays apart', () => {
	assert.deepEqual(ids(ask({ askStatus: 'idea' })), ['danger:delete', 'primary:mark-complete']);
});

test('a delete requested by the Brainstorm session: Keep, then Confirm delete as the primary, and nothing else', () => {
	assert.deepEqual(ids(ask({ askStatus: 'delete-requested' })), ['secondary:keep', 'primary:confirm-delete']);
});

test('an ask waiting in pickup for a Turn into a task has no Delete and no Turn into a task; Mark complete is its primary', () => {
	assert.deepEqual(ids(ask({ askPending: false, transformRequested: true })), ['primary:mark-complete']);
});

test('every kind uses the same left-to-right order: danger, secondary, primary, one primary at most', () => {
	const rank = { danger: 0, secondary: 1, primary: 2 } as const;
	const inputs: ActionInput[] = [base, { ...base, kind: 'question' }, { ...base, kind: 'ticket', closable: false, decidable: true }, { ...base, kind: 'summary' }, ask(), ask({ askStatus: 'ready' }), ask({ askStatus: 'idea' }), ask({ askStatus: 'delete-requested' })];
	for (const input of inputs) {
		const plan = detailActions(input);
		const slots = plan.map((action) => rank[action.slot]);
		assert.deepEqual(slots, [...slots].sort(), `${input.kind} ${input.askStatus ?? ''} is ordered`);
		assert.ok(plan.filter((action) => action.slot === 'primary').length <= 1, 'one primary at most');
		assert.ok(plan.filter((action) => action.slot === 'danger').length <= 1, 'one destructive action at most');
		assert.ok(!plan.some((action) => action.slot === 'danger') || plan[0]?.slot === 'danger', 'the destructive action comes first, apart from the rest');
		if (plan.length) assert.equal(plan[plan.length - 1]?.slot, 'primary', 'the primary is last, on the right');
	}
});

test('placementOf gives each button its CSS order after Comment (0), and null for a button the card does not show', () => {
	const plan = detailActions(ask());
	assert.deepEqual(placementOf(plan, 'delete'), { order: 1, slot: 'danger' });
	assert.deepEqual(placementOf(plan, 'turn-into-task'), { order: 4, slot: 'primary' });
	assert.equal(placementOf(plan, 'approve'), null);
	assert.equal(placementOf(plan, 'reopen'), null, 'an open ask shows Mark ready, not Reopen');
});

test('slot classes: the primary is the blue button, Delete is quiet red text, the rest are plain buttons', () => {
	assert.match(slotClass('primary'), /comment-send/);
	assert.match(slotClass('danger'), /slot-danger/);
	assert.match(slotClass('secondary'), /comment-open/);
});

test('the bar draws Comment first and each control takes its place from the plan, with no card-specific button of its own', () => {
	const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui');
	const panel = readFileSync(path.join(dir, 'detail', 'DetailPanel.svelte'), 'utf8');
	assert.match(panel, /<CardFooter bar>/);
	assert.ok(panel.indexOf('<CommentButton') < panel.indexOf('<CloseControl'), 'Comment is the left slot of the bar');
	for (const control of ['CloseControl', 'TicketDecision', 'AskDeleteControls', 'TransformAskButton']) assert.match(panel, new RegExp(`<${control}[^>]*\\{plan\\}`), `${control} gets the plan`);
	assert.ok(!panel.includes('transformAction'), 'Turn into a task is no longer passed into the comment row');
});

const row: ListFooterInput = { kind: 'review', status: 'pending', improvementOn: true, canComplete: true };
const footer = (over: Partial<ListFooterInput> = {}) => {
	const { link, actions } = listFooter({ ...row, ...over });
	return { link, buttons: actions.map((action) => `${action.slot}:${action.id}`) };
};

test('the review list footer: one quiet link left, then the secondary buttons, the one primary rightmost (the summary card is the model)', () => {
	assert.deepEqual(footer({ kind: 'ticket' }), { link: 'open-to-decide', buttons: ['secondary:reject', 'primary:approve'] });
	assert.deepEqual(footer({ kind: 'question' }), { link: 'to-pickup', buttons: ['secondary:discard', 'primary:mark-complete'] });
	assert.deepEqual(footer(), { link: 'to-pickup', buttons: ['secondary:discard', 'primary:mark-complete'] });
	assert.deepEqual(footer({ kind: 'summary' }), { link: null, buttons: ['secondary:status', 'primary:complete-session'] });
});

test('the list row keeps one line: Move to Brainstorm is no list button, it is a secondary of the detail bar before the primary', () => {
	assert.ok(!listFooter(row).actions.some((action) => action.id === 'to-brainstorm'));
	assert.deepEqual(ids({ ...base, kind: 'question', canMoveToBrainstorm: true }), ['secondary:to-brainstorm', 'primary:mark-complete']);
	assert.deepEqual(ids({ ...base, canMoveToBrainstorm: true }), ['secondary:to-brainstorm', 'primary:mark-complete']);
	assert.deepEqual(ids({ ...base, kind: 'ticket', closable: false, decidable: true, canMoveToBrainstorm: true }), ['secondary:reject', 'primary:approve'], 'only a question or review can move');
});

test('a ticket with the improvement add-on off keeps only the Open link; picked up and archived rows keep Move back to review on the left', () => {
	assert.deepEqual(footer({ kind: 'ticket', improvementOn: false }), { link: 'open', buttons: [] });
	assert.deepEqual(footer({ status: 'pickup' }), { link: 'move-back-to-review', buttons: ['primary:mark-complete'] });
	assert.deepEqual(footer({ status: 'pickup', canComplete: false }), { link: 'move-back-to-review', buttons: [] });
	assert.deepEqual(footer({ status: 'done' }), { link: 'move-back-to-review', buttons: [] });
});

test('an ask row of the list: Delete then Turn into a task (no Mark complete, no Mark ready)', () => {
	assert.deepEqual(askListActions({ status: 'pending' }).map((action) => `${action.slot}:${action.id}`), ['danger:delete', 'primary:turn-into-task'], 'Mark ready stays on the detail page: the row keeps one line');
	assert.deepEqual(askListActions({ status: 'pending', askStatus: 'ready' }).map((action) => action.id), ['delete', 'turn-into-task']);
	assert.deepEqual(askListActions({ status: 'pending', askStatus: 'delete-requested' }).map((action) => action.id), ['keep', 'confirm-delete']);
});
