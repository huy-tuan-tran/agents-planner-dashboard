// apps/cli/src/review-code-link.ts: a git run with no exit status is told apart (over the buffer, timed out, never started) so the cap message is
// shown only for a real over-cap diff. The cap message for a real over-cap diff is asserted in e2e/review-items/code-link.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { classifyGitStop } from '../../src/review-code-link.ts';

const failed = (code: string) => Object.assign(new Error(code), { code });

test('classifyGitStop: an exit status is no stop; ENOBUFS is the cap; ETIMEDOUT or a bare signal is a timeout; anything else never started', () => {
	assert.equal(classifyGitStop({ status: 0 }), null);
	assert.equal(classifyGitStop({ status: 128 }), null);
	assert.equal(classifyGitStop({ status: null, error: failed('ENOBUFS'), signal: 'SIGTERM' }), 'over-buffer');
	assert.equal(classifyGitStop({ status: null, error: failed('ETIMEDOUT'), signal: 'SIGTERM' }), 'timed-out');
	assert.equal(classifyGitStop({ status: null, signal: 'SIGTERM' }), 'timed-out');
	assert.equal(classifyGitStop({ status: null, error: failed('ENOENT') }), 'spawn-failed');
});
