// brainstorm.ts on a 404: the server's own reason is printed; only a body with no reason (an older server, the router's plain "Not found") gets the guess, and the guess leaves the setting to the user.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { notFoundMessage } from '../../src/addons/chat-engine/brainstorm-call.ts';

test('the server reason is printed as it is', () => {
	const reason = 'the chat engine is off: headless is off (the user turns it on: daemon.ts set headless on)';
	assert.equal(notFoundMessage(reason), reason);
});

test('with no reason the line guesses and names the user, never the session, as the one who changes it', () => {
	for (const none of [null, 'Not found']) {
		const line = notFoundMessage(none);
		assert.match(line, /404 with no reason/);
		assert.match(line, /the user turns it on: addons\.ts on chat-engine/);
		assert.match(line, /older than brainstorm\.ts/);
		assert.doesNotMatch(line, /\n/);
	}
});
