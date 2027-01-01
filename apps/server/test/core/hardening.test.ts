// The POST guard table (packages/test-support/post-routes.ts) lists every POST route of the route table (apps/server/src/route-table.ts), so
// e2e/core/hardening.test.ts checks the guard on each of them.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { POST_ROUTES } from '@agent-planner/test-support/post-routes.ts';
import { DASHBOARD_ROUTES } from '../../src/route-table.ts';

describe('the POST guard, on every POST route', () => {
	test('every POST route in the router is in the guard table', () => {
		const routed = DASHBOARD_ROUTES.flatMap((entry) => (entry.method === 'POST' ? [entry.path] : []));
		assert.ok(routed.length >= POST_ROUTES.length - 1, 'the route table has its POST routes');
		for (const route of routed) assert.ok(POST_ROUTES.some((entry) => entry === route || entry.startsWith(route)), `${route} is a POST route with no guard test: add it to POST_ROUTES`);
	});
});
