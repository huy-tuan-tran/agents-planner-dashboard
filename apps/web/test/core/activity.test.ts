// The activity feed's grouping in the page (apps/web/ui/activity/activity-group.ts): folders, bursts and semantic events.
// A real file change arriving over SSE runs in e2e/core/activity.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { dirKey, groupActivity } from '../../ui/activity/activity-group.ts';
import type { FileActivityEntry } from '../../ui/lib/types.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();
const file = (id: number, p: string, seconds: number, kind: FileActivityEntry['kind'] = 'changed'): FileActivityEntry => ({ id, kind, path: p, at: at(seconds) });

test('dirKey uses up to three leading folders', () => {
	assert.equal(dirKey('src/ui/modules/shop/Shop.tsx'), 'src/ui/modules');
	assert.equal(dirKey('vite.config.ts'), '.');
});

test('groupActivity merges a burst in one folder, splits on gap, folder, and semantic events', () => {
	const groups = groupActivity([
		file(1, 'src/ui/a.tsx', 0),
		file(2, 'src/ui/b.tsx', 1),
		file(3, 'src/ui/a.tsx', 2),
		file(4, 'src/api/c.ts', 2),
		{ id: 5, kind: 'pending', text: 'New report', at: at(3) },
		file(6, 'src/ui/d.tsx', 20),
	]);
	assert.deepEqual(groups.map((group) => group.lastId), [6, 5, 4, 3]);
	const burst = defined(groups.at(-1), 'the oldest group');
	assert.deepEqual(burst.items.map((item) => item.path), ['src/ui/a.tsx', 'src/ui/b.tsx']);
	assert.equal(groups[1]?.fileGroup, false);
});

test('a group is named by its oldest event, and keeps the name while it grows', () => {
	const burst = [file(1, 'src/ui/a.tsx', 0), file(2, 'src/ui/b.tsx', 1)];
	assert.deepEqual(groupActivity(burst).map((group) => group.firstId), [1]);
	const grown = groupActivity([...burst, file(3, 'src/ui/c.tsx', 2), { id: 4, kind: 'pending', text: 'New report', at: at(3) }]);
	assert.deepEqual(grown.map((group) => [group.firstId, group.lastId]), [[4, 4], [1, 3]]);
});
