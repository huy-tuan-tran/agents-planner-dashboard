// The code fingerprint a verify card compares between rounds (packages/core/src/domain/verify-cards.ts stopBeforeStart): when a round failed
// and nothing changed since, another round would fail the same way, so the card stops and asks the user instead of looping.
//
// It covers what a fix changes: HEAD, the diff against HEAD, the untracked files, and the plan's docs (a docs or research plan is fixed in its
// docs, which live in the data folder). It leaves out what every plan.ts call rewrites (the data folder, the plan markdown, the history and
// verify log files), or the fingerprint would change on every finish and the loop would never be seen.
// A plan whose tasks name several repos hashes each of them, so a fix in a member repo counts as a change.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PLAN_VIEW_NAME } from '@agent-planner/core/storage/doc-store.ts';

const FILE_BYTES_MAX = 1024 * 1024;
const TOTAL_BYTES_MAX = 32 * 1024 * 1024;
const GIT_OUTPUT_MAX = 64 * 1024 * 1024;

function git(root: string, args: readonly string[]): Buffer | null {
	const run = spawnSync('git', ['-C', root, ...args], { maxBuffer: GIT_OUTPUT_MAX, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
	return run.status === 0 ? run.stdout : null;
}

/** Each path as a pathspec exclusion relative to the project root; a path outside it is skipped (git would refuse it). */
function exclusions(repoRoot: string, paths: readonly string[]): string[] {
	return paths.flatMap((absolute) => {
		if (!absolute) return [];
		const relative = path.relative(repoRoot, absolute);
		return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? [`:(exclude)${relative}`] : [];
	});
}

/** Adds a file's name and contents (cut at FILE_BYTES_MAX) to the hash; returns the bytes read. */
function hashFile(hash: ReturnType<typeof createHash>, label: string, file: string): number {
	hash.update(`\0${label}\0`);
	try {
		if (!lstatSync(file).isFile()) return 0;
		const bytes = readFileSync(file).subarray(0, FILE_BYTES_MAX);
		hash.update(bytes);
		return bytes.length;
	} catch {
		return 0;
	}
}

/**
 * The fingerprint of the project's code and the plan's docs, or null outside a git checkout (then the loop rule only counts rounds).
 * `repoRoots` are the repos to hash (default: `repoRoot` alone); `exclude` lists absolute paths left out of the diff and the untracked files.
 */
export function codeFingerprint({ repoRoot, repoRoots = [repoRoot], exclude, docsDir }: { repoRoot: string; repoRoots?: readonly string[]; exclude: readonly string[]; docsDir: string | null }): string | null {
	const hash = createHash('sha256');
	let total = 0;
	for (const [index, root] of repoRoots.entries()) {
		const head = git(root, ['rev-parse', 'HEAD']);
		if (head === null) return null;
		const pathspec = ['--', '.', ...exclusions(root, exclude)];
		const diff = git(root, ['diff', 'HEAD', '--no-ext-diff', '--binary', ...pathspec]);
		const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z', ...pathspec]);
		if (diff === null || untracked === null) return null;
		// The first repo hashes as a lone repo always did, so a project with no repos keeps the fingerprints it has stored.
		if (index > 0) hash.update(`\0repo:${root}\0`);
		hash.update(head).update(diff);
		// A nested repository or linked worktree (a subagent's, Orca's) is listed as one `dir/` entry: it is someone else's tree, and its coming
		// and going is no change to this project's work.
		for (const name of untracked.toString('utf8').split('\0').filter((entry) => entry && !entry.endsWith('/')).sort()) {
			if (total > TOTAL_BYTES_MAX) break;
			total += hashFile(hash, name, path.join(root, name));
		}
	}
	if (docsDir && existsSync(docsDir)) {
		for (const name of readdirSync(docsDir).filter((entry) => entry !== PLAN_VIEW_NAME).sort()) {
			if (total > TOTAL_BYTES_MAX) break;
			total += hashFile(hash, `docs/${name}`, path.join(docsDir, name));
		}
	}
	return hash.digest('hex').slice(0, 16);
}
