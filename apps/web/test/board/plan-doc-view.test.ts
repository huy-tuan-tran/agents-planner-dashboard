// What the Plan document tab decides (apps/web/ui/plan-doc/plan-doc-view.ts): where a plan comment points in the current text, which block or
// source line shows it, and what a click on a source line number does.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { Comment } from '@agent-planner/core/types/comments.ts';
import { parseMarkdown } from '../../ui/lib/markdown.ts';
import { PLAN_TARGET_RE, arrangePlanComments, blockButtonSubject, blockIndexFor, blockLinesLabel, commentsByBlock, commentsByLine, keyStart, lineQuote, locateComment, openCount, planComments, planLineKey, planMetaLine, sourceClick, sourceLineLabel } from '../../ui/plan-doc/plan-doc-view.ts';

const comment = (fields: Partial<Comment> & { id: string }): Comment => ({ doc: 'plan:L1', block: 1, quote: '', text: 't', status: 'open', at: '2026-01-01T10:00:00.000Z', ...fields }) as Comment;

const PLAN = ['# Plan', '', 'Intro paragraph.', '', '## Phase 1', '', '- build it', '- test it', '', 'Closing line.'].join('\n');
const lines = PLAN.split('\n');

test('plan targets are plan:file and plan:L<n>[-<m>], and a key names the first line it starts at', () => {
	assert.ok(PLAN_TARGET_RE.test('plan:file'));
	assert.ok(PLAN_TARGET_RE.test('plan:L7'));
	assert.ok(PLAN_TARGET_RE.test('plan:L7-12'));
	for (const bad of ['plan:', 'plan:L', 'plan:L7-', 'plan:L123456', 'plan:files', 'task:L7']) assert.equal(PLAN_TARGET_RE.test(bad), false, bad);
	assert.equal(planLineKey(4, 4), 'plan:L4');
	assert.equal(planLineKey(4, 9), 'plan:L4-9');
	assert.equal(keyStart('plan:L12-18'), 12);
	assert.equal(keyStart('plan:L3'), 3);
	assert.equal(keyStart('plan:file'), null);
	assert.equal(keyStart(null), null);
	assert.equal(keyStart('state:tasks:1-1'), null);
});

test('a line quote is the trimmed start of the line, at most 120 characters', () => {
	assert.equal(lineQuote(lines, 3), 'Intro paragraph.');
	assert.equal(lineQuote(lines, 99), '');
	assert.equal(lineQuote(['  ' + 'x'.repeat(200)], 1).length, 120);
});

test('a comment stays on its line while the line still starts with its quote', () => {
	assert.deepEqual(locateComment({ doc: 'plan:L3', quote: 'Intro' }, lines), { start: 3, end: 3 });
	assert.deepEqual(locateComment({ doc: 'plan:L7-8', quote: '- build' }, lines), { start: 7, end: 8 });
	assert.deepEqual(locateComment({ doc: 'plan:L3', quote: '' }, lines), { start: 3, end: 3 }, 'no quote: trust the line');
	assert.deepEqual(locateComment({ doc: 'plan:file', quote: 'anything' }, lines), { whole: true });
	assert.equal(locateComment({ doc: 'state:tasks:1', quote: '' }, lines), null);
});

test('a comment whose line moved follows its quote, keeping the length of its range; one whose text is gone is an orphan', () => {
	assert.deepEqual(locateComment({ doc: 'plan:L1-2', quote: 'Closing line.' }, lines), { start: 10, end: 11, moved: true });
	assert.equal(locateComment({ doc: 'plan:L3', quote: 'Deleted paragraph' }, lines), null);
});

test('the comments are sorted into whole-plan, in-text and orphan', () => {
	const all = [
		comment({ id: 'w', doc: 'plan:file' }),
		comment({ id: 'a', doc: 'plan:L3', quote: 'Intro' }),
		comment({ id: 'm', doc: 'plan:L1', quote: 'Closing line.' }),
		comment({ id: 'o', doc: 'plan:L3', quote: 'Gone' }),
	];
	const arranged = arrangePlanComments(PLAN, all);
	assert.equal(arranged.lines.length, 10);
	assert.deepEqual(arranged.whole.map((c) => c.id), ['w']);
	assert.deepEqual(arranged.orphans.map((c) => c.id), ['o']);
	assert.deepEqual(arranged.inText.map((entry) => [entry.comment.id, entry.loc.start, entry.loc.moved ?? false]), [['a', 3, false], ['m', 10, true]]);
});

test('the plan owns the comments whose target starts with plan:, and counts the open ones', () => {
	const all = [comment({ id: '1', doc: 'plan:file' }), comment({ id: '2', doc: 'plan:L2', status: 'resolved' }), comment({ id: '3', doc: 'state:tasks:1-1' }), comment({ id: '4', doc: 'notes.md' })];
	const mine = planComments(all);
	assert.deepEqual(mine.map((c) => c.id), ['1', '2']);
	assert.equal(openCount(mine), 1);
	assert.equal(openCount([]), 0);
});

test('a rendered block shows the comments that start inside it', () => {
	const blocks = parseMarkdown(PLAN);
	assert.equal(blockIndexFor(blocks, 1), 0);
	const list = blocks.findIndex((block) => block.type === 'list');
	assert.equal(blockIndexFor(blocks, 7), list);
	assert.equal(blockIndexFor(blocks, 8), list, 'a later line of the same block');
	assert.equal(blockIndexFor(blocks, 10), blocks.length - 1);
	const arranged = arrangePlanComments(PLAN, [comment({ id: 'a', doc: 'plan:L8', quote: '- test' }), comment({ id: 'b', doc: 'plan:L10', quote: 'Closing' })]);
	const byBlock = commentsByBlock(blocks, arranged.inText);
	assert.equal(byBlock.length, blocks.length);
	assert.deepEqual(byBlock[list]?.map((c) => c.id), ['a']);
	assert.deepEqual(byBlock[blocks.length - 1]?.map((c) => c.id), ['b']);
	assert.deepEqual(blocks.map((_, i) => byBlock[i]?.length ?? 0).reduce((a, b) => a + b, 0), 2);
});

test('a source line shows the comments that start on it, a range on its first line', () => {
	const arranged = arrangePlanComments(PLAN, [comment({ id: 'r', doc: 'plan:L7-8', quote: '- build' }), comment({ id: 's', doc: 'plan:L7', quote: '- build' }), comment({ id: 'x', doc: 'plan:L3', quote: 'Intro' })]);
	const byLine = commentsByLine(arranged.lines.length, arranged.inText);
	assert.equal(byLine.length, 11, 'index 0 is unused');
	assert.deepEqual(byLine[7]?.map((c) => c.id), ['r', 's']);
	assert.deepEqual(byLine[3]?.map((c) => c.id), ['x']);
	assert.deepEqual(byLine[8], []);
});

test('the labels say which lines a block or a button is about', () => {
	assert.equal(blockLinesLabel({ line: 4, endLine: 4 }), 'L4');
	assert.equal(blockLinesLabel({ line: 4, endLine: 9 }), 'L4-9');
	assert.equal(blockButtonSubject({ line: 4, endLine: 9 }), 'plan lines 4 to 9');
	assert.equal(sourceLineLabel(5, 0), 'Comment on line 5');
	assert.equal(sourceLineLabel(5, 1), 'Line 5, 1 comment');
	assert.equal(sourceLineLabel(5, 3), 'Line 5, 3 comments');
});

test('the line under the toolbar names the file, and in the source view how to comment on a range', () => {
	assert.equal(planMetaLine('.agents/plans/p.md', 10, '5m ago', 'rendered'), '.agents/plans/p.md · 10 lines · edited 5m ago');
	assert.equal(planMetaLine('.agents/plans/p.md', 10, 'just now', 'source'), '.agents/plans/p.md · 10 lines · edited just now · click a line number to comment, shift+click another to comment on a range');
});

test('a click on a line number comments on that line; shift+click another line comments on the range from the first', () => {
	assert.deepEqual(sourceClick(null, 5, false), { key: 'plan:L5', anchor: 5 });
	assert.deepEqual(sourceClick(null, 5, true), { key: 'plan:L5', anchor: 5 }, 'shift with no start remembered');
	assert.deepEqual(sourceClick(5, 9, true), { key: 'plan:L5-9', anchor: null });
	assert.deepEqual(sourceClick(9, 5, true), { key: 'plan:L5-9', anchor: null }, 'upwards');
	assert.deepEqual(sourceClick(5, 5, true), { key: 'plan:L5', anchor: 5 }, 'the same line again');
	assert.deepEqual(sourceClick(5, 9, false), { key: 'plan:L9', anchor: 9 }, 'a plain click starts over');
});
