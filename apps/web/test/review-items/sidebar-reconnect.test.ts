// apd-sidebar-after-revert: after the server restarts (a merge was reverted and the server came back), the page's Pending review list (the sidebar) must
// refetch the state instead of waiting for a reload. The rule is ui/lib/connection-view.ts; connection.ts must use it on both transports.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { ResyncWatch, streamIsDead } from '../../ui/lib/connection-view.ts';

const connection = readFileSync(path.join(import.meta.dir, '..', '..', 'ui', 'lib', 'connection.ts'), 'utf8');

describe('the live connection fetches the state again once it is back', () => {
	test('the first open needs no fetch, an open after a drop needs exactly one', () => {
		const watch = new ResyncWatch();
		assert.equal(watch.takeResync(), false);
		watch.markDropped();
		assert.equal(watch.takeResync(), true, 'the socket closed and the stream opened: fetch again');
		assert.equal(watch.takeResync(), false, 'once per drop');
		watch.markDropped();
		watch.markDropped();
		assert.equal(watch.takeResync(), true);
		assert.equal(watch.takeResync(), false);
	});

	test('a stream the server refused is dead and is replaced; one that is only reconnecting is left alone', () => {
		assert.equal(streamIsDead(2), true);
		assert.equal(streamIsDead(0), false);
		assert.equal(streamIsDead(1), false);
	});

	test('connection.ts marks a drop on a closed socket and a failed stream, and refetches on the open of either transport', () => {
		assert.match(connection, /socket\.onclose = [\s\S]*?resync\.markDropped\(\)/);
		assert.match(connection, /source\.onerror = [\s\S]*?resync\.markDropped\(\)/);
		assert.match(connection, /source\.onopen = [\s\S]*?refetchAfterDrop\(\)/);
		assert.match(connection, /socket\.onopen = [\s\S]*?refetchAfterDrop\(\)/);
		assert.match(connection, /streamIsDead\(source\.readyState\)/);
	});
});
