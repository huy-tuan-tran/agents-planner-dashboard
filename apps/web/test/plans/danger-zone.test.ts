// The danger zone's decisions (apps/web/ui/danger/danger-zone.ts): what the preview says before a plan is moved to plans/_deleted/,
// and when the delete button may be pressed.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { PREVIEW_UNREADABLE, deleteAllowed, describeDelete, formatSize } from '../../ui/danger/danger-zone.ts';

const footprint = { pending: 2, pickup: 1, archived: 4, comments: 5, bytes: 2048 };

test('sizes: under a megabyte in whole KB (at least 1), from a megabyte in MB with one decimal', () => {
	assert.equal(formatSize(0), '1 KB');
	assert.equal(formatSize(100), '1 KB');
	assert.equal(formatSize(2048), '2 KB');
	assert.equal(formatSize(1024 * 1024 - 1), '1024 KB');
	assert.equal(formatSize(1024 * 1024), '1.0 MB');
	assert.equal(formatSize(1.5 * 1024 * 1024), '1.5 MB');
});

test('the preview says what the move takes and that nothing is erased; live items are pending plus pick-ups', () => {
	const preview = describeDelete({ footprint, blockers: [] });
	assert.equal(preview.blocked, false);
	assert.match(preview.text, /moves this plan's folder to plans\/_deleted\//);
	assert.match(preview.text, /4 archived items, 3 live items, 5 comments, 2 KB/);
	assert.match(preview.text, /Nothing is erased: plans\.ts restore brings it back\.$/);
	assert.doesNotMatch(preview.text, /Blocked/);
});

test('blockers block the delete and are all named', () => {
	const preview = describeDelete({ footprint, blockers: ['an open sub plan', 'a live session'] });
	assert.equal(preview.blocked, true);
	assert.match(preview.text, /Blocked: an open sub plan; a live session\.$/);
});

test('a preview that could not be read stays blocked', () => {
	assert.equal(PREVIEW_UNREADABLE.blocked, true);
	assert.equal(PREVIEW_UNREADABLE.text, 'Could not read what this plan holds.');
});

test('delete is allowed only for the exact plan id (spaces around it do not count), with nothing blocking and no delete under way', () => {
	const ok = { blocked: false, typed: 'alpha', planId: 'alpha', deleting: false };
	assert.equal(deleteAllowed(ok), true);
	assert.equal(deleteAllowed({ ...ok, typed: '  alpha ' }), true);
	assert.equal(deleteAllowed({ ...ok, typed: 'alph' }), false);
	assert.equal(deleteAllowed({ ...ok, typed: 'Alpha' }), false);
	assert.equal(deleteAllowed({ ...ok, typed: '' }), false);
	assert.equal(deleteAllowed({ ...ok, blocked: true }), false);
	assert.equal(deleteAllowed({ ...ok, deleting: true }), false, 'typing during a delete does not re-enable the button');
});
