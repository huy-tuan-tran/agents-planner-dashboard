// The project page's phone summary line (apps/web/ui/project/phone-summary-view.ts) and the drawer's swipe rule (ui/detail/detail-layout.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { PHONE_QUERY, SWIPE_DISTANCE, stateAfterSwipe } from '../../ui/detail/detail-layout.ts';
import { phoneSummary, storageSize } from '../../ui/project/phone-summary-view.ts';

test('the summary joins what runs, the session count and the size', () => {
	assert.equal(phoneSummary({ runningText: 'Nothing runs now.', sessions: { listed: 1, waiting: 0 }, storageTotal: 'Dashboard 73 MB · 1 project' }), 'Nothing runs now · 1 session active · 73 MB');
});

test('sessions are plural, and the waiting ones are named', () => {
	assert.equal(phoneSummary({ runningText: '2 tasks run now.', sessions: { listed: 3, waiting: 2 }, storageTotal: 'Dashboard 1.2 GB · 4 projects' }), '2 tasks run now · 3 sessions active, 2 waiting on you · 1.2 GB');
});

test('a size still being measured is left out', () => {
	assert.equal(storageSize('Measuring…'), '');
	assert.equal(phoneSummary({ runningText: 'Nothing runs now.', sessions: { listed: 0, waiting: 0 }, storageTotal: 'Measuring…' }), 'Nothing runs now · 0 sessions active');
});

test('the phone width is the stylesheet\'s 700px breakpoint', () => {
	assert.match(PHONE_QUERY, /max-width: 700px/);
});

test('a drag on the grabber folds, opens or maximizes the drawer; a short one does nothing', () => {
	assert.equal(stateAfterSwipe('open', SWIPE_DISTANCE), 'min');
	assert.equal(stateAfterSwipe('max', SWIPE_DISTANCE + 20), 'open');
	assert.equal(stateAfterSwipe('min', -SWIPE_DISTANCE), 'open');
	assert.equal(stateAfterSwipe('open', -SWIPE_DISTANCE), 'max');
	assert.equal(stateAfterSwipe('open', SWIPE_DISTANCE - 1), 'open');
	assert.equal(stateAfterSwipe('min', 10), 'min');
});
