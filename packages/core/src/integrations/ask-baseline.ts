// The repo's state when an ask was added (`ask.ts add`, the page's Ask button; an ask moved from Pending review gets it when it moves): HEAD and a
// digest of the working tree. `ask.ts answer` and `pending.ts pickup` read the repo again and refuse once either differs, so an answer is always
// about the repo as it was when the ask began (read only). The digest is the file list git reports (tracked, and untracked but not ignored) with each
// file's size and mtime, never a diff and never `git status`: the dashboard server computes it too, so every git call is hardened (no fsmonitor, no
// untracked cache, no optional locks, no system config, a bare environment, a timeout, a count cap and an output cap).
// The data folder is left out when it sits inside the repo: the CLIs write there on every command.
// Cooperative like the rest of the ask guard: a session that edits files and then their mtimes back, or runs git with its own GIT_DIR, is not caught.

import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { BASELINE_STATUS_UNKNOWN, isPartialBaseline, isUnreadBaseline } from '../domain/ask.ts';
import { repoPath } from '../storage/project-repos.ts';

const NONE = 'none';
const LARGE = 'unknown-large';
/** The baseline of an ask whose repo is not on disk: nothing can be compared, so an answer and a pickup refuse. */
export const MISSING_REPO_BASELINE = 'missing-repo';
const GIT_TIMEOUT_MS = 5000;
const FILES_MAX = 50_000;
const LIST_OUTPUT_MAX = 8 * 1024 * 1024;
const HEAD_OUTPUT_MAX = 256;
const GIT_FLAGS = ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false'];
const gitEnv = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH ?? '', GIT_OPTIONAL_LOCKS: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' });

/**
 * The folder a baseline is read in, the same choice for the server and the CLIs: the ask's own repo (a name the project lists), else `fallback`
 * (the dashboard's home repo: the server's `repoRoot`, a CLI's DASHBOARD_REPO_ROOT). null when the ask names a repo that is not on disk: no silent
 * fallback to the home repo.
 */
export function askRepoFolder({ base, scope, repo, fallback, env }: { base: string; scope: string; repo?: string | undefined; fallback: string; env?: NodeJS.ProcessEnv }): string | null {
	return repo ? repoPath(base, scope, repo, env) : fallback;
}

/** The part of the data folder's path to leave out, relative to the repo, or '' when it is not inside it. */
function excludedPrefix(repoRoot: string, dataFolder: string): string {
	const relative = path.relative(repoRoot, dataFolder);
	return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? '' : relative;
}

const listedFiles = (output: string, excluded: string): string[] =>
	output.split('\0').filter((file) => file !== '' && !(excluded && (file === excluded || file.startsWith(`${excluded}${path.sep}`))));

/** One line per file, in git's order: tracked first, then untracked. The same text from the sync and the async reader. */
const digestLine = (kind: string, file: string, size: number | string, mtime: number | string): string => `${kind}\0${file}\0${size}\0${mtime}\n`;
const digestOf = (lines: string[]): string => createHash('sha256').update(lines.join('')).digest('hex').slice(0, 16);

/** What a git read gave: its output, `overflow` (more than the output cap) or `failed` (an error, a timeout, a non-zero exit). */
export type GitRead = { out: string } | 'overflow' | 'failed';

function gitSync(repoRoot: string, args: string[], maxBuffer: number): GitRead {
	const run = spawnSync('git', [...GIT_FLAGS, '-C', repoRoot, ...args], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer, env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
	if ((run.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS') return 'overflow';
	return run.status === 0 ? { out: run.stdout } : 'failed';
}

function gitAsync(repoRoot: string, args: string[], outputMax: number): Promise<GitRead> {
	return new Promise((resolve) => {
		let out = '';
		let settled = false;
		const done = (value: GitRead) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};
		try {
			const child = spawn('git', [...GIT_FLAGS, '-C', repoRoot, ...args], { stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_TIMEOUT_MS, env: gitEnv() });
			child.stdout.on('data', (chunk: Buffer) => {
				out += chunk.toString('utf8');
				if (out.length > outputMax) {
					child.kill();
					done('overflow');
				}
			});
			child.on('error', () => done('failed'));
			child.on('close', (code) => done(code === 0 ? { out } : 'failed'));
		} catch {
			done('failed');
		}
	});
}

const headOf = (read: GitRead): string | null => (typeof read === 'object' && /^[0-9a-f]{40}$/.test(read.out.trim()) ? read.out.trim() : null);

/** The two listings as lists, or the baseline's digest word when one cannot be had: any overflow is `unknown-large`, else any failure is `unknown` (completable). */
export function listings(tracked: GitRead, untracked: GitRead, excluded: string): { files: ['T' | 'U', string[]][]; count: number } | { word: string } {
	if (tracked === 'overflow' || untracked === 'overflow') return { word: LARGE };
	if (typeof tracked !== 'object' || typeof untracked !== 'object') return { word: BASELINE_STATUS_UNKNOWN };
	const [trackedFiles, untrackedFiles] = [listedFiles(tracked.out, excluded), listedFiles(untracked.out, excluded)];
	return { files: [['T', trackedFiles], ['U', untrackedFiles]], count: trackedFiles.length + untrackedFiles.length };
}

/** `<HEAD sha> <first 16 hex of the working-tree digest>`; `<HEAD> unknown-large` past the caps; `none none` when the folder is not a git checkout. */
export function repoBaseline(repoRoot: string, dataFolder: string, { filesMax = FILES_MAX }: { filesMax?: number } = {}): string {
	const head = headOf(gitSync(repoRoot, ['rev-parse', 'HEAD'], HEAD_OUTPUT_MAX));
	if (!head) return `${NONE} ${NONE}`;
	const excluded = excludedPrefix(repoRoot, dataFolder);
	const tracked = gitSync(repoRoot, ['ls-files', '-z'], LIST_OUTPUT_MAX);
	const untracked = gitSync(repoRoot, ['ls-files', '-z', '--others', '--exclude-standard'], LIST_OUTPUT_MAX);
	const listed = listings(tracked, untracked, excluded);
	if ('word' in listed) return `${head} ${listed.word}`;
	const { files, count } = listed;
	if (count > filesMax) return `${head} ${LARGE}`;
	const lines: string[] = [];
	for (const [kind, names] of files) {
		for (const file of names) {
			try {
				const info = statSync(path.join(repoRoot, file));
				lines.push(digestLine(kind, file, info.size, info.mtimeMs));
			} catch {
				lines.push(digestLine(kind, file, 'missing', 'missing'));
			}
		}
	}
	return `${head} ${digestOf(lines)}`;
}

/**
 * The same baseline for the dashboard server: async, the same hardened git calls (HEAD and two `ls-files`), `fs.stat` in node, and never `git status`
 * or a diff. `<HEAD> unknown` when the listing fails or times out (the first pickup completes it); `unknown-large` past the caps.
 */
export async function repoBaselineAsync(repoRoot: string, dataFolder: string, { filesMax = FILES_MAX }: { filesMax?: number } = {}): Promise<string> {
	const head = headOf(await gitAsync(repoRoot, ['rev-parse', 'HEAD'], HEAD_OUTPUT_MAX));
	if (!head) return `${NONE} ${NONE}`;
	const excluded = excludedPrefix(repoRoot, dataFolder);
	const tracked = await gitAsync(repoRoot, ['ls-files', '-z'], LIST_OUTPUT_MAX);
	const untracked = await gitAsync(repoRoot, ['ls-files', '-z', '--others', '--exclude-standard'], LIST_OUTPUT_MAX);
	const listed = listings(tracked, untracked, excluded);
	if ('word' in listed) return `${head} ${listed.word}`;
	const { files, count } = listed;
	if (count > filesMax) return `${head} ${LARGE}`;
	const lines: string[] = [];
	for (const [kind, names] of files) {
		for (const file of names) {
			try {
				const info = await stat(path.join(repoRoot, file));
				lines.push(digestLine(kind, file, info.size, info.mtimeMs));
			} catch {
				lines.push(digestLine(kind, file, 'missing', 'missing'));
			}
		}
	}
	return `${head} ${digestOf(lines)}`;
}

/** The baseline of `folder` now (sync, for the CLIs), or the missing-repo marker when the ask's repo is not on disk. */
export const currentBaseline = (folder: string | null, dataFolder: string): string => (folder === null ? MISSING_REPO_BASELINE : repoBaseline(folder, dataFolder));

/** The baseline the server records for `folder` (async), or the missing-repo marker. */
export const recordedBaseline = (folder: string | null, dataFolder: string): Promise<string> => (folder === null ? Promise.resolve(MISSING_REPO_BASELINE) : repoBaselineAsync(folder, dataFolder));

const MISSING_PROBLEM = 'the repo this ask names is not on disk (it is missing from the project, or its folder is gone): the repo state cannot be compared, so the ask cannot be answered read only. Fix the project repos, or ask the user to discard it';
const LARGE_PROBLEM = `this repo is too large to check that the answer changed nothing (over ${FILES_MAX} files); answer by comment instead`;
const UNREADABLE_PROBLEM = 'the repo state of this ask cannot be read as a real fingerprint (it is not a git checkout, or git could not list its files in time): the answer cannot be checked to have changed nothing, so it is refused. Answer by comment instead';
const PARTIAL_PROBLEM = 'the baseline of this ask holds only HEAD (the page could not list the files): run `pending.ts pickup <id> --note "<what I am doing>"` first, so the working tree it started from is recorded too';

/** A baseline that is a real fingerprint: a 40-hex HEAD and a 16-hex digest. Every other value is a sentinel and never counts as a match. */
export const isFingerprint = (baseline: string | undefined): boolean => /^[0-9a-f]{40} [0-9a-f]{16}$/.test(baseline ?? '');
const digestWord = (baseline: string | undefined): string => (baseline ?? '').split(' ')[1] ?? '';

/**
 * Why an answer is refused, or null when the repo is as it was when the ask was added. Fails closed: a missing repo, an over-large repo, a HEAD-only
 * baseline, and any baseline or current state that is not a real fingerprint (`none none`, a partial) refuse, even when the two strings are equal.
 */
export function baselineProblem({ recorded, now }: { recorded: string | undefined; now: string }): string | null {
	if (!recorded || (isUnreadBaseline(recorded) && isFingerprint(now))) return 'no baseline recorded for this ask (it was moved from Pending review): run `pending.ts pickup <id> --note "<what I am doing>"` first, so the repo state it started from is known';
	if (recorded === MISSING_REPO_BASELINE || now === MISSING_REPO_BASELINE) return MISSING_PROBLEM;
	if (digestWord(recorded) === LARGE || digestWord(now) === LARGE) return LARGE_PROBLEM;
	if (isPartialBaseline(recorded)) return PARTIAL_PROBLEM;
	if (!isFingerprint(recorded) || !isFingerprint(now)) return UNREADABLE_PROBLEM;
	if (recorded === now) return null;
	const [headThen, treeThen] = recorded.split(' ');
	const [headNow, treeNow] = now.split(' ');
	const changes = [headThen !== headNow ? `HEAD ${headThen?.slice(0, 9)} -> ${headNow?.slice(0, 9)}` : '', treeThen !== treeNow ? 'the working tree differs' : ''].filter(Boolean);
	return `the repo changed since this ask was added (${changes.join('; ')}): an ask is answered read only. Put the work in a task (the user's words and \`ask.ts transform\`), or undo the change`;
}

/**
 * What a pickup records. Fails closed like `baselineProblem`: it refuses a missing or over-large repo and a current state that is not a real
 * fingerprint (so a partial is never replaced by a partial). A HEAD-only baseline is completed with the state of now when HEAD is the same; a complete
 * one is confirmed when the repo is as it was; no baseline at all gets the one of now.
 */
export function pickupBaseline({ recorded, now }: { recorded: string | undefined; now: string }): { baseline: string } | { problem: string } {
	if (recorded === MISSING_REPO_BASELINE || now === MISSING_REPO_BASELINE) return { problem: MISSING_PROBLEM };
	if (digestWord(recorded) === LARGE || digestWord(now) === LARGE) return { problem: LARGE_PROBLEM };
	if (!isFingerprint(now)) return { problem: UNREADABLE_PROBLEM };
	// No baseline, or one that records no state (`none none`: the add-time read could not see `.git`, as a card profile's sandbox cannot): the first pickup records the repo as it is now.
	if (!recorded || isUnreadBaseline(recorded)) return { baseline: now };
	if (isPartialBaseline(recorded)) {
		const headThen = recorded.split(' ')[0];
		const headNow = now.split(' ')[0];
		if (headThen !== headNow) return { problem: `the repo changed since this ask was added (HEAD ${headThen?.slice(0, 9)} -> ${headNow?.slice(0, 9)}): the baseline cannot be completed, so the ask cannot be answered read only. Put the work in a task (the user's words and \`ask.ts transform\`), or undo the change` };
		return { baseline: now };
	}
	const problem = baselineProblem({ recorded, now });
	return problem ? { problem } : { baseline: recorded };
}
