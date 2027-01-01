// The worktree lifecycle's engine (specs/setup/worktrees.md, "Worktree lifecycle"): register a worktree with its owner, and tear down the ones whose
// owner is done. The decision is domain/worktree-lifecycle.ts (an allowlist that fails closed); this file gathers git's facts, applies the decision
// and writes the record. Every git call goes through `deps.git` (the tests, the CLI), takes the repo from the record only after it is checked against
// the dashboard's own repos, and reads the branch and the lock from git, never from the record. It never forces a removal, never deletes a branch,
// and never prunes: a record whose folder is gone is dropped from the record file alone.

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { IGNORED_AT_SETUP, decideTeardown, isScratchPath, hasScratch, isRootScratch, hiddenEditPaths, isOwnLease, leaseReason, ownerStateOf, parseWorktreeList, uniquePaths, worktreeCard } from '../domain/worktree-lifecycle.ts';
import type { ListedWorktree, OpenTasks, Teardown, TeardownEvent, TeardownFacts } from '../domain/worktree-lifecycle.ts';
import { readWorktreeRecords, updateWorktreeRecords } from '../storage/worktree-records.ts';
import type { WorktreeParentOwner, WorktreeRecord } from '../types/worktrees.ts';
import { realOrNull } from '../storage/fs-safe.ts';

export interface GitResult {
	status: number | null;
	stdout: string;
	stderr: string;
}
export type GitRun = (cwd: string, args: readonly string[]) => GitResult;

/** git with the environment a repo's own hooks may have left (GIT_DIR and friends) removed, no optional locks, and a timeout. */
export const runGit: GitRun = (cwd, args) => {
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))) as NodeJS.ProcessEnv;
	env.GIT_OPTIONAL_LOCKS = '0';
	const run = spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, env, encoding: 'utf8', timeout: 20000, maxBuffer: 32 * 1024 * 1024 });
	return { status: run.status, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
};

/** A branch name git accepts that cannot be taken for an option or a path walk. */
export function branchNameOk(branch: string, git: GitRun = runGit): boolean {
	if (!branch || branch.startsWith('-') || branch.includes('..') || /[\u0000-\u001f\u007f]/.test(branch)) return false;
	return git(process.cwd(), ['check-ref-format', '--branch', branch]).status === 0;
}

/** The repos the dashboard works in (real paths): the checkout the session runs in and every repo a project lists. */
export function allowedRepos(folders: readonly string[]): string[] {
	return [...new Set(folders.flatMap((folder) => realOrNull(folder) ?? []))];
}

interface RepoView {
	main: string;
	commonDir: string;
	list: ListedWorktree[];
	mainRef: string | null;
}

/** A repo's main branch as a full ref (`main`, else `master`), the same from any of its worktrees; null when it has neither. */
export function mainBranchRef(repo: string, git: GitRun = runGit): string | null {
	return ['refs/heads/main', 'refs/heads/master'].find((ref) => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0) ?? null;
}

/** git's view of one repo: its main checkout (the first entry of its list), its common dir, its list and its main branch. Null when git cannot say. */
function viewOf(repo: string, git: GitRun): RepoView | null {
	const listed = git(repo, ['worktree', 'list', '--porcelain', '-z']);
	const common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
	if (listed.status !== 0 || common.status !== 0) return null;
	const list = parseWorktreeList(listed.stdout);
	const main = list[0] ? realOrNull(list[0].path) : null;
	const commonDir = realOrNull(common.stdout.trim());
	if (!main || !commonDir) return null;
	return { main, commonDir, list, mainRef: mainBranchRef(repo, git) };
}

const NESTED_SCAN_LIMIT = 200000;

/**
 * The `.git` (file or folder) found under `roots` (paths relative to `folder`), by lstat only: a link is never followed and a real folder is entered
 * once. A nested repository there holds commits that exist nowhere else; a tree too big to scan in NESTED_SCAN_LIMIT entries counts as holding one.
 */
export function nestedGitUnder(folder: string, roots: readonly string[]): string[] {
	const found: string[] = [];
	let seen = 0;
	const walk = (relative: string): void => {
		if (found.length >= 5) return;
		let names: string[];
		try {
			if (!lstatSync(path.join(folder, relative)).isDirectory()) return;
			names = readdirSync(path.join(folder, relative));
		} catch (err) {
			// A folder that is gone is nothing to keep; any other error (no permission, a loop) means it was not looked at, so it counts as work.
			if ((err as NodeJS.ErrnoException).code !== 'ENOENT') found.push(`${relative} (could not be read)`);
			return;
		}
		for (const name of names) {
			seen += 1;
			if (seen > NESTED_SCAN_LIMIT) {
				if (found.length === 0) found.push(`${relative} (too large to scan for a nested git repository)`);
				return;
			}
			const child = path.posix.join(relative, name);
			if (name === '.git') found.push(child);
			else walk(child);
			if (seen > NESTED_SCAN_LIMIT) return;
		}
	};
	for (const root of roots) walk(root);
	return found;
}

/** The worktree's `.git` is a plain file that points into `<common dir>/worktrees/<name>`, and that folder's `gitdir` points back at it. */
export function dotGitPointsHome(folder: string, commonDir: string): boolean {
	try {
		const dotGit = path.join(folder, '.git');
		if (!lstatSync(dotGit).isFile()) return false;
		const target = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
		if (!target) return false;
		const gitdir = realpathSync(path.resolve(folder, target));
		if (path.dirname(gitdir) !== path.join(commonDir, 'worktrees')) return false;
		const back = readFileSync(path.join(gitdir, 'gitdir'), 'utf8').trim();
		return realpathSync(path.resolve(gitdir, back)) === realpathSync(dotGit);
	} catch {
		return false;
	}
}

/**
 * The main checkout of the repo a linked worktree belongs to, read from its `.git` file alone (no git runs inside a folder that is not trusted yet):
 * `gitdir: <common dir>/worktrees/<name>`, so the common dir is two levels up and its parent is the main checkout. Null when the folder does not look like one.
 */
function owningCheckout(folder: string): string | null {
	try {
		const dotGit = path.join(folder, '.git');
		if (!lstatSync(dotGit).isFile()) return null;
		const target = /^gitdir:[ \t]*(.+?)[ \t]*$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
		if (!target) return null;
		const commonDir = path.dirname(path.dirname(realpathSync(path.resolve(folder, target))));
		return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : null;
	} catch {
		return null;
	}
}

const listedAt = (view: RepoView, folder: string): ListedWorktree | null => view.list.find((entry) => realOrNull(entry.path) === folder) ?? null;

// --- register and create ---------------------------------------------------------------------------------------------------

export interface RegisterInput {
	base: string;
	/** Any checkout of the repo: git is asked for its main checkout. */
	repo: string;
	folder: string;
	scope: string;
	tasks: string[];
	kind: string;
	session: string;
	parent?: WorktreeParentOwner | null;
	via?: 'git' | 'orca';
	/** Put a `git worktree lock` on it (the lease of a live worker). */
	lock: boolean;
	allowed: readonly string[];
	/** `repo` was named by the caller (`--repo-dir`), not defaulted: a worktree of another repo is then refused instead of followed. */
	repoExplicit?: boolean;
	git?: GitRun;
	now?: Date;
}

export type Registered = { ok: true; record: WorktreeRecord; note: string } | { ok: false; message: string };

/** Records a worktree git lists in the repo, with its owner. Refuses the main checkout, a path git does not list, and a repo the dashboard does not work in. */
export function registerWorktree(input: RegisterInput): Registered {
	const git = input.git ?? runGit;
	const fail = (message: string): Registered => ({ ok: false, message });
	if (!path.isAbsolute(input.folder)) return fail(`worktree path ${JSON.stringify(input.folder)} is not absolute`);
	const folder = realOrNull(input.folder);
	if (!folder) return fail(`${input.folder} does not exist`);
	// The repo that owns the folder decides, not the checkout the command ran in: a project's member repo has worktrees of its own. A folder that does not look
	// like a linked worktree falls back to the repo the caller named, which then refuses it as not listed.
	const owner = owningCheckout(folder);
	const view = viewOf(owner ?? input.repo, git);
	if (!view) return fail(`git could not list the worktrees of ${owner ?? input.repo}`);
	const allowedList = allowedRepos(input.allowed);
	if (!allowedList.includes(view.main)) return fail(`${view.main} is not a repo this dashboard works in (the checkout it runs in, or a repo a project lists); the repos it works in: ${allowedList.join(', ') || '(none)'}`);
	if (input.repoExplicit && owner && viewOf(input.repo, git)?.main !== view.main) return fail(`${folder} belongs to ${view.main}, not to the repo named with --repo-dir (${input.repo})`);
	const listed = listedAt(view, folder);
	if (!listed) return fail(`git does not list ${folder} as a worktree of ${view.main}`);
	if (listed.main || listed.bare) return fail(`${folder} is the main checkout: only a linked worktree is registered`);
	if (!dotGitPointsHome(folder, view.commonDir)) return fail(`${folder}/.git does not point into ${view.main}'s own worktrees folder`);
	if (!listed.branch || !branchNameOk(listed.branch, git)) return fail(`${folder} has no branch checked out (a detached head cannot be registered)`);
	// The record is a claim about a worktree git already has: a worktree that is recorded for another session is not taken over, and every
	// git fact in it (the fork point, whether the branch holds a commit of its own) is computed here from git, never taken from a caller.
	const old = readWorktreeRecords(input.base).records.find((record) => realOrNull(record.path) === folder);
	if (old && old.ownerSession !== input.session) return fail(`${folder} is already recorded for ${old.ownerKind} session ${old.ownerSession || '(none)'}: only that session re-registers it`);
	const forkPoint = view.mainRef ? git(view.main, ['merge-base', view.mainRef, listed.head]).stdout.trim() : '';
	const outside = view.mainRef ? git(view.main, ['rev-list', '--count', `${view.mainRef}..${listed.head}`]).stdout.trim() : '';
	const now = (input.now ?? new Date()).toISOString();
	const token = old?.token ?? randomBytes(16).toString('hex');
	const reason = leaseReason(input.tasks, input.kind, token);
	let lock: string | null = old?.lock && listed.locked && isOwnLease({ ...old, token }, listed.lockReason) ? old.lock : null;
	let note = '';
	if (input.lock && !lock) {
		if (listed.locked) note = ` (already locked${listed.lockReason ? ` by "${listed.lockReason}"` : ''}: left as it is)`;
		else if (git(view.main, ['worktree', 'lock', '--reason', reason, folder]).status === 0) lock = reason;
		else note = ' (git could not lock it: no lease)';
	}
	let saved: WorktreeRecord | undefined;
	updateWorktreeRecords(input.base, (records) => {
		saved = {
			path: folder,
			branch: listed.branch ?? '',
			repo: view.main,
			scope: input.scope,
			ownerTasks: input.tasks,
			ownerKind: input.kind,
			ownerSession: input.session,
			parentOwner: input.parent ?? null,
			baseCommit: /^[0-9a-f]{40}$/.test(forkPoint) ? forkPoint : '',
			...((Number(outside) > 0 || old?.ownCommit) && { ownCommit: true }),
			via: input.via ?? 'git',
			token,
			lock,
			createdAt: old?.createdAt ?? now,
			lastSeen: now,
			...(old?.card && { card: old.card }),
		};
		return [...records.filter((record) => realOrNull(record.path) !== folder), saved];
	});
	if (!saved) return fail('the worktree record could not be written');
	return { ok: true, record: saved, note };
}

export interface CreateInput extends Omit<RegisterInput, 'folder'> {
	folder: string;
	branch: string;
	/** The commit or branch to start from (default: the repo's HEAD). */
	from?: string;
}

/** `git worktree add -b <branch> <folder>` in the repo, then register it. The branch and the folder must be new. */
export function createWorktree(input: CreateInput): Registered {
	const git = input.git ?? runGit;
	if (!path.isAbsolute(input.folder)) return { ok: false, message: `worktree path ${JSON.stringify(input.folder)} is not absolute` };
	if (existsSync(input.folder)) return { ok: false, message: `${input.folder} already exists: use worktree.ts register for a worktree that is already made` };
	if (!branchNameOk(input.branch, git)) return { ok: false, message: `${JSON.stringify(input.branch)} is not a usable branch name` };
	if (input.from !== undefined && (input.from.startsWith('-') || /[\u0000-\u001f\u007f]/.test(input.from))) return { ok: false, message: `${JSON.stringify(input.from)} is not a usable start point` };
	const view = viewOf(input.repo, git);
	if (!view) return { ok: false, message: `git could not list the worktrees of ${input.repo}` };
	if (!allowedRepos(input.allowed).includes(view.main)) return { ok: false, message: `${view.main} is not a repo this dashboard works in` };
	const added = git(view.main, ['worktree', 'add', '-b', input.branch, input.folder, ...(input.from ? [input.from] : [])]);
	if (added.status !== 0) return { ok: false, message: `git worktree add failed: ${added.stderr.trim().slice(0, 300)}` };
	return registerWorktree({ ...input, repo: view.main });
}

// --- teardown --------------------------------------------------------------------------------------------------------------

export interface TeardownDeps {
	base: string;
	allowed: readonly string[];
	/** The ids not done of a scope's board (`unfinishedTasksOnDisk(base)`). */
	openTasks: (scope: string) => OpenTasks;
	/** The destructive card for a worktree with unique work: its id, or null when it could not be filed. */
	fileCard: (card: { scope: string; title: string; body: string }) => string | null;
	/** Takes the worktree out of its repo with no force; returns false with the reason when it could not. */
	remove: (record: WorktreeRecord, folder: string, force?: boolean) => Promise<{ ok: boolean; message: string }>;
	trace: (scope: string, action: string, target: string, detail: string) => void;
	log: (line: string) => void;
	git?: GitRun;
	now?: () => Date;
}

export interface TeardownOptions {
	dryRun: boolean;
	/** Only the records this accepts are looked at (a scope, a branch). */
	select?: (record: WorktreeRecord) => boolean;
	/** The terminal event of a record, when this call is one (a kept merge, a closed peer). */
	event?: (record: WorktreeRecord) => TeardownEvent | null;
}

export interface TeardownEntry {
	path: string;
	branch: string;
	action: 'removed' | 'kept' | 'card' | 'dropped';
	reason: string;
	card?: string;
	/** The record's owner tasks, for the line the session tells the user. */
	tasks: string[];
}

export interface TeardownReport {
	entries: TeardownEntry[];
	removed: number;
	kept: number;
	cards: number;
	dropped: number;
}

/** The setup folder (`node_modules` or an entry of IGNORED_AT_SETUP other than `.temp`, which is looked at on its own) of each ignored path the status lists. */
function setupRoots(statusOutput: string): string[] {
	const roots = new Set<string>();
	for (const entry of statusOutput.split('\0')) {
		if (!entry.startsWith('!! ')) continue;
		const parts = entry.slice(3).split('/').filter(Boolean);
		const at = parts.indexOf('node_modules');
		if (at !== -1) {
			roots.add(parts.slice(0, at + 1).join('/'));
			continue;
		}
		const clean = parts.join('/');
		for (const folder of IGNORED_AT_SETUP) if (folder !== '.temp' && (clean === folder || clean.startsWith(`${folder}/`))) roots.add(folder);
	}
	return [...roots];
}

/** The folders and files `status --ignored=matching` lists as ignored (not links, not what the setup made), so a git repository inside one is found before it is discarded. */
function ignoredRoots(statusOutput: string): string[] {
	return statusOutput.split('\0').filter((entry) => entry.startsWith('!! ')).map((entry) => entry.slice(3).replace(/\/$/, '')).filter(Boolean);
}

/** Ignored scratch paths (`.temp` at any depth) the status lists that are not the root `.temp`: git will not remove a worktree holding them, and the root move-aside does not reach them. */
function nestedScratchRoots(statusOutput: string): string[] {
	return statusOutput.split('\0').filter((entry) => entry.startsWith('!! ')).map((entry) => entry.slice(3).replace(/\/$/, '')).filter((file) => isScratchPath(file) && !isRootScratch(file));
}

const GIT_FACT_LIMIT = 'git could not say';

/** Applies the lifecycle to the records `options.select` accepts: removes what the allowlist allows, files a card for unique work, keeps the rest. */
export async function teardownWorktrees(deps: TeardownDeps, options: TeardownOptions): Promise<TeardownReport> {
	const git = deps.git ?? runGit;
	const now = () => (deps.now ?? (() => new Date()))().toISOString();
	const allowed = allowedRepos(deps.allowed);
	const views = new Map<string, RepoView | null>();
	const report: TeardownReport = { entries: [], removed: 0, kept: 0, cards: 0, dropped: 0 };
	const mutate = (record: WorktreeRecord, change: (old: WorktreeRecord) => WorktreeRecord | null): void => {
		if (options.dryRun) return;
		updateWorktreeRecords(deps.base, (records) => {
			const at = records.findIndex((entry) => entry.path === record.path && entry.branch === record.branch);
			if (at === -1) return null;
			const next = change(records[at] as WorktreeRecord);
			return next ? records.map((entry, index) => (index === at ? next : entry)) : records.filter((_, index) => index !== at);
		});
	};
	const note = (record: WorktreeRecord, action: TeardownEntry['action'], reason: string, extra: Partial<TeardownEntry> = {}): void => {
		report.entries.push({ path: record.path, branch: record.branch, action, reason, tasks: record.ownerTasks, ...extra });
		report[action === 'removed' ? 'removed' : action === 'kept' ? 'kept' : action === 'card' ? 'cards' : 'dropped'] += 1;
		const verb = { removed: 'remove', kept: 'keep', card: 'card', dropped: 'drop record' }[action];
		deps.log(`${options.dryRun ? 'would ' : ''}${verb} ${record.path} (branch ${record.branch}): ${reason}${extra.card ? ` [card ${extra.card}]` : ''}`);
		if (!options.dryRun) deps.trace(record.scope, `worktree.${{ removed: 'remove', kept: 'keep', card: 'card', dropped: 'drop' }[action]}`, `worktree:${record.path}`, `branch ${record.branch}: ${reason}${extra.card ? ` (card ${extra.card})` : ''}`);
	};

	for (const record of readWorktreeRecords(deps.base).records) {
		if (options.select && !options.select(record)) continue;
		const keep = (reason: string) => note(record, 'kept', reason);
		const repoReal = record.repo ? realOrNull(record.repo) : null;
		if (!repoReal || !allowed.includes(repoReal)) {
			keep(`its repo ${record.repo || '(none recorded)'} is not one this dashboard works in`);
			continue;
		}
		if (!views.has(repoReal)) views.set(repoReal, viewOf(repoReal, git));
		const view = views.get(repoReal) ?? null;
		if (!view) {
			keep(`${GIT_FACT_LIMIT}: git could not list the worktrees of ${repoReal}`);
			continue;
		}
		if (view.main !== repoReal) {
			keep(`its recorded repo ${repoReal} is not git's main checkout (${view.main})`);
			continue;
		}
		const folder = realOrNull(record.path);
		if (!folder) {
			// The folder is gone: only the record goes. Nothing is pruned in git and nothing is deleted.
			if (!view.list.some((entry) => entry.path === record.path && !entry.prunable)) {
				mutate(record, () => null);
				note(record, 'dropped', 'its folder is gone, so the record is dropped (git worktree prune is left to the user)');
			} else keep('git lists it but its folder cannot be read');
			continue;
		}
		const event = options.event?.(record) ?? null;
		const owner = ownerStateOf(record.ownerTasks, deps.openTasks(record.scope));
		const parent = record.parentOwner?.task ? ownerStateOf([record.parentOwner.task], deps.openTasks(record.scope)) : 'unknown';

		// Everything the decision reads is asked of git here, so it can be asked again right before a removal.
		const inspect = (): { facts: TeardownFacts; scratch: boolean; nestedScratch: boolean; trackedInScratch: boolean } => {
			const fresh = viewOf(repoReal, git);
			if (fresh) views.set(repoReal, fresh);
			const current = fresh ?? view;
			const listed = fresh ? listedAt(fresh, folder) : null;
			const tip = listed?.head ?? '';
			const tipOk = Boolean(listed && current.mainRef && /^[0-9a-f]{40,64}$/.test(tip));
			const inMain = tipOk ? git(repoReal, ['merge-base', '--is-ancestor', tip, current.mainRef as string]) : null;
			const outside = tipOk ? git(repoReal, ['rev-list', '--count', `${current.mainRef}..${tip}`]) : null;
			const outsideCount = outside && outside.status === 0 && /^\d+$/.test(outside.stdout.trim()) ? Number(outside.stdout.trim()) : null;
			const linkOk = listed ? dotGitPointsHome(folder, current.commonDir) : false;
			// Git runs in the worktree only after its .git file is known to point home, so a forged link is never followed. Ignored files count too.
			const inside = Boolean(listed && linkOk && listed.branch === record.branch);
			const status = inside ? git(folder, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching', '--no-renames']) : null;
			const index = inside ? git(folder, ['ls-files', '-v', '-z']) : null;
			const tracked = inside ? git(folder, ['ls-files', '-z', '--', '.temp']) : null;
			const isLink = (relative: string): boolean => {
				try {
					return lstatSync(path.join(folder, relative)).isSymbolicLink();
				} catch {
					return false;
				}
			};
			const scratch = Boolean(status && status.status === 0 && hasScratch(status.stdout));
			// .temp and a real node_modules are not work, but a git repository inside one holds commits that exist nowhere else.
			const nestedRoots = status && status.status === 0 ? ['.temp', ...setupRoots(status.stdout), ...ignoredRoots(status.stdout), ...nestedScratchRoots(status.stdout)].filter((root) => !isLink(root)) : [];
			const nested = nestedRoots.length ? nestedGitUnder(folder, nestedRoots).map((found) => `${found} (a nested git repository: its commits exist nowhere else)`) : [];
			const trackedInScratch = Boolean(tracked && tracked.status === 0 && tracked.stdout.length > 0);
			const changed = status && status.status === 0 && index && index.status === 0 ? [...uniquePaths(status.stdout, isLink), ...hiddenEditPaths(index.stdout), ...(scratch && trackedInScratch ? ['.temp (tracked files beside the scratch)'] : []), ...nested] : null;
			const facts: TeardownFacts = {
				record,
				repoAllowed: true,
				listed,
				pathOk: listed !== null,
				linkOk,
				leaseOwn: Boolean(listed?.locked && isOwnLease(record, listed.lockReason)),
				owner,
				parent,
				event,
				tipInMain: inMain === null ? null : inMain.status === 0 ? true : inMain.status === 1 ? false : null,
				ownCommit: record.ownCommit === true || (outsideCount ?? 0) > 0,
				commitsOutsideMain: outsideCount,
				changed,
			};
			return { facts, scratch, nestedScratch: Boolean(status && status.status === 0 && nestedScratchRoots(status.stdout).length), trackedInScratch };
		};

		let looked = inspect();
		// A branch seen with a commit of its own is remembered, so that "reachable from main" later means it was merged (never in a dry run).
		if (looked.facts.ownCommit && !record.ownCommit) mutate(record, (old) => ({ ...old, ownCommit: true }));
		let decision: Teardown = decideTeardown(looked.facts);
		if (decision.action === 'remove' && !options.dryRun) {
			// The decision is made again, on fresh facts, right before anything is touched: a file written meanwhile turns the removal into a card.
			looked = inspect();
			decision = decideTeardown(looked.facts);
		}

		if (decision.action === 'keep') {
			keep(decision.reason);
			continue;
		}
		if (decision.action === 'card') {
			if (record.card) {
				keep(`${decision.reason}; card ${record.card.id} was filed ${record.card.at.slice(0, 10)}, so nothing more is filed`);
				continue;
			}
			if (options.dryRun) {
				note(record, 'card', decision.reason);
				continue;
			}
			const card = worktreeCard(record, decision);
			const id = deps.fileCard({ scope: record.scope, ...card });
			if (!id) {
				keep(`${decision.reason}; the destructive card could not be filed, so it is kept and asked again on the next sweep`);
				continue;
			}
			mutate(record, (old) => ({ ...old, card: { id, at: now(), reason: decision.reason }, lastSeen: now() }));
			note(record, 'card', decision.reason, { card: id });
			continue;
		}
		// remove: the allowlist held twice.
		if (options.dryRun) {
			note(record, 'removed', decision.reason);
			continue;
		}
		// Scratch under .temp is set aside (the folder itself is moved, a link in it is never followed) and deleted only once the removal succeeded.
		let aside: { from: string; to: string } | null = null;
		if (looked.scratch) {
			const from = path.join(folder, '.temp');
			const to = path.join(deps.base, 'worktree-trash', `${Date.now()}-${randomBytes(6).toString('hex')}`);
			try {
				mkdirSync(path.dirname(to), { recursive: true });
				renameSync(from, to);
				aside = { from, to };
			} catch (err) {
				keep(`${decision.reason}; its .temp scratch could not be set aside (${err instanceof Error ? err.message.split('\n')[0] : 'unknown'}), so it is kept`);
				continue;
			}
		}
		const putBack = (): void => {
			if (aside && existsSync(folder) && !existsSync(aside.from)) {
				try {
					renameSync(aside.to, aside.from);
				} catch {
					// the scratch stays in the trash folder, named in the line below
				}
			}
		};
		const lease = looked.facts.leaseOwn ? record.lock : null;
		if (lease && git(repoReal, ['worktree', 'unlock', folder]).status !== 0) {
			putBack();
			keep(`${decision.reason}; git would not release its lease, so it is kept`);
			continue;
		}
		if (lease) {
			mutate(record, (old) => ({ ...old, lastSeen: now() }));
			deps.trace(record.scope, 'worktree.unlock', `worktree:${record.path}`, `lease released right before the removal: its owner is done`);
		}
		// Ignored nested .temp scratch left: git refuses a plain remove, so it is forced; the unique-work check above already held twice.
		const removed = await deps.remove(record, folder, looked.nestedScratch);
		const gone = !existsSync(folder) && !(viewOf(repoReal, git)?.list.some((entry) => realOrNull(entry.path) === folder) ?? true);
		if (!removed.ok || !gone) {
			// The lease goes back on, with the same token, and the scratch back where it was.
			let relocked = '';
			if (lease && existsSync(folder) && git(repoReal, ['worktree', 'lock', '--reason', lease, folder]).status !== 0) relocked = ' (its lease could not be put back)';
			putBack();
			keep(`${decision.reason}; the removal did not complete (${removed.message || (removed.ok ? 'the removal command succeeded but the folder is still there or still listed' : 'no reason given')}), so it is kept${relocked}${aside && existsSync(aside.to) ? `; its scratch is in ${aside.to}` : ''}`);
			continue;
		}
		if (aside) rmSync(aside.to, { recursive: true, force: true });
		mutate(record, () => null);
		note(record, 'removed', decision.reason);
	}
	return report;
}

/** The default removal: `git worktree remove <folder>` in the repo, no force unless an ignored nested `.temp` is left (then `--force`), so git itself refuses a worktree with anything else. */
export function removeWithGit(git: GitRun = runGit): TeardownDeps['remove'] {
	return async (record, folder, force = false) => {
		const run = git(record.repo, ['worktree', 'remove', ...(force ? ['--force'] : []), folder]);
		const said = run.stderr.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 3).join(' / ').slice(0, 400);
		return { ok: run.status === 0, message: run.status === 0 ? '' : `git worktree remove exited ${run.status}${said ? `: ${said}` : ' with no message'}` };
	};
}

/** The linked worktree of `repo` that has `branch` checked out, as git lists it (a real path), or null. The branch is only compared with git's own text. */
export function worktreeOfBranch(repo: string, branch: string, git: GitRun = runGit): string | null {
	const view = viewOf(repo, git);
	if (!view || !branchNameOk(branch, git)) return null;
	const found = view.list.find((entry) => !entry.main && !entry.bare && entry.branch === branch);
	return found ? realOrNull(found.path) : null;
}
