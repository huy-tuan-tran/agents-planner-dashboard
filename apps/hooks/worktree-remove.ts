#!/usr/bin/env bun
// Claude Code WorktreeRemove hook: removes a worktree worktree-create.ts made. It touches only a path under <main checkout>/.claude/worktrees/
// (anything else is refused with exit 1, nothing deleted), removes the worktree with `git worktree remove --force`, and deletes its branch
// (worktree-<name>) only when `git branch -d` finds it merged; an unmerged branch is kept and named on stderr, because Claude Code does not
// delete the branch of a hook-made worktree and a branch with work on it must outlive the folder. A path that is already gone exits 0.

import { existsSync } from 'node:fs';
import { gitCheckoutOf } from '@agent-planner/core/storage/locations.ts';
import { fail, git, isManagedWorktreePath, ownBranchOf, readStdin, readWorktreeInput, say } from './src/agent-worktree.ts';

const input = readWorktreeInput(readStdin());
const start = input.cwd || process.cwd();
const root = (gitCheckoutOf(start) ?? fail(`${start} is not in a git checkout: nothing removed`)).mainCheckout;
if (!isManagedWorktreePath(root, input.worktreePath)) fail(`refusing to remove ${JSON.stringify(input.worktreePath)}: it is not a folder under ${root}/.claude/worktrees/`);

const present = existsSync(input.worktreePath);
const branch = present ? ownBranchOf(input.worktreePath, git(input.worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim()) : null;
if (present) {
	const removed = git(root, 'worktree', 'remove', '--force', input.worktreePath);
	if (removed.status !== 0 && existsSync(input.worktreePath)) fail(`git worktree remove failed: ${removed.stderr.trim() || `exit ${removed.status}`}`);
}
git(root, 'worktree', 'prune');
if (branch) {
	const deleted = git(root, 'branch', '-d', branch);
	say(deleted.status === 0 ? `removed ${input.worktreePath} and its merged branch ${branch}` : `removed ${input.worktreePath}; kept branch ${branch}: it is not merged into the main checkout's HEAD`);
} else say(`removed ${input.worktreePath}`);
