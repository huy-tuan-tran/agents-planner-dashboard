// The Delete requested chip and its place at the top of Brainstorm (apps/web/ui/review/review-view.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { askBadge, readyFirst } from '../../ui/review/review-view.ts';

const ask = (id: string, askStatus?: string) => ({ id, status: 'pending' as const, outcome: '', reason: '', ...(askStatus && { askStatus }) });

test('a delete-requested ask has its own chip', () => {
	const badge = askBadge(ask('a', 'delete-requested'));
	assert.equal(badge.tag, 'Delete requested');
	assert.equal(badge.state, 'delete-requested');
});

test('delete-requested asks sort first, then ready, then open, each keeping its order', () => {
	const sorted = readyFirst([ask('open-1'), ask('ready-1', 'ready'), ask('del-1', 'delete-requested'), ask('open-2'), ask('del-2', 'delete-requested'), ask('ready-2', 'ready')]);
	assert.deepEqual(sorted.map((item) => item.id), ['del-1', 'del-2', 'ready-1', 'ready-2', 'open-1', 'open-2']);
});
