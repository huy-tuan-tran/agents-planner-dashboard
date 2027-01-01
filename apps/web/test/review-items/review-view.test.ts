// The Review tab's section counts and which sections show (apps/web/ui/review/review-view.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { InboxItem } from '../../ui/lib/types.ts';
import { inboxCounts, showArchived, showWorking } from '../../ui/review/review-view.ts';

const working = { at: '2026-01-01T10:00:00.000Z', note: '', session: 's', trace: 'tr_1', lastActivityAt: '2026-01-01T10:00:00.000Z' };
const item = (status: InboxItem['status'], isWorking = false): Pick<InboxItem, 'status' | 'working'> => ({ status, working: isWorking ? working : null });

test('each item counts in one section: pickup items the main session works on leave "Ready for pickup" for "In progress"', () => {
	const counts = inboxCounts([item('pending'), item('pending'), item('pickup'), item('pickup', true), item('pickup', true), item('done'), item('done'), item('done')]);
	assert.deepEqual(counts, { pending: 2, pickup: 1, working: 2, archived: 3, brainstorm: 0 });
});

test('with nothing in the inbox every count is 0 and the two optional sections are hidden', () => {
	const counts = inboxCounts([]);
	assert.deepEqual(counts, { pending: 0, pickup: 0, working: 0, archived: 0, brainstorm: 0 });
	assert.equal(showWorking(counts), false);
	assert.equal(showArchived(counts), false);
});

test('"In progress" and "Archived" show as soon as they hold one item; the other two sections always show', () => {
	assert.equal(showWorking(inboxCounts([item('pickup', true)])), true);
	assert.equal(showWorking(inboxCounts([item('pickup')])), false, 'a waiting pickup item is not in progress');
	assert.equal(showArchived(inboxCounts([item('done')])), true);
	assert.equal(showArchived(inboxCounts([item('pending'), item('pickup')])), false);
});
