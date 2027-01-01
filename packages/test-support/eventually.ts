// Poll until a check returns something truthy, and return it. The server lists items, comments and plans on a poll of its own, so a test that
// changes files and then looks at the server waits for the result instead of sleeping a fixed time.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

export async function waitFor<T>(check: () => T | Promise<T>, label: string, { attempts = 250, delayMs = 100 } = {}): Promise<NonNullable<T>> {
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		const value = await check();
		if (value) return value;
		await sleep(delayMs);
	}
	assert.fail(`timed out waiting for ${label}`);
}
