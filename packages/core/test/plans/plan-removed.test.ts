// How the server tells an open plan page that its plan is gone (packages/core/src/domain/plan-removed.ts), so the page stops reconnecting.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { PLAN_REMOVED_CLOSE, PLAN_REMOVED_EVENT, isPlanRemovedClose } from '@agent-planner/core/domain/plan-removed.ts';

test('only the plan-removed close means the plan is gone; a server going away for another reason is reconnected to', () => {
	assert.equal(isPlanRemovedClose(PLAN_REMOVED_CLOSE.code, PLAN_REMOVED_CLOSE.reason), true);
	assert.equal(isPlanRemovedClose(1001, ''), false, 'a server shutting down also says 1001');
	assert.equal(isPlanRemovedClose(1006, PLAN_REMOVED_CLOSE.reason), false);
	assert.match(PLAN_REMOVED_EVENT, /^[a-z-]+$/, 'a plain event-stream event name');
});
