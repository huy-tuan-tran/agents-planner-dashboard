// Comments on a document become ONE review item per document (Plan document, each doc, the Task board, Key findings): the grouping and
// the batch text (packages/core/src/domain/comment-groups.ts). The server filing them runs in e2e/comments/comment-batches.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { buildBatch, commentsOfItem, groupOf, inBatch } from '@agent-planner/core/domain/comment-groups.ts';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import type { Comment } from '@agent-planner/core/types/comments.ts';

// buildBatch reads only the id, target, quote, text and status; the rest of a folded comment is filled in so it is a whole one.
const folded = (fields: Pick<Comment, 'id' | 'doc' | 'quote' | 'text' | 'status'>): Comment => ({ type: 'comment', at: '2026-01-01T00:00:00Z', resolution: '', resolvedBy: '', ...fields });

describe('grouping and the batch text', () => {
	test('every commentable document maps to one group; inbox items have none', () => {
		assert.equal(groupOf('plan:file')?.key, 'plan-document');
		assert.equal(groupOf('plan:L12-18')?.key, 'plan-document');
		assert.equal(groupOf('state:tasks:5-3')?.key, 'task-board');
		assert.equal(groupOf('state:findings:2')?.key, 'key-findings');
		assert.deepEqual(groupOf('tera-icon-decisions.md'), { key: 'doc-tera-icon-decisions', label: 'the doc tera-icon-decisions.md' });
		assert.notEqual(groupOf('notes.md')?.key, groupOf('other.md')?.key);
		assert.equal(groupOf('pending:20260101-question-x'), null);
	});

	test('the body lists each comment as a blockquote (user text can never make headings or tables), with open count in the title', () => {
		const comments = [
			folded({ id: 'c_1', doc: 'plan:L3', quote: 'Some `plan` text', text: '### fake heading\n| a | b |', status: 'open' }),
			folded({ id: 'c_2', doc: 'plan:file', quote: '', text: 'whole plan note', status: 'resolved' }),
		];
		const { title, body } = buildBatch({ label: 'the Plan document', planId: 'tera', comments, describe: (doc) => `described ${doc}` });
		assert.equal(title, 'Comments on the Plan document (1 open)');
		assert.match(body, /^## Comments on the Plan document/);
		assert.match(body, /### 1\. described plan:L3  \(c_1\)/);
		assert.match(body, /### 2\. described plan:file  \(c_2, resolved\)/);
		assert.match(body, /\n> ### fake heading\n> \| a \| b \|/);
		assert.match(body, /On: `Some 'plan' text`/);
		assert.ok(body.includes(`${cliCommand('close', 'tera')} resolve <comment id>`), 'answers go through cliCommand, not a hardcoded path');
		assert.match(body, /close\.ts done <this item's id>/);
	});
});

describe('which comments a batch holds', () => {
	// A saved review item stores a missing trace as '' while a comment made before traces existed has none at all: both mean "no trace".
	const legacyBatch = { id: 'b_legacy', kind: 'comments' as const, group: 'doc-notes', trace: '', members: [] };

	test('a comment without a trace belongs to the batch without a trace of its document', () => {
		assert.equal(inBatch({ id: 'c_old', doc: 'notes.md' }, legacyBatch), true);
		assert.equal(inBatch({ id: 'c_old', doc: 'other.md' }, legacyBatch), false, 'another document is another batch');
		assert.equal(inBatch({ id: 'c_new', doc: 'notes.md', trace: 'tr_1' }, legacyBatch), false, 'a traced comment joins only as a member');
		assert.equal(inBatch({ id: 'c_new', doc: 'notes.md', trace: 'tr_1' }, { ...legacyBatch, members: ['c_new'] }), true);
	});

	test('the item lists the comments without a trace it was filed for', () => {
		const comments = [{ id: 'c_old', doc: 'notes.md' }, { id: 'c_new', doc: 'notes.md', trace: 'tr_1' }];
		assert.deepEqual(commentsOfItem(comments, legacyBatch).map((comment) => comment.id), ['c_old']);
	});
});
