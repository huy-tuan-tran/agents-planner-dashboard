// The server's activity log (apps/server/src/activity.ts): which paths are noise, and the ring buffer.
// A real file change arriving over SSE runs in e2e/core/activity.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { createActivityLog, shouldIgnore } from '../../src/activity.ts';

test('shouldIgnore drops noise but keeps real source and dashboard files', () => {
	for (const noisy of ['node_modules/x/index.js', '.git/index', 'a/dist/out.js', '.DS_Store', 'src/.DS_Store', 'dashboard.db', 'dashboard.db.lock/x', 'a.swp', '', 'x'.repeat(400)]) {
		assert.ok(shouldIgnore(noisy), noisy.slice(0, 30));
	}
	for (const real of ['src/ui/Button.tsx', 'vite.config.ts', '.agents/dashboard/pending/a.md', '.agents/dashboard/comments.jsonl']) {
		assert.ok(!shouldIgnore(real), real);
	}
});

test('ring buffer keeps the newest entries and numbers them', () => {
	const log = createActivityLog<{ kind: string; path: string }>({ max: 3 });
	for (let i = 0; i < 5; i += 1) log.push({ kind: 'changed', path: `f${i}` });
	assert.deepEqual(log.snapshot().map((entry) => entry.path), ['f2', 'f3', 'f4']);
	assert.deepEqual(log.snapshot().map((entry) => entry.id), [3, 4, 5]);
});
