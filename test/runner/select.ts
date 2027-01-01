// What `test:changed` runs for a set of changed files, and why: one reason per selected test file, and the full-run reason when one
// applies (the runner or its config changed, or --full). Pure over a repo root, so test/core/changed-selection.test.ts drives it on scratch repos.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { selectFor, type Reason } from './deps.ts';
import { classifyTest } from './groups.ts';

export type Plan = {
	/** Test file -> why it runs (unit tests, and any changed e2e test file). When `full` is set the caller runs every unit test as well. */
	tests: Map<string, Reason>;
	/** Why a full unit run is chosen, or null. One of: the runner or its config changed, or `--full "<why>"`. */
	full: string | null;
	/** Changed chat engine tests: only `bun run test:chat-engine` runs them. */
	engineTests: string[];
};

const RUNNER_REASON = 'the test runner or its config changed: ';
/** The reasons once each; the runner-changed ones become one reason listing the files. */
function joinRunnerReasons(reasons: string[]): string {
	const runner = reasons.filter((reason) => reason.startsWith(RUNNER_REASON)).map((reason) => reason.slice(RUNNER_REASON.length));
	const others = reasons.filter((reason) => !reason.startsWith(RUNNER_REASON));
	return [...new Set([...(runner.length ? [`${RUNNER_REASON}${runner.join(', ')}`] : []), ...others])].join('; ');
}

export function planChanged(root: string, files: string[], fullWhy?: string): Plan {
	const tests = new Map<string, Reason>();
	const engineTests = files.filter((file) => classifyTest(file)?.kind === 'chat-engine');
	const fulls: string[] = fullWhy ? [`asked with --full: ${fullWhy}`] : [];
	// A changed test file is processed first, so its own reason ("runs itself") wins over any other.
	for (const file of [...files].sort((a, b) => Number(!classifyTest(a)) - Number(!classifyTest(b)))) {
		if (engineTests.includes(file)) continue;
		const selection = selectFor(root, file);
		if (selection.full) fulls.push(selection.full);
		for (const [test, reason] of selection.tests) if (existsSync(path.join(root, test)) && !tests.has(test)) tests.set(test, reason);
	}
	return { tests, full: fulls.length ? joinRunnerReasons(fulls) : null, engineTests };
}

/** One line: "34 test files: 30 import a changed file, 4 changed themselves; full run: no (no reason on the list)". */
export function summarize(plan: Plan, everyUnit: number): string {
	const count = (kind: Reason['kind']) => [...plan.tests.values()].filter((reason) => reason.kind === kind).length;
	const parts = [
		[count('itself'), 'changed themselves'],
		[count('imports'), 'import a changed file'],
		[count('reads'), 'read a changed file'],
		[count('scans'), 'scan a folder holding a changed file'],
		[count('payload'), 'assert the shape of the server payload a changed file builds'],
		[count('feature'), 'come from a feature group (nothing imports the changed file)'],
	] as const;
	const described = parts
		.filter(([n]) => n > 0)
		.map(([n, what]) => `${n} ${what}`)
		.join(', ');
	const size = plan.full ? `${everyUnit} unit test files (a full run)` : `${plan.tests.size} test files${described ? `: ${described}` : ''}`;
	return `${size}; full run: ${plan.full ? `yes (${plan.full})` : 'no (no reason on the list)'}`;
}

const git = (root: string, args: string[]) => {
	const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
	return { status: result.status, out: result.stdout.split('\n').filter(Boolean), err: result.stderr.trim() };
};

/** `file` with the symlinks of its existing part resolved, so a deleted file under a linked folder still resolves. */
function realPathOf(file: string): string {
	try {
		return realpathSync(file);
	} catch {
		const parent = path.dirname(file);
		return parent === file ? file : path.join(realPathOf(parent), path.basename(file));
	}
}

const isOutside = (relative: string) => relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

/**
 * The paths given on the command line as repo paths: `x`, `./x` and its absolute path name the same file. Throws, naming the path, for one outside
 * the repo (or the repo itself), and for one that is neither on disk nor known to git: a deleted file still is, in the index or in HEAD.
 */
export function givenFiles(root: string, paths: string[]): string[] {
	return paths.map((given) => {
		const absolute = path.resolve(root, given);
		let file = path.relative(root, absolute);
		if (isOutside(file)) file = path.relative(realPathOf(root), realPathOf(absolute));
		if (isOutside(file)) throw new Error(`${given} is not a path inside this repo (${root})`);
		const known = () => git(root, ['--literal-pathspecs', 'ls-files', '--', file]).out.length > 0 || git(root, ['--literal-pathspecs', 'ls-tree', '--name-only', 'HEAD', '--', file]).out.length > 0;
		if (!existsSync(path.join(root, file)) && !known()) throw new Error(`${given} does not exist in this repo, and git does not know it`);
		return file;
	});
}

/**
 * The changed files: the working tree (`git diff HEAD` plus untracked), and with `since` also the range `git diff <since>...HEAD` (the commits on
 * this branch since it left `since`; after a merge, `HEAD^1` is the first parent). The ref is checked with git rev-parse and used as the commit it
 * names, so a value that looks like an option is never read by git as one. Throws with git's words when the ref is not a commit.
 */
export function changedFiles(root: string, since?: string): string[] {
	const files = new Set([...git(root, ['diff', '--name-only', 'HEAD']).out, ...git(root, ['ls-files', '--others', '--exclude-standard']).out]);
	if (since !== undefined) {
		const verified = git(root, ['rev-parse', '--verify', '--end-of-options', `${since}^{commit}`]);
		const sha = verified.out[0];
		if (verified.status !== 0 || !sha) throw new Error(`--since ${JSON.stringify(since)} is not a commit in this repo${verified.err ? ` (${verified.err})` : ''}`);
		for (const file of git(root, ['diff', '--name-only', `${sha}...HEAD`]).out) files.add(file);
	}
	return [...files].sort();
}
