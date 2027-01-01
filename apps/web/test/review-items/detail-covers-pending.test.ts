// P12c fix: Pending review keeps its count; only the opened card it lists is one line.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { detailCoversPending, inboxCounts, openInPanelText } from '../../ui/review/review-view.ts';

const items = [
	{ id: 'q1', kind: 'question', status: 'pending' as const },
	{ id: 'a1', kind: 'ask', status: 'pending' as const },
	{ id: 'p1', kind: 'review', status: 'pickup' as const },
];

test('a pending question or review card open: it is one line in the list', () => {
	assert.equal(detailCoversPending({ type: 'review', id: 'q1' }, items), true);
});

test('an ask, a card not pending, a doc, a task or nothing open: keep it', () => {
	assert.equal(detailCoversPending({ type: 'review', id: 'a1' }, items), false);
	assert.equal(detailCoversPending({ type: 'review', id: 'p1' }, items), false);
	assert.equal(detailCoversPending({ type: 'review', id: 'missing' }, items), false);
	assert.equal(detailCoversPending({ type: 'docs', id: 'q1' }, items), false);
	assert.equal(detailCoversPending(null, items), false);
});

test('the opened card is the line "Open in the panel: <title>"', () => {
	assert.equal(openInPanelText('Pick one'), 'Open in the panel: Pick one');
});

test('opening a card does not change the Pending review count', () => {
	const two = [
		{ id: 'q1', kind: 'question', status: 'pending' as const },
		{ id: 'q2', kind: 'review', status: 'pending' as const },
	];
	const before = inboxCounts(two).pending;
	assert.equal(detailCoversPending({ type: 'review', id: 'q1' }, two), true);
	assert.equal(inboxCounts(two).pending, before);
	assert.equal(before, 2);
});
