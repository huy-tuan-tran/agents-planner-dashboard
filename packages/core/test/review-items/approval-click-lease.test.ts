// The lease on a user's click (merge.ts --approved): one check wins, a second one during the lease is in use, only the holder spends or releases it, a lease expires.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { CLICK_LEASE_MS, checkClick, releaseClick, spendClick } from '../../src/storage/approval-click.ts';
import type { ClickRecord } from '../../src/storage/approval-click.ts';

const fresh = (): ClickRecord => ({ at: 't', digest: 'd', consumed: false });
let counter = 0;
const token = () => `tok${(counter += 1)}`;

describe('the click lease', () => {
	test('the first check leases it, the second during the lease is in use', () => {
		const click = fresh();
		assert.deepEqual(checkClick(click, 'd', 1000, token), { clicked: true, token: 'tok1', at: 't' });
		assert.deepEqual(checkClick(click, 'd', 1001, token), { clicked: false, inUse: true });
	});

	test('no click, an edited card and a spent click are refused', () => {
		assert.deepEqual(checkClick(undefined, 'd', 0), { clicked: false });
		assert.deepEqual(checkClick(fresh(), 'other', 0), { clicked: false, changed: true });
		const click = fresh();
		const held = checkClick(click, 'd', 0, token);
		assert.equal(spendClick(click, held.token ?? '', 1), true);
		assert.deepEqual(checkClick(click, 'd', 2, token), { clicked: false, used: true });
	});

	test('only the holder spends or releases; a wrong token and an expired lease do neither', () => {
		const click = fresh();
		const held = checkClick(click, 'd', 0, token);
		assert.equal(spendClick(click, 'wrong', 1), false);
		assert.equal(releaseClick(click, 'wrong', 1), false);
		assert.equal(spendClick(click, held.token ?? '', CLICK_LEASE_MS + 1), false, 'expired');
		assert.equal(click.consumed, false);
	});

	test('a release frees the click for the next check, an expiry too', () => {
		const click = fresh();
		const first = checkClick(click, 'd', 0, token);
		assert.equal(releaseClick(click, first.token ?? '', 1), true);
		const second = checkClick(click, 'd', 2, token);
		assert.equal(second.clicked, true);
		assert.equal(checkClick(click, 'd', 2 + CLICK_LEASE_MS + 1, token).clicked, true, 'a lease that ran out');
	});
});
