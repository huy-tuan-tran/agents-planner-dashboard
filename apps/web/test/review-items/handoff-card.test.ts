// A handoff card on the page: a plain card with its own word and none of the list's or the detail's buttons, since the handoff closes it itself
// (a failed card's Complete and Discard are HandoffProgress.svelte's own).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { detailActions, listFooter } from '../../ui/detail/detail-actions.ts';
import { itemKind } from '../../ui/review/item-kinds.ts';
import { outcomeWords } from '../../ui/review/item-outcomes.ts';
import { canComplete, canMoveBackToReview, canMoveToBrainstorm, inBrainstorm } from '../../ui/review/review-view.ts';

test('no button anywhere, and its own words', () => {
	const item = { kind: 'handoff' as const, status: 'pending' as const, outcome: '', reason: '' };
	assert.equal(itemKind(item).label, 'Handoff');
	assert.deepEqual([canComplete(item), canMoveToBrainstorm(item), inBrainstorm(item), canMoveBackToReview({ ...item, status: 'done' })], [false, false, false, false]);
	assert.deepEqual(listFooter({ kind: itemKind(item).footerKind, status: 'pending', improvementOn: true, canComplete: true }), { link: null, actions: [] });
	assert.deepEqual(detailActions({ kind: itemKind(item).actionKind, closable: false, decidable: false, completing: false, askLive: false, transformRequested: false, askPending: false }), []);
	assert.equal(outcomeWords('handed-over').tag?.text, 'handed over');
});
