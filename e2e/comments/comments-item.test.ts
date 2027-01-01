// `comments.ts list|resolve --item <id>`: the comments of one inbox item, including one in "Picked up (in progress)".
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';
import type { Comment } from '@agent-planner/core/types/comments.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = mkdtempSync(path.join(tmpdir(), 'dashboard-comments-item-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
const run = (script: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', script), '--plan', 'alpha', ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
const comment = (id: string, doc: string, extra: Record<string, unknown> = {}) => `${JSON.stringify({ type: 'comment', id, trace: 'tr_aaaaaaaa', doc, block: 0, quote: '', whole: true, text: `text ${id}`, at: '2026-10-13T00:00:00Z', ...extra })}\n`;

const addItem = (title: string) => captured(/added (\S+)/, run('pending.ts', 'add', 'review', title, '--body-file', path.join(base, 'b.md'), '--trace', 'new', '--root').stdout);
const toPickup = (id: string) => assert.ok(createPendingStore({ root: dir, useDb: false }).moveToPickup(id).ok);
const folded = async () => {
	const { foldComments } = await import('@agent-planner/core/storage/comments-core.ts');
	return Object.fromEntries(foldComments(readFileSync(path.join(dir, 'comments.jsonl'), 'utf8')).map((entry) => [entry.id, entry]));
};
// A folded comment by id; a missing one fails the test instead of reading as undefined.
const commentIn = (comments: Record<string, Comment>, id: string) => defined(comments[id], `comment ${id}`);
const archivedOf = (id: string) => createPendingStore({ root: dir, useDb: false }).scanWithArchive().find((item) => item.id === id);

test('close.ts resolve <item> closes the item and every open comment nested in it, and leaves other items alone', async () => {
	writeFileSync(path.join(base, 'b.md'), 'Body');
	const id = addItem('Look');
	const other = addItem('Other');
	appendFileSync(path.join(dir, 'comments.jsonl'), comment('c_1', `pending:${id}`) + comment('c_2', `pending:${id}`) + comment('c_3', `pending:${other}`));
	assert.match(run('close.ts', 'resolve', id, 'too early').stderr, /still waiting in Pending review/);
	toPickup(id);
	assert.equal(run('pending.ts', 'pickup', id, '--note', 'working').status, 0);
	const listed = run('comments.ts', 'list', '--item', id).stdout;
	assert.match(listed, /c_1/);
	assert.doesNotMatch(listed, /c_3/);

	const resolved = run('close.ts', 'resolve', id, 'done: fixed it', '--evidence', 'commit abc123');
	assert.equal(resolved.status, 0, resolved.stderr);
	assert.match(resolved.stdout, /resolved item .*archived, 2 open comments closed \(c_1, c_2\)/);
	const all = await folded();
	assert.deepEqual([commentIn(all, 'c_1').status, commentIn(all, 'c_1').resolution, commentIn(all, 'c_1').evidence], ['resolved', 'done: fixed it', ['commit abc123']]);
	assert.equal(commentIn(all, 'c_3').status, 'open');
	assert.deepEqual([archivedOf(id)?.status, archivedOf(id)?.outcome, archivedOf(id)?.reason], ['done', 'resolved', 'done: fixed it']);
	assert.match(run('close.ts', 'resolve', id, 'again').stderr, /already archived \(resolved\)/);
	assert.equal(run('close.ts', 'resolve', 'nope-nothing-x', 'x').status, 1);
	assert.equal(run('close.ts', 'resolve', id).status, 2);
});

test('reject <item> and followup <item> --to <item> close the item and its comments with their own outcome', async () => {
	const rejected = addItem('Reject me');
	const followed = addItem('Follow me');
	const target = addItem('Target');
	appendFileSync(path.join(dir, 'comments.jsonl'), comment('c_r1', `pending:${rejected}`) + comment('c_f1', `pending:${followed}`));
	toPickup(rejected);
	toPickup(followed);
	assert.equal(run('close.ts', 'reject', rejected).status, 2, 'a reason is required');
	assert.equal(run('close.ts', 'reject', rejected, '--reason', 'Out of scope').status, 0);
	assert.equal(run('close.ts', 'followup', followed).status, 2, '--to is required');
	assert.equal(run('close.ts', 'followup', followed, '--to', followed).status, 2, 'not itself');
	assert.equal(run('close.ts', 'followup', followed, '--to', 'no-such-item-xx').status, 1);
	assert.equal(run('close.ts', 'followup', followed, '--to', target, 'continues there').status, 0);
	const all = await folded();
	assert.deepEqual([commentIn(all, 'c_r1').outcome, commentIn(all, 'c_r1').resolution], ['rejected', 'Out of scope']);
	assert.deepEqual([commentIn(all, 'c_f1').outcome, commentIn(all, 'c_f1').followItem], ['followup', target]);
	assert.deepEqual([archivedOf(rejected)?.outcome, archivedOf(rejected)?.reason], ['rejected', 'Out of scope']);
	assert.deepEqual([archivedOf(followed)?.outcome, archivedOf(followed)?.reason], ['superseded', target]);
});

test('partial: --comment closes only those comments, each its own way, and the item stays in pickup until the call without --comment', async () => {
	const id = addItem('Partial');
	const target = addItem('Partial target');
	appendFileSync(path.join(dir, 'comments.jsonl'), comment('c_p1', `pending:${id}`) + comment('c_p2', `pending:${id}`) + comment('c_p3', `pending:${id}`) + comment('c_p4', `pending:${id}`));
	toPickup(id);
	const first = run('close.ts', 'resolve', id, '--comment', 'c_p1', 'fixed', '--evidence', 'commit 1');
	assert.equal(first.status, 0, first.stderr);
	assert.match(first.stdout, /resolved 1 comment \(c_p1\) of item .*stays in pickup with 3 open comments left/);
	assert.equal(run('close.ts', 'reject', id, '--comment', 'c_p2', '--reason', 'no').status, 0);
	assert.equal(run('close.ts', 'followup', id, '--comment', 'c_p3', '--to', target).status, 0);
	assert.match(run('close.ts', 'resolve', id, '--comment', 'c_p1', 'again').stderr, /already closed: c_p1/);
	assert.match(run('close.ts', 'resolve', id, '--comment', 'c_nope', 'x').stderr, /not a comment of/);
	let all = await folded();
	assert.deepEqual([commentIn(all, 'c_p1').outcome, commentIn(all, 'c_p2').outcome, commentIn(all, 'c_p3').outcome, commentIn(all, 'c_p4').status], [undefined, 'rejected', 'followup', 'open']);
	assert.equal(archivedOf(id)?.status, 'pickup', 'still in pickup');
	const last = run('close.ts', 'resolve', id, 'rest is done');
	assert.match(last.stdout, /archived, 1 open comment closed \(c_p4\)/);
	all = await folded();
	assert.equal(commentIn(all, 'c_p4').resolution, 'rest is done');
	assert.equal(archivedOf(id)?.status, 'done');
});

test('resolve with evidence, reject with a reason, follow-up with a linked item: three outcomes on one status', async () => {
	const { foldComments } = await import('@agent-planner/core/storage/comments-core.ts');
	const body = path.join(base, 'b3.md');
	writeFileSync(body, 'Body');
	const added = (title: string) => captured(/added (\S+)/, run('pending.ts', 'add', 'review', title, '--body-file', body, '--trace', 'new', '--root').stdout);
	const item = added('Outcome host');
	const next = added('Outcome follow-up');
	appendFileSync(path.join(dir, 'comments.jsonl'), comment('c_o1', `pending:${item}`) + comment('c_o2', `pending:${item}`) + comment('c_o3', `pending:${item}`) + comment('c_o4', `pending:${item}`));
	const resolved = run('close.ts', 'resolve', 'c_o1', 'fixed', '--evidence', 'commit abc123', '--evidence', 'reports/20261014-x.md');
	assert.equal(resolved.status, 0, resolved.stderr);
	assert.equal(run('close.ts', 'reject', 'c_o2').status, 2, 'a reason is required');
	assert.equal(run('close.ts', 'reject', 'c_o2', '--reason', 'Out of scope for this migration').status, 0);
	assert.equal(run('close.ts', 'followup', 'c_o3').status, 2, 'an item is required');
	assert.equal(run('close.ts', 'followup', 'c_o3', '--item', 'no-such-item-xx').status, 1);
	const followed = run('close.ts', 'followup', 'c_o3', '--item', next, 'handled there');
	assert.equal(followed.status, 0, followed.stderr);
	assert.match(run('close.ts', 'reject', 'c_o2', '--reason', 'again').stderr, /already closed \(rejected\)/);
	assert.equal(run('close.ts', 'resolve', 'c_o4', 'x', '--evidence', 'e'.repeat(301)).status, 2);

	const folded = Object.fromEntries(foldComments(readFileSync(path.join(dir, 'comments.jsonl'), 'utf8')).map((entry) => [entry.id, entry]));
	assert.deepEqual([commentIn(folded, 'c_o1').status, commentIn(folded, 'c_o1').outcome, commentIn(folded, 'c_o1').evidence], ['resolved', undefined, ['commit abc123', 'reports/20261014-x.md']]);
	assert.deepEqual([commentIn(folded, 'c_o2').status, commentIn(folded, 'c_o2').outcome, commentIn(folded, 'c_o2').resolution], ['resolved', 'rejected', 'Out of scope for this migration']);
	assert.deepEqual([commentIn(folded, 'c_o3').status, commentIn(folded, 'c_o3').outcome, commentIn(folded, 'c_o3').followItem, commentIn(folded, 'c_o3').resolution], ['resolved', 'followup', next, 'handled there']);
	assert.equal(commentIn(folded, 'c_o4').status, 'open');
	const listed = run('comments.ts', 'list', '--all').stdout;
	assert.match(listed, /\[resolved\] c_o1[\s\S]*evidence: commit abc123/);
	assert.match(listed, /\[rejected\] c_o2/);
	assert.match(listed, new RegExp(`\\[followup\\] c_o3[\\s\\S]*follow-up item: ${next}`));
});

test('the cleanup flow: answer each comment (one new review reused for several), then close the item with a report', async () => {
	const id = addItem('Cleanup flow');
	const next = addItem('Cleanup follow-up');
	appendFileSync(path.join(dir, 'comments.jsonl'), ['c_k1', 'c_k2', 'c_k3', 'c_k4', 'c_k5'].map((cid) => comment(cid, `pending:${id}`)).join(''));
	toPickup(id);
	assert.match(run('pending.ts', 'done', id).stderr, /5 comments are still open on .*c_k1, c_k2, c_k3, c_k4, c_k5/, 'the item cannot close while comments are open');
	assert.equal(run('close.ts', 'resolve', 'c_k1', 'fixed', '--evidence', 'commit 9f8e7d').status, 0);
	assert.equal(run('close.ts', 'reject', 'c_k2', '--reason', 'Out of scope').status, 0);
	const both = run('close.ts', 'followup', 'c_k3', 'c_k4', '--to', next, 'tracked there');
	assert.equal(both.status, 0, both.stderr);
	assert.match(both.stdout, /closed as follow-up -> .* 2 comments \(c_k3, c_k4\)/);
	assert.match(run('close.ts', 'resolve', 'c_k5').stderr, /usage: close\.ts resolve <comment id>/, 'resolve needs a note');
	assert.match(run('close.ts', 'followup', 'c_k5').stderr, /usage: close\.ts followup <comment id>/, 'followup needs --to');
	assert.match(run('close.ts', 'reject', 'c_k1', '--reason', 'late').stderr, /already closed \(resolved\)/);
	assert.match(run('close.ts', 'done', id).stderr, /1 comment is still open on .*c_k5/);
	assert.equal(run('close.ts', 'followup', 'c_k5', '--to', next).status, 0, 'one new review serves several comments, across calls too');
	const all = await folded();
	assert.deepEqual(['c_k3', 'c_k4', 'c_k5'].map((cid) => all[cid]?.followItem), [next, next, next]);
	const closed = run('close.ts', 'done', id, 'all handled');
	assert.equal(closed.status, 0, closed.stderr);
	assert.match(closed.stdout, /done .*: 1 resolved, 1 rejected, 3 follow-up · all handled/);
	const item = defined(archivedOf(id), 'item');
	assert.deepEqual([item.status, item.outcome, item.reason], ['done', 'closed', '1 resolved, 1 rejected, 3 follow-up · all handled']);
	const bare = addItem('No comments');
	toPickup(bare);
	assert.match(run('pending.ts', 'done', bare).stdout, /done .*: no comments/);
});

test('comments.ts reply threads an answer under a comment without closing it; list shows it; it needs a session and a known comment', async () => {
	appendFileSync(path.join(dir, 'comments.jsonl'), comment('c_reply', 'state:tasks:a-1', { kind: 'direct' }));
	assert.match(run('comments.ts', 'reply', 'c_ghost', 'x', '--session', 'sess-1').stderr, /unknown comment id/);
	assert.match(run('comments.ts', 'reply', 'c_reply').stderr, /usage: comments\.ts reply/);
	const replied = run('comments.ts', 'reply', 'c_reply', 'Done: the padding is back.', '--session', 'sess-1');
	assert.equal(replied.status, 0, replied.stderr);
	const thread = commentIn(await folded(), 'c_reply');
	assert.deepEqual([thread.status, thread.replies?.map((reply) => [reply.by, reply.text, reply.trace])], ['resolved', [['sess-1', 'Done: the padding is back.', 'tr_aaaaaaaa']]]);
	assert.match(run('comments.ts', 'list', '--all').stdout, /reply \(sess-1\): Done: the padding is back\./);
});
