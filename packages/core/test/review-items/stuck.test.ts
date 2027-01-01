// Picked-up items with no activity for STUCK_AFTER_MS are "stuck": working.ts says so, and the hooks and nudge list them again.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { STUCK_AFTER_MS, isStuck, workingByItem } from '@agent-planner/core/domain/working.ts';
import type { TraceEvent } from '@agent-planner/core/types/trace.ts';

const ev = (at: string, action: string, target: string, extra: Partial<TraceEvent> = {}): TraceEvent => ({ at, trace: 'tr_a', plan: null, actor: 'agent', session: undefined, action, target, ...extra });

test('lastActivityAt follows the newest event of the item trace; isStuck needs 30+ quiet minutes', () => {
	const t0 = Date.parse('2026-10-14T10:00:00Z');
	const iso = (ms: number) => new Date(t0 + ms).toISOString();
	const events = [ev(iso(0), 'item.picked-up', 'pending:x', { detail: 'go', session: 's' }), ev(iso(10 * 60000), 'plan.set', 'task:1'), { ...ev(iso(50 * 60000), 'plan.log', 'plan:x'), trace: 'tr_other' }];
	const working = workingByItem(events);
	assert.equal(working.get('x')?.lastActivityAt, iso(10 * 60000), 'other traces do not count');
	assert.equal(isStuck(working.get('x'), t0 + 10 * 60000 + STUCK_AFTER_MS - 1), false);
	assert.equal(isStuck(working.get('x'), t0 + 10 * 60000 + STUCK_AFTER_MS + 1), true);
	assert.equal(workingByItem([...events, ev(iso(20 * 60000), 'item.supersede', 'pending:x')]).has('x'), false, 'superseding clears the signal');
});
