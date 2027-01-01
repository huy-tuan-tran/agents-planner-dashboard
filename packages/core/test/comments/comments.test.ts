// The pure fold and target helpers behind comments (packages/core/src/storage/comments-core.ts).
// comments.ts (list) and close.ts (resolve) run in e2e/comments/comments.test.ts.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { describeTarget, foldComments, isKnownTarget } from '@agent-planner/core/storage/comments-core.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const comment = (id: string, doc: string, text: string) => JSON.stringify({ type: 'comment', id, doc, block: 0, quote: '', text, at: '2026-01-01T00:00:00Z' });

test('foldComments: a reply is threaded under its comment in log order and changes no status; a reply to a missing comment is dropped; a direct note is born closed', () => {
	const log = [
		{ type: 'comment', id: 'c_1', doc: 'a.md', text: 'open one', at: 't1' },
		{ type: 'comment', id: 'c_d', kind: 'direct', doc: 'a.md', text: 'sent', at: 't1' },
		{ type: 'reply', id: 'c_1', replyId: 'r_1', text: 'first', by: 'brainstorm', at: 't2' },
		{ type: 'reply', id: 'c_1', replyId: 'r_2', text: 'second', by: 'sess-9', at: 't3', trace: 'tr_x' },
		{ type: 'reply', id: 'c_ghost', replyId: 'r_3', text: 'lost', by: 'x', at: 't4' },
		{ type: 'reply', id: 'c_d', replyId: 'r_4', text: 'answer', by: 'sess-9', at: 't5' },
	].map((record) => JSON.stringify(record)).join('\n');
	const [open, direct] = foldComments(log);
	assert.deepEqual([open?.status, open?.replies?.map((reply) => [reply.replyId, reply.by, reply.text, reply.trace])], ['open', [['r_1', 'brainstorm', 'first', undefined], ['r_2', 'sess-9', 'second', 'tr_x']]]);
	assert.deepEqual([direct?.status, direct?.replies?.length], ['resolved', 1]);
	assert.equal(foldComments(log).length, 2);
});

test('foldComments: resolve for an unknown id is ignored, bad lines skipped', () => {
	const raw = `${comment('c_1', 'x.md', 'a')}\n{bad\n${JSON.stringify({ type: 'resolve', id: 'ghost', note: 'n' })}\n${JSON.stringify({ type: 'resolve', id: 'c_1', note: 'n' })}\n`;
	const [first, ...rest] = foldComments(raw);
	const only = defined(first, 'the folded comment');
	assert.equal(rest.length, 0);
	assert.deepEqual([only.status, only.resolution], ['resolved', 'n']);
});

test('plan targets: whole file, single line and ranges validate against the plan length', () => {
	const known = { docNames: [], taskIds: [], findingCount: 0, planLineCount: 10 };
	for (const good of ['plan:file', 'plan:L1', 'plan:L10', 'plan:L3-7', 'plan:L10-10']) assert.ok(isKnownTarget(good, known), good);
	for (const bad of ['plan:L0', 'plan:L11', 'plan:L7-3', 'plan:L2-11', 'plan:L', 'plan:file2', 'plan:']) assert.ok(!isKnownTarget(bad, known), bad);
	assert.ok(!isKnownTarget('plan:file', { ...known, planLineCount: 0 }), 'no plan document, no plan comments');
	const lines = ['# Title', '', 'Some text here'];
	assert.equal(describeTarget('plan:file', {}, lines), 'the whole plan document');
	assert.equal(describeTarget('plan:L3', {}, lines), 'plan line 3: Some text here');
	assert.match(describeTarget('plan:L1-3', {}, lines), /^plan lines 1-3: # Title/);
});

test('isKnownTarget / describeTarget cover docs, tasks and findings', () => {
	const known = { docNames: ['a.md'], taskIds: ['0-1'], findingCount: 2 };
	assert.ok(isKnownTarget('a.md', known));
	assert.ok(isKnownTarget('state:tasks:0-1', known));
	assert.ok(isKnownTarget('state:findings:1', known));
	assert.ok(!isKnownTarget('state:findings:2', known));
	assert.ok(!isKnownTarget('state:tasks:9', known));
	assert.ok(!isKnownTarget('b.md', known));
	assert.ok(!isKnownTarget(undefined, known));
	const state = { tasks: [{ id: '0-1', title: 'T' }], findings: [{ title: 'F' }] };
	assert.equal(describeTarget('state:tasks:0-1', state), 'task 0-1: T');
	assert.equal(describeTarget('state:findings:0', state), 'finding #0: F');
	assert.match(describeTarget('state:tasks:zz', state), /no longer/);
});
