// The "Tell main session to pick up" button's decisions (apps/web/ui/review/nudge-view.ts): when it is on, what its tooltip and note say,
// which items count as waiting, how a send result reads, and when the main session's screen shows.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { InboxItem, MainSessionInfo } from '../../ui/lib/types.ts';
import { NUDGE_NOT_CONFIRMED, needsPickup, nudgeButtonView, nudgeResultText, screenToShow } from '../../ui/review/nudge-view.ts';

const NOW = Date.parse('2026-01-01T12:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const working = (lastMinutesAgo: number) => ({ at: minutesAgo(lastMinutesAgo), note: '', session: 's', trace: 'tr_1', lastActivityAt: minutesAgo(lastMinutesAgo) });
const item = (status: InboxItem['status'], entry: InboxItem['working'] = null): Pick<InboxItem, 'status' | 'working'> => ({ status, working: entry });
const main = (state: MainSessionInfo['state']): MainSessionInfo => ({ state, sessionShort: 'abcdef12', lastActivityAt: null, owned: false });
const input = (pending: Pick<InboxItem, 'status' | 'working'>[], state: MainSessionInfo['state'] = 'alive', autoNudge = false) => ({ pending, plans: [{ id: 'tera', main: main(state) }, { id: 'other', main: main('none') }], daemon: { autoNudge } });

test('an item waits for the main session in pickup with no working mark, or with one that has been quiet for 30 minutes', () => {
	assert.equal(needsPickup(item('pickup'), NOW), true);
	assert.equal(needsPickup(item('pickup', working(5)), NOW), false, 'picked up and active');
	assert.equal(needsPickup(item('pickup', working(31)), NOW), true, 'picked up but stuck');
	assert.equal(needsPickup(item('pending'), NOW), false);
	assert.equal(needsPickup(item('done'), NOW), false);
});

test('before the first snapshot the button is off and says nothing', () => {
	assert.deepEqual(nudgeButtonView(null, 'tera', NOW), { disabled: true, title: '', note: '' });
});

test('the button is on only with something waiting and an alive main session', () => {
	const on = nudgeButtonView(input([item('pickup')]), 'tera', NOW);
	assert.equal(on.disabled, false);
	assert.match(on.title, /main session abcdef12 through the Main session chat/);
	assert.equal(on.note, '');
	const nothing = nudgeButtonView(input([item('pending'), item('pickup', working(1))]), 'tera', NOW);
	assert.deepEqual([nothing.disabled, nothing.title], [true, 'Nothing is waiting in pickup']);
	const stale = nudgeButtonView(input([item('pickup')], 'stale'), 'tera', NOW);
	assert.deepEqual([stale.disabled, stale.title], [true, 'The main session is not alive: start or restore it first']);
});

test('the note says why the button is off, and that auto-nudge is on only when nothing is wrong', () => {
	assert.equal(nudgeButtonView(input([item('pickup')], 'stale'), 'tera', NOW).note, 'The button is off because the main session is not alive: tell it yourself, or restore it first.');
	assert.equal(nudgeButtonView(input([item('pickup')]), 'other', NOW).note, 'The button is off because the main session is not registered: tell it yourself, or restore it first.');
	assert.equal(nudgeButtonView(input([item('pickup')], 'alive', true), 'tera', NOW).note, 'Auto-nudge is ON: a new item reaching pickup is sent to the main session by itself.');
	assert.match(nudgeButtonView(input([item('pickup')], 'stale', true), 'tera', NOW).note, /^The button is off/, 'a reason the button is off wins over auto-nudge');
	assert.match(nudgeButtonView(input([], 'alive', true), 'tera', NOW).note, /^Auto-nudge is ON/, 'with nothing waiting there is nothing to explain');
});

test('a plan the snapshot does not list has no main session: the button is off', () => {
	const view = nudgeButtonView(input([item('pickup')]), 'missing', NOW);
	assert.deepEqual([view.disabled, view.title], [true, 'The main session is not alive: start or restore it first']);
});

test('a send result reads as submitted, not confirmed (by state) or not sent', () => {
	assert.equal(nudgeResultText({ ok: false, status: 429, data: { error: 'too soon' } }), 'Not sent: too soon');
	assert.equal(nudgeResultText({ ok: false, status: 500, data: {} }), 'Not sent: HTTP 500');
	assert.equal(nudgeResultText({ ok: true, status: 200, data: { submitted: true, mainSession: 'abcdef12', via: 'orca', items: 1 } }), 'Submitted to main session abcdef12 via orca (seen in its transcript): it will pick up 1 item.');
	assert.match(nudgeResultText({ ok: true, status: 200, data: { submitted: true, mainSession: 'abcdef12', via: 'tmux', items: 3 } }), /pick up 3 items\.$/);
	assert.equal(nudgeResultText({ ok: true, status: 200, data: { submitted: false, state: 'stuck-in-input' } }), NUDGE_NOT_CONFIRMED['stuck-in-input']);
	assert.equal(nudgeResultText({ ok: true, status: 200, data: { submitted: false, state: 'waiting-on-prompt', enterRepeated: true } }), `${NUDGE_NOT_CONFIRMED['waiting-on-prompt']} Enter was pressed a second time.`);
	assert.equal(nudgeResultText({ ok: true, status: 200, data: { submitted: false, state: 'never-heard-of' } }), NUDGE_NOT_CONFIRMED.unknown);
});

test('the main session screen shows only for a send that went through but was not confirmed', () => {
	assert.deepEqual(screenToShow({ ok: true, status: 200, data: { submitted: false, screenTail: ['> ', 'Allow?'] } }), ['> ', 'Allow?']);
	assert.deepEqual(screenToShow({ ok: true, status: 200, data: { submitted: true, screenTail: ['x'] } }), []);
	assert.deepEqual(screenToShow({ ok: false, status: 500, data: { screenTail: ['x'] } }), []);
	assert.deepEqual(screenToShow({ ok: true, status: 200, data: { submitted: false } }), []);
});

test('a nudge to a chat session reads delivered or queued, and never shows a terminal screen', () => {
	assert.equal(nudgeResultText({ ok: true, status: 200, data: { submitted: true, state: 'delivered', via: 'chat', mainSession: 'abcdef12', items: 1 } }), 'Delivered to chat session abcdef12: it will pick up 1 item.');
	assert.equal(nudgeResultText({ ok: true, status: 200, data: { submitted: false, state: 'queued', via: 'chat', mainSession: 'abcdef12', items: 2 } }), 'Queued for chat session abcdef12: it picks up 2 items after its current turn.');
	assert.deepEqual(screenToShow({ ok: true, status: 200, data: { submitted: false, state: 'queued', via: 'chat', screenTail: ['x'] } }), []);
});

test('a busy terminal session that queued the nudge says queued, with no screen to show', () => {
	const result = { ok: true, status: 200, data: { state: 'queued', via: 'orca', mainSession: 'abcd1234', items: 2, submitted: false } };
	assert.equal(nudgeResultText(result), 'Queued for main session abcd1234 via orca: it is busy and picks up 2 items after its current step.');
	assert.deepEqual(screenToShow(result), []);
});
