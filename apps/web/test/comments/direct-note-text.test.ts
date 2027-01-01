// What the page says after Send to agent now, from the server's delivery state (comment-logic.ts, directNoteText): a busy session queues the
// note (Claude Code writes a queue entry at once), which is sent, not "not confirmed".
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { directNoteText } from '../../ui/comments/comment-logic.ts';

test('taken, queued and typed-but-not-confirmed each say so, and never claim the note was saved', () => {
	assert.equal(directNoteText({ state: 'submitted', via: 'orca' }), 'Sent: the main session has it (saved as a comment: the reply comes under it).');
	assert.equal(directNoteText({ state: 'delivered', via: 'chat' }), 'Sent: the main session has it (saved as a comment: the reply comes under it).');
	assert.equal(directNoteText({ state: 'queued', via: 'tmux' }), 'Sent: the main session is busy and takes it after its current step (saved as a comment: the reply comes under it).');
	assert.match(directNoteText({ state: 'stuck-in-input' }), /press Enter in that terminal/);
	assert.match(directNoteText({ state: 'waiting-on-prompt' }), /waiting on a prompt/);
	assert.match(directNoteText({}), /not confirmed yet: check its terminal/);
});
