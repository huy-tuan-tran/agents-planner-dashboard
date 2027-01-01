// Read-only git for the Changes views: fixed commands run in the home repo, or in a member repo a review item names, no shell, and a sha only after commit-refs.ts checked its shape.
// Output is capped: a diff past the cap is answered with its file list (`--numstat`) and a flag, never with the whole text.

import { execFile } from 'node:child_process';
import { COMMIT_SHA_RE, type CommitRefs } from '@agent-planner/core/domain/commit-refs.ts';
import { DEFAULT_DIFF_LIMITS, parseNumstat, parseUnifiedDiff, type DiffFile } from './unified-diff.ts';

const GIT_TIMEOUT_MS = 8000;
/** The most diff text one git call may print before the answer falls back to a file list. */
export const DIFF_BYTES_PER_CALL = 1024 * 1024;
/** The most diff text one answer reads over all its calls. */
export const DIFF_BYTES_TOTAL = 2 * 1024 * 1024;
export const COMMITS_LISTED_MAX = 50;

const FIELD = '\x1f';
const LOG_FORMAT = `%H${FIELD}%s${FIELD}%an${FIELD}%aI`;
/** Flags every diff-printing call carries: no external diff driver or textconv program from the repo's config, no colors, a merge against its first parent. */
const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-color', '-m', '--first-parent'];

export interface CommitInfo {
	sha: string;
	subject: string;
	author: string;
	date: string;
	/** The repo's name, on a commit listed for a project of several repos. */
	repo?: string;
}

/** Where a file's changes came from: a commit's sha, `range`, `worktree` (a saved uncommitted diff) or `session` (what a chat's Edits changed). */
export type ChangeFile = DiffFile & { source: string; repo?: string };

export interface ChangesPayload {
	files: ChangeFile[];
	commits: CommitInfo[];
	/** A chat of a project with several repos: the repo names in the order the project lists them, for the page to group by. Absent otherwise. */
	repos?: string[];
	/** True when some diff was too big to show: its files are listed with counts and no hunks. */
	tooLarge: boolean;
	/** True when a limit cut the files, the lines or a line. */
	truncated: boolean;
	/** What could not be read (a commit that is gone, a missing saved diff), for the page to say. */
	problems: string[];
}

type GitRun = { ok: true; stdout: string } | { ok: false; tooLarge: boolean };

/** A member repo is someone else's checkout, so its config must not start a filesystem-monitor program; log, show and diff need none in any repo. */
const NO_FSMONITOR = ['-c', 'core.fsmonitor=false'];

function gitText(args: readonly string[], cwd: string, maxBuffer = DIFF_BYTES_PER_CALL): Promise<GitRun> {
	return new Promise((resolve) => {
		execFile('git', [...NO_FSMONITOR, ...args], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (err, stdout) => {
			if (!err) return resolve({ ok: true, stdout });
			resolve({ ok: false, tooLarge: 'code' in err && err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
		});
	});
}

function parseLog(stdout: string): CommitInfo[] {
	return stdout
		.split('\n')
		.map((line) => line.split(FIELD))
		.flatMap(([sha, subject, author, date]) => (sha && COMMIT_SHA_RE.test(sha) ? [{ sha, subject: subject ?? '', author: author ?? '', date: date ?? '' }] : []));
}

/**
 * The full sha of the commit a 7 to 40 hex prefix names, or null: `git rev-parse --verify --end-of-options <prefix>^{commit}`, and the answer must itself start with the
 * prefix, so a branch, tag or stash named like a sha that points at another commit cannot stand in for it.
 */
export async function resolveCommit(prefix: string, cwd: string): Promise<string | null> {
	if (!COMMIT_SHA_RE.test(prefix)) return null;
	const run = await gitText(['rev-parse', '--verify', '--end-of-options', `${prefix}^{commit}`], cwd, 4096);
	const full = run.ok ? run.stdout.trim() : '';
	return COMMIT_SHA_RE.test(full) && full.startsWith(prefix) ? full : null;
}

/** One commit's sha, subject, author and date, or null when the repo has no such commit. */
export async function commitInfo(sha: string, cwd: string): Promise<CommitInfo | null> {
	if (!COMMIT_SHA_RE.test(sha)) return null;
	const run = await gitText(['log', '-1', `--format=${LOG_FORMAT}`, sha, '--'], cwd, 64 * 1024);
	return run.ok ? (parseLog(run.stdout)[0] ?? null) : null;
}

/** The commits `from..to` holds, newest first. */
async function commitsOfRange(from: string, to: string, cwd: string): Promise<CommitInfo[]> {
	const run = await gitText(['log', `-n${COMMITS_LISTED_MAX}`, `--format=${LOG_FORMAT}`, `${from}..${to}`, '--'], cwd, 256 * 1024);
	return run.ok ? parseLog(run.stdout) : [];
}

/** The commits made at or after `sinceIso`, newest first (the chat's own commits). `sinceIso` is a date this server read, never a request value. */
export async function commitsSince(sinceIso: string, cwd: string): Promise<CommitInfo[]> {
	if (!Number.isFinite(Date.parse(sinceIso))) return [];
	const run = await gitText(['log', `-n${COMMITS_LISTED_MAX}`, `--since=${new Date(sinceIso).toISOString()}`, `--format=${LOG_FORMAT}`, '--'], cwd, 256 * 1024);
	return run.ok ? parseLog(run.stdout) : [];
}

/** Each repo's commits since `sinceIso` (see commitsSince), every commit tagged with its repo's name, in the order of `repos`. A repo whose folder cannot be read lists none. */
export async function commitsSinceInRepos(sinceIso: string, repos: readonly { name: string; path: string }[]): Promise<CommitInfo[]> {
	const perRepo = await Promise.all(repos.map(async (repo) => (await commitsSince(sinceIso, repo.path)).map((commit) => ({ ...commit, repo: repo.name }))));
	return perRepo.flat();
}

/** Reads one diff command's text as files: the hunks when it fits what is left of the budget, else the file list. */
async function readDiff(diffArgs: readonly string[], numstatArgs: readonly string[], source: string, budget: { left: number }, into: ChangesPayload, cwd: string): Promise<void> {
	const run = budget.left > 0 ? await gitText(diffArgs, cwd, Math.min(DIFF_BYTES_PER_CALL, budget.left)) : { ok: false as const, tooLarge: true };
	if (run.ok) {
		budget.left -= Buffer.byteLength(run.stdout);
		const parsed = parseUnifiedDiff(run.stdout, DEFAULT_DIFF_LIMITS);
		into.files.push(...parsed.files.map((file) => ({ ...file, source })));
		into.truncated ||= parsed.truncated;
		return;
	}
	if (!run.tooLarge) {
		into.problems.push(`git could not read the changes of ${source}`);
		return;
	}
	into.tooLarge = true;
	const list = await gitText(numstatArgs, cwd, DIFF_BYTES_PER_CALL);
	if (!list.ok) {
		into.problems.push(`the changes of ${source} are too large to show`);
		return;
	}
	const parsed = parseNumstat(list.stdout, DEFAULT_DIFF_LIMITS);
	into.files.push(...parsed.files.map((file) => ({ ...file, source })));
	into.truncated ||= parsed.truncated;
}

/** The changes of the commits an item names, read in the repo at `cwd`: each commit's own diff, or the diff of a range. */
export async function changesOfRefs(refs: CommitRefs, cwd: string): Promise<ChangesPayload> {
	const payload: ChangesPayload = { files: [], commits: [], tooLarge: false, truncated: false, problems: [] };
	const budget = { left: DIFF_BYTES_TOTAL };
	if (refs.kind === 'range') {
		const [from, to] = [await commitInfo(refs.from, cwd), await commitInfo(refs.to, cwd)];
		if (!from || !to) {
			payload.problems.push(`the range ${refs.from.slice(0, 8)}..${refs.to.slice(0, 8)} names a commit this repository no longer has`);
			return payload;
		}
		payload.commits = await commitsOfRange(refs.from, refs.to, cwd);
		await readDiff(['diff', ...DIFF_FLAGS.slice(0, 3), `${refs.from}..${refs.to}`, '--'], ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-z', '--numstat', `${refs.from}..${refs.to}`, '--'], 'range', budget, payload, cwd);
		return payload;
	}
	for (const sha of refs.shas) {
		const info = await commitInfo(sha, cwd);
		if (!info) {
			payload.problems.push(`commit ${sha.slice(0, 8)} is not in this repository (rewritten or never pushed here)`);
			continue;
		}
		payload.commits.push(info);
		await readDiff(['show', ...DIFF_FLAGS, '--format=', info.sha, '--'], ['show', '--no-ext-diff', '--no-textconv', '-m', '--first-parent', '--no-renames', '-z', '--numstat', '--format=', info.sha, '--'], info.sha, budget, payload, cwd);
	}
	return payload;
}
