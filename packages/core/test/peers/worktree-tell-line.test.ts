// The `tell the user:` line after the counts line of a teardown (domain/worktree-line.ts): one plain sentence per worktree removed, kept or carded.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { shortKeepReason, tellUserLine } from '@agent-planner/core/domain/worktree-line.ts';
import type { TellEntry } from '@agent-planner/core/domain/worktree-line.ts';

const entry = (fields: Partial<TellEntry>): TellEntry => ({ path: '/repo/.claude/worktrees/nav', branch: 'b-nav', action: 'removed', reason: 'its task 1-1 is done or gone from the board; clean, nothing outside main', tasks: ['1-1'], ...fields });

describe('tellUserLine', () => {
	test('a removed worktree: folder name, branch and task, the branch kept', () => {
		assert.equal(tellUserLine([entry({})]), 'tell the user: worktree nav (branch b-nav) was removed with task 1-1; its branch is kept.');
	});

	test('several owner tasks are listed; no task leaves the clause out', () => {
		assert.match(tellUserLine([entry({ tasks: ['1-1', '1-2'] })]) ?? '', /was removed with tasks 1-1, 1-2; its branch is kept\.$/);
		assert.match(tellUserLine([entry({ tasks: [] })]) ?? '', /\(branch b-nav\) was removed; its branch is kept\.$/);
	});

	test('a kept worktree names its reason in a few words', () => {
		assert.equal(tellUserLine([entry({ action: 'kept', reason: 'it is locked (agent-planner: 1-1 [lease abc]): a live worker holds it' })]), 'tell the user: worktree nav (branch b-nav) was kept: a worker still holds it (locked).');
		assert.match(tellUserLine([entry({ action: 'kept', reason: 'its owner task is still running and its branch is not merged into main' })]) ?? '', /was kept: its task still runs\.$/);
	});

	test('a card names the card id and what the worktree holds', () => {
		const line = tellUserLine([entry({ action: 'card', card: 'q-7', reason: 'its task 1-3 is done or gone from the board, but it holds 1 commit not in main' })]);
		assert.equal(line, 'tell the user: worktree nav (branch b-nav) was kept because it holds 1 commit not in main; card q-7 asks you what to do.');
	});

	test('an earlier card is named again when the worktree is kept for it', () => {
		assert.equal(shortKeepReason('x, but it holds 1 commit not in main; card q-9 was filed 2026-12-17, so nothing more is filed'), 'it holds work that is not in main, and card q-9 asks you');
	});

	test('mixed entries make one line, in order; nothing to report (or only a dropped record) makes none', () => {
		const line = tellUserLine([entry({}), entry({ path: '/r/scratch', branch: 'b-scratch', action: 'kept', reason: 'it is locked: a live worker holds it' })]) ?? '';
		assert.ok(line.startsWith('tell the user: worktree nav'));
		assert.ok(line.includes(' worktree scratch (branch b-scratch) was kept: a worker still holds it (locked).'));
		assert.equal(line.split('\n').length, 1);
		assert.equal(tellUserLine([]), null);
		assert.equal(tellUserLine([entry({ action: 'dropped', reason: 'its folder is gone' })]), null);
	});
});
