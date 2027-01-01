// Editing a comment keeps the log append-only: an `edit` record is folded on (packages/core/src/storage/comments-core.ts).
// The edit route runs in e2e/comments/comment-edit.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { foldComments } from '@agent-planner/core/storage/comments-core.ts';
import { defined } from '@agent-planner/test-support/values.ts';

test('foldComments: an edit replaces text and screenshots and marks the time, the original stays in the log', () => {
	const log = [{ type: 'comment', id: 'c_1', doc: 'a.md', block: 0, quote: '', text: 'first', images: ['1.png'], at: 't1' }, { type: 'edit', id: 'c_1', text: 'second', images: ['2.png'], at: 't2' }, { type: 'edit', id: 'c_1', text: 'third', at: 't3' }, { type: 'edit', id: 'c_ghost', text: 'x', at: 't4' }, { type: 'resolve', id: 'c_1', note: 'done' }].map((record) => JSON.stringify(record)).join('\n');
	const comment = defined(foldComments(log)[0], 'the folded comment');
	assert.deepEqual([comment.text, comment.images, comment.edited, comment.status, comment.at], ['third', ['2.png'], 't3', 'resolved', 't1']);
	assert.equal(defined(foldComments(JSON.stringify({ type: 'comment', id: 'c_2', doc: 'a.md', text: 'plain', at: 't' })).at(0), 'the plain comment').edited, undefined);
});
