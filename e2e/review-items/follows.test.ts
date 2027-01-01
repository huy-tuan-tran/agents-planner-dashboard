// `pending.ts add --follows <item id>`: a follow-up review linked to the item it follows, continuing that item's trace.
import assert from 'node:assert/strict';
import * as fsSync from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { captured, defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const base = mkdtempSync(path.join(tmpdir(), 'dashboard-follows-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
// pending.ts add prints `added <id>  (trace <trace>)`.
const addedItem = (stdout: string) => ({ id: captured(/added (\S+)  \(trace (\S+)\)/, stdout, 1), trace: captured(/added (\S+)  \(trace (\S+)\)/, stdout, 2) });
const run = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/pending.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });

test('--follows links the new item to the picked-up one, shares its trace, and satisfies the pickup rule', () => {
	writeFileSync(path.join(base, 'b.md'), 'Body');
	const first = addedItem(run('add', 'review', 'First', '--body-file', path.join(base, 'b.md'), '--trace', 'new').stdout);
	const store = createPendingStore({ root: dir, useDb: false });
	assert.ok(store.moveToPickup(first.id).ok);
	assert.equal(run('add', 'review', 'Bare', '--body-file', path.join(base, 'b.md'), '--trace', 'new').status, 2, 'the pickup rule still applies without --follows');
	const out = run('add', 'review', 'Second', '--body-file', path.join(base, 'b.md'), '--follows', first.id);
	assert.equal(out.status, 0, out.stderr);
	const second = addedItem(out.stdout);
	assert.equal(second.trace, first.trace, 'same trace');
	const items = store.scanWithArchive();
	assert.equal(items.find((item) => item.id === second.id)?.follows, first.id);
	assert.equal(items.find((item) => item.id === first.id)?.follows, '');
	assert.match(readTraceEvents(dir).find((event) => event.target === `pending:${second.id}`)?.detail ?? '', /follows up item/);
	assert.equal(run('add', 'review', 'X', '--body-file', path.join(base, 'b.md'), '--follows', 'no-such-item-xx').status, 1);
	assert.equal(run('add', 'review', 'Y', '--body-file', path.join(base, 'b.md'), '--follows', first.id, '--trace', 'tr_otherother1').status, 2);
});

test('--follows is refused while the followed item has an open comment, and lists the close commands', async () => {
	const { foldComments } = await import('@agent-planner/core/storage/comments-core.ts');
	const { appendFileSync, existsSync, readFileSync } = await import('node:fs');
	const add = (title: string, ...extra: string[]) => addedItem(run('add', 'review', title, '--body-file', path.join(base, 'b.md'), ...extra).stdout);
	const old = add('Old review', '--trace', 'new', '--root');
	const store = createPendingStore({ root: dir, useDb: false });
	assert.ok(store.moveToPickup(old.id).ok);
	assert.equal(run('pickup', old.id, '--note', 'working').status, 0);
	appendFileSync(path.join(dir, 'comments.jsonl'), `${JSON.stringify({ type: 'comment', id: 'c_s1', trace: old.trace, doc: `pending:${old.id}`, block: 0, quote: '', whole: true, text: 'still open', at: '2026-10-14T00:00:00Z' })}\n`);
	const refused = run('add', 'review', 'New review', '--body-file', path.join(base, 'b.md'), '--follows', old.id);
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /still has 1 open comment/);
	for (const kind of ['resolve', 'reject', 'followup']) assert.match(refused.stderr, new RegExp(`close\\.ts" --plan alpha ${kind} c_s1`));
	assert.ok(existsSync(path.join(dir, 'pickup', `${old.id}.md`)), 'the item stays in pickup');
	assert.ok(!store.scanWithArchive().some((item) => item.title === 'New review'), 'nothing was written');
	const open = () => defined(foldComments(readFileSync(path.join(dir, 'comments.jsonl'), 'utf8')).find((entry) => entry.id === 'c_s1'), 'comment');
	assert.equal(open().status, 'open', 'the comment stays open');
	const answered = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/close.ts'), '--plan', 'alpha', 'resolve', 'c_s1', 'done it', '--evidence', 'x', '--trace', old.trace], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'sess-1' } });
	assert.equal(answered.status, 0, answered.stderr);
	const out = run('add', 'review', 'New review', '--body-file', path.join(base, 'b.md'), '--follows', old.id);
	assert.equal(out.status, 0, out.stderr);
	const next = captured(/added (\S+)/, out.stdout);
	assert.match(out.stdout, /superseded .*left Picked up, archived/);
	assert.ok(!existsSync(path.join(dir, 'pickup', `${old.id}.md`)));
	const archived = defined(store.scanWithArchive().find((item) => item.id === old.id), 'archived');
	assert.deepEqual([archived.status, archived.outcome, archived.reason], ['done', 'superseded', next]);
	assert.notEqual(open().outcome, 'followup', 'the answered comment keeps its own outcome');
	assert.ok(readTraceEvents(dir).some((event) => event.action === 'item.supersede' && event.target === `pending:${old.id}`));
});

test('--follows is refused for an item still in Pending review, and the message names the edit command', () => {
	const { existsSync } = fsSync;
	const first = captured(/added (\S+)/, run('add', 'review', 'Waiting for the user', '--body-file', path.join(base, 'b.md'), '--trace', 'new', '--root').stdout);
	const refused = run('add', 'review', 'Another', '--body-file', path.join(base, 'b.md'), '--follows', first);
	assert.equal(refused.status, 2);
	assert.match(refused.stderr, /still in Pending review: do not add a follow-up/);
	assert.match(refused.stderr, new RegExp(`pending\\.ts" --plan alpha edit ${first} --body-file <path> --trace new`));
	assert.ok(existsSync(path.join(dir, 'pending', `${first}.md`)), 'the item is untouched');
	assert.ok(!createPendingStore({ root: dir, useDb: false }).scanWithArchive().some((item) => item.title === 'Another'), 'no new item was created');
});
