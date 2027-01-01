// `pending.ts add|edit --commits ... --worktree`: link the code a review item is about. The commits are checked in the project root and stored
// as full shas; the uncommitted diff is saved into the item's attachments folder so it does not move while the session keeps editing.

import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { formatCommitRefs, mapShas, parseCommitRefs, shasOf } from '@agent-planner/core/domain/commit-refs.ts';
import { writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';

export const WORKTREE_DIFF_NAME = 'worktree.diff';
/** A saved diff bigger than this is refused, not cut: a diff cut in the middle of a hunk would show lines that are not in the code. */
export const WORKTREE_DIFF_MAX_BYTES = 512 * 1024;
const GIT_OUTPUT_MAX = WORKTREE_DIFF_MAX_BYTES + 1024 * 1024;

const GIT_TIMEOUT_MS = 15000;

/** Why a git run that has no exit status ended: its output passed the buffer (the cap case), it ran out of time, or it never started. */
export type GitStop = 'over-buffer' | 'timed-out' | 'spawn-failed';

/** Null when git ran to an exit status. A signal with no error code is read as a timeout, the only other way spawnSync kills it. */
export function classifyGitStop(run: { status: number | null; error?: NodeJS.ErrnoException | undefined; signal?: string | null }): GitStop | null {
	if (run.status !== null) return null;
	if (run.error?.code === 'ENOBUFS') return 'over-buffer';
	if (run.error?.code === 'ETIMEDOUT' || (!run.error && run.signal)) return 'timed-out';
	return 'spawn-failed';
}

function git(root: string, args: readonly string[]): { status: number | null; stdout: Buffer; stop: GitStop | null } {
	// No fsmonitor and no hooks: a member repo's own config must not run a program for a read.
	const run = spawnSync('git', ['-C', root, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { maxBuffer: GIT_OUTPUT_MAX, timeout: GIT_TIMEOUT_MS, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
	return { status: run.status, stdout: run.stdout ?? Buffer.alloc(0), stop: classifyGitStop(run) };
}

/** The value to store in the item's `commits` field (full shas), or the reason the argument was refused. */
export function resolveCommits(repoRoot: string, raw: string): { ok: true; commits: string } | { ok: false; error: string } {
	const parsed = parseCommitRefs(raw);
	if (!parsed.ok) return parsed;
	const full = new Map<string, string>();
	for (const sha of shasOf(parsed.refs)) {
		// The sha passed the hex check, so it cannot start with a dash or name anything but an object.
		const run = git(repoRoot, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
		const resolved = run.stdout.toString('utf8').trim();
		if (run.stop) return { ok: false, error: `could not check commit ${sha} in ${repoRoot}: git ${run.stop === 'timed-out' ? 'timed out' : 'did not run'}` };
		if (run.status !== 0 || !/^[0-9a-f]{40,64}$/.test(resolved)) return { ok: false, error: `commit ${sha} does not exist in ${repoRoot} (a short sha that matches two commits is refused too)` };
		full.set(sha, resolved);
	}
	return { ok: true, commits: formatCommitRefs(mapShas(parsed.refs, (sha) => full.get(sha) ?? sha)) };
}

/** `git diff HEAD` (staged and unstaged changes of tracked files; untracked files are not in it), or why it cannot be saved. */
export function readWorktreeDiff(repoRoot: string): { ok: true; diff: Buffer } | { ok: false; error: string } {
	const run = git(repoRoot, ['diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames']);
	const tooLargeMessage = `the uncommitted diff is over the ${WORKTREE_DIFF_MAX_BYTES / 1024} KB cap: commit the work and link it with --commits instead`;
	// A diff past the output buffer kills git: that is the cap case too, not a git failure.
	if (run.stop === 'over-buffer') return { ok: false, error: tooLargeMessage };
	if (run.stop === 'timed-out') return { ok: false, error: `git took longer than ${GIT_TIMEOUT_MS / 1000} s to read the uncommitted diff in ${repoRoot}: try again, or commit the work and link it with --commits` };
	if (run.stop === 'spawn-failed') return { ok: false, error: 'could not run git (is it installed and on the PATH?)' };
	if (run.status !== 0) return { ok: false, error: `could not read the uncommitted diff in ${repoRoot} (is it a git checkout with a commit?)` };
	if (run.stdout.length === 0) return { ok: false, error: 'no uncommitted changes to tracked files (commit them and use --commits, or run git add -N <file> for a new file first)' };
	if (run.stdout.length > WORKTREE_DIFF_MAX_BYTES) return { ok: false, error: tooLargeMessage };
	return { ok: true, diff: run.stdout };
}

export function saveWorktreeDiff(folder: string, diff: Buffer): void {
	mkdirSync(folder, { recursive: true });
	writeFileAtomic(path.join(folder, WORKTREE_DIFF_NAME), diff);
}
