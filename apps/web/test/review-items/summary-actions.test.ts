// A session summary card's buttons (specs/addons/autopilot.md, "The session summary"): Complete session (confirm first, then "Completing session…", failure and
// Send again), Update status (the Main session chat's route and words) and Move to pickup as a quiet link, in one action row; the other card kinds keep their own buttons.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { STATUS_UPDATE_TEXT } from '../../ui/chat/chat-view.ts';
import { COMPLETE_SESSION_TEXT, afterCompleteSessionRequest, completeNotSentText, completingText, withCompleteSessionRequested } from '../../ui/review/summary-view.ts';
import type { InboxItem } from '../../ui/lib/types.ts';

const ui = path.join(import.meta.dir, '..', '..', 'ui');
const source = (file: string) => readFileSync(path.join(ui, file), 'utf8');
const card = (id: string, kind: string, status: string, extra: object = {}) => ({ id, kind, status, title: id, ...extra }) as unknown as InboxItem;

describe('the pure side', () => {
	test('the confirm says what the click does; the running line has the start time; a failure names why and Send again', () => {
		assert.match(COMPLETE_SESSION_TEXT, /main session is sent one message and runs the wrap-up/);
		assert.match(completingText('2026-12-09T10:00:00.000Z'), /^Completing session… \(started .+\)$/);
		assert.match(completingText(''), /started just now/);
		assert.match(completeNotSentText('no live main session'), /could not be messaged \(no live main session\).*Send again/);
	});

	test('the stamp lands only on a live summary, in the plan and the project snapshots', () => {
		const items = [card('s1', 'summary', 'pending'), card('s2', 'summary', 'done'), card('r1', 'review', 'pending')];
		const next = withCompleteSessionRequested(items, 's1', 'T');
		assert.equal((next[0] as { completeSessionRequested?: string }).completeSessionRequested, 'T');
		assert.equal((withCompleteSessionRequested(items, 's2', 'T')[1] as { completeSessionRequested?: string }).completeSessionRequested, undefined, 'an archived card is untouched');
		assert.equal((withCompleteSessionRequested(items, 'r1', 'T')[2] as { completeSessionRequested?: string }).completeSessionRequested, undefined, 'another kind is untouched');
		const both = afterCompleteSessionRequest({ payload: { pending: items }, project: { planInboxes: [{ pending: items }] } }, 's1', 'T');
		assert.equal((both.payload?.pending?.[0] as { completeSessionRequested?: string }).completeSessionRequested, 'T');
		assert.equal((both.project?.planInboxes[0]?.pending[0] as { completeSessionRequested?: string }).completeSessionRequested, 'T');
	});
});

describe('the page', () => {
	test('Complete session confirms first and only the confirm posts; once requested the card shows the running line, and a failure offers Send again', () => {
		const component = source('review/SummaryActions.svelte');
		for (const wanted of ['COMPLETE_SESSION_TEXT', 'Complete session', 'Yes, complete the session', 'completingText(requested)', 'data-complete-session-running', 'data-complete-session-failed', 'Send again']) assert.ok(component.includes(wanted), wanted);
		assert.ok(component.includes('onclick={() => (confirming = true)}'), 'the first click only opens the confirm');
		assert.equal(component.split('requestCompleteSession(').length - 1, 1, 'one call site, the confirm and Send again share it');
		const state = source('review/summary-state.svelte.ts');
		assert.match(state, /postJson<[^>]*>\(url\('\/api\/pending\/complete-session'\), \{ \.\.\.pageRefOf\(plan\), id,/);
		assert.match(state, /import \{ postJson \} from '\.\.\/lib\/post\.ts';/);
		assert.match(source('lib/post.ts'), /x-dashboard/);
	});

	test('Update status posts the Main session chat\'s words to the same route as that button, and is not a new route', () => {
		const state = source('review/summary-state.svelte.ts');
		assert.match(state, /url\('\/api\/chat\/send'\), \{ \.\.\.pageRefOf\(plan\), text: STATUS_UPDATE_TEXT \}/);
		assert.match(source('chat/chat-state.svelte.ts'), /url\('\/api\/chat\/send'\)/);
		assert.equal(STATUS_UPDATE_TEXT, 'update status');
		assert.match(source('review/SummaryActions.svelte'), /aria-label="Update status"/);
	});

	test('the review list draws a summary as one action row (Complete session, Status, quiet To pickup link); other kinds keep Complete', () => {
		const pending = source('review/Pending.svelte');
		assert.match(pending, /\{:else if isSummary\(item\)\}\s*<SummaryActions page=\{store\.plan\} id=\{item\.id\} requested=\{item\.completeSessionRequested\}>/);
		assert.match(pending, /class="comment-send"[^\n]*>Complete<\/button>/);
		assert.ok(!/Mark read/.test(pending), 'no Mark read on the list');
		const component = source('review/SummaryActions.svelte');
		assert.ok(!/Mark read|onMarkRead/.test(component), 'a summary card has no Mark read');
		assert.match(component, /class="\{completePlace \? slotClass\(completePlace\.slot\) : 'comment-send'\} primary"[^\n]*>Complete session/);
		assert.match(component, /class="\{statusPlace \? slotClass\(statusPlace\.slot\) : 'comment-open'\} secondary"[^\n]*>Status<\/button>/);
		assert.ok(!/text-overflow/.test(component), 'no button is truncated');
		assert.ok(!/flex-direction: column/.test(component) && !/22rem/.test(component), 'no stacked narrow layout');
		assert.match(component, /\.row \{[^}]*flex-wrap: nowrap/, 'the row never wraps');
		assert.match(component, /@container \(max-width: 26rem\)[^]*font-size/, 'a narrow card shrinks the controls instead');
		const summaryBranch = pending.slice(pending.indexOf('{:else if isSummary(item)}'), pending.indexOf('{:else}', pending.indexOf('{:else if isSummary(item)}')));
		assert.ok(summaryBranch.includes('Move to pickup') && !summaryBranch.includes('Discard'), 'a summary card has no Discard');
		assert.match(source('../public/style.css'), /\.link-button \{/);
	});

	test('the detail page does the same for a summary and carries the stamp in its model', () => {
		const control = source('detail/CloseControl.svelte');
		assert.match(control, /\{#if summary\}\s*<SummaryActions page=\{pageId\} \{id\} requested=\{completeSessionRequested\} \{plan\} \/>/);
		assert.match(control, /Mark complete/, 'other kinds keep Mark complete');
		assert.match(source('detail/detail-model.ts'), /item\.kind === 'summary' \? \{ summary: true, \.\.\.\(item\.completeSessionRequested/);
		assert.match(source('detail/DetailPanel.svelte'), /completeSessionRequested=\{model\.completeSessionRequested\}/);
	});
});
