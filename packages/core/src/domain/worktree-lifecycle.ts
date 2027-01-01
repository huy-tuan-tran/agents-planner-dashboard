// The rule that decides whether a worktree may be removed (specs/setup/worktrees.md, "Worktree lifecycle"), pure: the facts come from git and the
// plans (integrations/worktree-sweep.ts gathers them) and this file only decides. It is an allowlist that fails closed: `decideTeardown` names the
// one situation in which a worktree is removed and keeps (or files a card for) everything else, including every fact it could not read.
//
// REMOVE only when every line holds:
//   1. the record's repo is one the dashboard works in (repoAllowed);
//   2. git itself lists the record's path in that repo's `git worktree list`, as a linked worktree (never the main checkout, never bare), the path is
//      the same real path, and its `.git` file points back into that repo's `worktrees/` folder (pathOk, linkOk);
//   3. git says the branch checked out there is the record's branch (not detached, not another branch);
//   4. git says it is not locked, or the lock is this record's own lease (its reason ends in the record's random lease token). A lease is let go,
//      right before the removal and put back if the removal fails, only for a terminal owner or a terminal event, never for a parent's task alone;
//   5. its owner is done with it: every owner task is terminal (done or removed from the plan), or the merge of its branch was just kept, or
//      `peers.ts close` is closing a finished peer. Two weaker reasons hold only when the owner's own tasks are not active: the parent's task is
//      terminal (the cascade), or the branch tip is reachable from main after the branch was seen to hold a commit of its own (`ownCommit`);
//   6. nothing in it is unique: no commit outside main, no change but untracked scratch under `.temp/`, no ignored file but the ones in
//      IGNORED_AT_SETUP (what the worktree setup itself creates), and no edit hidden from status by skip-worktree or assume-unchanged.
// The removal passes `--force` only when an ignored nested `.temp` is in the way (imp-54, narrowed by imp-58). Any other ignored file (a real `.env`, a local
// database) fails 6, merged or not.
// A worktree that passes 1 to 5 and fails 6 gets a destructive card and is kept. Everything else is kept with its reason. No branch is ever deleted.

import type { WorktreeRecord } from '../types/worktrees.ts';

export interface ListedWorktree {
	path: string;
	head: string;
	/** The branch name (without `refs/heads/`), null when detached or bare. */
	branch: string | null;
	detached: boolean;
	bare: boolean;
	locked: boolean;
	lockReason: string;
	prunable: boolean;
	/** The first entry of git's list is the main checkout. */
	main: boolean;
}

/** `git worktree list --porcelain -z`. */
export function parseWorktreeList(output: string): ListedWorktree[] {
	const entries: ListedWorktree[] = [];
	let current: ListedWorktree | null = null;
	for (const field of output.split('\0')) {
		if (!field) {
			current = null;
			continue;
		}
		if (field.startsWith('worktree ')) {
			current = { path: field.slice('worktree '.length), head: '', branch: null, detached: false, bare: false, locked: false, lockReason: '', prunable: false, main: entries.length === 0 };
			entries.push(current);
		} else if (current) {
			if (field.startsWith('HEAD ')) current.head = field.slice(5);
			else if (field.startsWith('branch ')) current.branch = field.slice(7).replace(/^refs\/heads\//, '');
			else if (field === 'detached') current.detached = true;
			else if (field === 'bare') current.bare = true;
			else if (field === 'locked' || field.startsWith('locked ')) {
				current.locked = true;
				current.lockReason = field.slice(7);
			} else if (field === 'prunable' || field.startsWith('prunable ')) current.prunable = true;
		}
	}
	return entries;
}

/** A path in a `.temp` folder at any depth (`apps/art-forge/.temp/` in a monorepo), or `.temp` itself. It is scratch only when git ignores it, or when it is under the root `.temp` (`isRootScratch`). */
export const isScratchPath = (relative: string): boolean => relative.split('/').includes('.temp');

/** `.temp` at the worktree root or under it: the folder the sweep sets aside before a removal, untracked or ignored. */
export const isRootScratch = (relative: string): boolean => relative === '.temp' || relative.startsWith('.temp/');

/**
 * The ignored paths a fresh worktree has from this repo's own setup, so they hold nothing the user wrote (a folder, with everything under it).
 * Any other ignored path (a `.env` that is a real file, a local database, build output) is work that exists nowhere else.
 *   node_modules   `planNodeModules` in apps/cli/src/worktree-links.ts: linked from the main checkout or installed from the lockfile, at the root and
 *                  in each workspace folder (so any `node_modules` folder in the path).
 *   .temp          the scratch folder the worktree rule names (a peer's notes and caches); it is set aside, not deleted, before a removal.
 *   apps/web/public/dist   what `buildPlan` (apps/hooks/src/agent-worktree.ts, run by apps/hooks/worktree-create.ts) builds in a new worktree of this repo.
 * Also allowed: an ignored symbolic link, which holds no content of its own: `.env`, `.env.*` and `.claude/settings.local.json` (`envFilesOf` and
 * `planWorktreeLinks` in apps/cli/src/worktree-links.ts) and every path worktree-links.txt lists are links to the main checkout's files.
 */
export const IGNORED_AT_SETUP: readonly string[] = ['node_modules', '.temp', 'apps/web/public/dist'];

/** An ignored path (a folder ends in `/`) the setup made, or a link; `isLink` is asked only for a path outside the folders above. */
export function ignoredIsSetup(relative: string, isLink: (relative: string) => boolean): boolean {
	const parts = relative.split('/').filter(Boolean);
	if (parts.includes('node_modules')) return true;
	const clean = parts.join('/');
	if (IGNORED_AT_SETUP.some((folder) => clean === folder || clean.startsWith(`${folder}/`))) return true;
	if (parts.includes('.temp')) return true;
	return isLink(clean);
}

/** What `uniquePaths` puts after a path git ignores. */
const IGNORED_MARK = ' (ignored by git)';

/**
 * The paths `git status --porcelain=v1 -z --untracked-files=all --ignored=matching` reports that are not scratch or setup leftovers. A tracked file
 * under `.temp/` that changed is unique work like any other; a rename names two paths and both count; an ignored path counts unless the setup made it.
 */
export function uniquePaths(statusOutput: string, isLink: (relative: string) => boolean = () => false): string[] {
	const tokens = statusOutput.split('\0');
	const unique: string[] = [];
	for (let at = 0; at < tokens.length; at += 1) {
		const entry = tokens[at] ?? '';
		if (!entry) continue;
		const code = entry.slice(0, 2);
		const file = entry.slice(3);
		const renamed = /[RC]/.test(code);
		const second = renamed ? (tokens[at + 1] ?? '') : '';
		if (renamed) at += 1;
		if (code === '??' && isRootScratch(file)) continue;
		if (code === '!!' && ignoredIsSetup(file, isLink)) continue;
		unique.push(code === '!!' ? `${file}${IGNORED_MARK}` : file);
		if (second) unique.push(second);
	}
	return unique;
}

/** The paths `git ls-files -v -z` shows with a tag other than `H`: skip-worktree (S) and assume-unchanged (lowercase) hide edits from status. */
export function hiddenEditPaths(lsFilesOutput: string): string[] {
	return lsFilesOutput.split('\0').flatMap((entry) => (entry.length > 2 && entry[1] === ' ' && entry[0] !== 'H' ? [`${entry.slice(2)} (hidden from git status: skip-worktree or assume-unchanged)`] : []));
}

export type OwnerState = 'terminal' | 'active' | 'unknown';

/** What `UnfinishedTasks` (domain/peer-state.ts) answers for a scope: the ids not done, null when plan.json cannot be read, 'gone' for a deleted plan. */
export type OpenTasks = ReadonlySet<string> | null | 'gone';

/** Every task is terminal (done, or no longer on the board); no task, or a board that cannot be read, is `unknown`, never terminal. */
export function ownerStateOf(tasks: readonly string[], open: OpenTasks): OwnerState {
	if (tasks.length === 0 || open === null || open === 'gone') return 'unknown';
	return tasks.every((task) => !open.has(task)) ? 'terminal' : 'active';
}

/** The owner's task, or the parent's, is terminal: the record is worth a look after a finish, a removal or at session start. */
export function ownerIsDone(record: WorktreeRecord, openTasks: (scope: string) => OpenTasks): boolean {
	const open = openTasks(record.scope);
	return ownerStateOf(record.ownerTasks, open) === 'terminal' || (record.parentOwner?.task ? ownerStateOf([record.parentOwner.task], open) === 'terminal' : false);
}

/** A fresh lease token: 32 hex characters nothing else can guess. */
export const TOKEN_RE = /^[0-9a-f]{32}$/;

/** The `git worktree lock --reason` text of a record's lease; it ends in the record's own token, which is what makes the lock the record's. */
export const leaseReason = (tasks: readonly string[], kind: string, token: string): string =>
	`agent-planner: ${tasks.length ? tasks.join(',') : kind}`.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160) + ` [lease ${token}]`;

/** git's lock on the worktree is this record's own lease: the record's token is in the reason git holds, and the record says the same reason. */
export function isOwnLease(record: WorktreeRecord, lockReason: string): boolean {
	return Boolean(record.token && TOKEN_RE.test(record.token) && record.lock === lockReason && lockReason.endsWith(` [lease ${record.token}]`));
}

export type TeardownEvent = 'merge-kept' | 'peer-closed';

export interface TeardownFacts {
	record: WorktreeRecord;
	repoAllowed: boolean;
	/** git's entry for the record's path (the same real path), or null when git does not list it. */
	listed: ListedWorktree | null;
	/** The record's path is absolute and its real path is the listed one. */
	pathOk: boolean;
	/** The worktree's `.git` is a file that points into the repo's own `worktrees/` folder, whose `gitdir` points back. */
	linkOk: boolean;
	/** git says it is locked, and the lock is this record's own lease (`isOwnLease`). */
	leaseOwn: boolean;
	owner: OwnerState;
	/** The parent owner's task, when the record has one: terminal, active or unknown. */
	parent: OwnerState;
	event: TeardownEvent | null;
	/** The branch tip is an ancestor of main (null: git could not say, or there is no main). */
	tipInMain: boolean | null;
	/** The branch is known to have held a commit of its own: recorded by an earlier look, or seen now as a commit outside main. */
	ownCommit: boolean;
	/** `git rev-list --count main..<tip>` (null: unknown). */
	commitsOutsideMain: number | null;
	/** The changed paths that are not scratch: changes, untracked and ignored files, hidden edits (null: git could not say). */
	changed: string[] | null;
}

export type Teardown =
	| { action: 'remove'; reason: string }
	| { action: 'card'; reason: string; unique: string; onlyIgnored: boolean }
	| { action: 'keep'; reason: string };

const keep = (reason: string): Teardown => ({ action: 'keep', reason });

/** Why the owner is done with the worktree, or null when it is not. The two weak reasons never apply to a worktree whose own tasks are still running. */
export function releaseReason(facts: Pick<TeardownFacts, 'record' | 'owner' | 'parent' | 'event' | 'tipInMain'> & { ownCommit: boolean }): string | null {
	const { record } = facts;
	if (facts.event === 'merge-kept') return 'its branch was merged and the merge kept';
	if (facts.event === 'peer-closed') return 'its peer is finished and closed';
	if (facts.owner === 'terminal') return `its task${record.ownerTasks.length === 1 ? '' : 's'} ${record.ownerTasks.join(', ')} ${record.ownerTasks.length === 1 ? 'is' : 'are'} done or gone from the board`;
	if (facts.owner === 'active') return null;
	if (facts.parent === 'terminal') return `its parent's task ${record.parentOwner?.task ?? ''} is done or gone from the board (the cascade)`;
	if (facts.tipInMain === true && facts.ownCommit) return 'its branch is merged into main';
	return null;
}

/** The allowlist at the top of this file, in order. */
export function decideTeardown(facts: TeardownFacts): Teardown {
	const { record, listed } = facts;
	if (!facts.repoAllowed) return keep(`its repo ${record.repo || '(none recorded)'} is not one this dashboard works in`);
	if (!listed) return keep('git does not list it in the recorded repo');
	if (listed.main) return keep('it is the main checkout');
	if (listed.bare) return keep('it is a bare repo');
	if (!facts.pathOk) return keep('its real path is not the path git lists');
	if (!facts.linkOk) return keep('its .git file does not point into the recorded repo');
	if (listed.detached || listed.branch === null) return keep('git has no branch checked out there (detached head, a rebase or a bisect in progress)');
	if (listed.branch !== record.branch) return keep(`the record names branch ${record.branch} but git has ${listed.branch} checked out`);
	if (listed.locked && !facts.leaseOwn) return keep(`it is locked${listed.lockReason ? ` (${listed.lockReason})` : ''}: a live worker holds it`);
	const why = releaseReason({ record, owner: facts.owner, parent: facts.parent, event: facts.event, tipInMain: facts.tipInMain, ownCommit: facts.ownCommit });
	if (!why) return keep(facts.owner === 'unknown' ? 'its owner task cannot be read from the board (or none is recorded), and its branch is not merged into main' : 'its owner task is still running and its branch is not merged into main');
	if (listed.locked && facts.owner !== 'terminal' && facts.event === null) return keep('it holds its own lease, which only its own owner finishing (or a kept merge, or a closed peer) lets go of');
	if (facts.commitsOutsideMain === null || facts.changed === null) return keep('git could not say what is in it');
	const unique = [
		...(facts.commitsOutsideMain > 0 ? [`${facts.commitsOutsideMain} commit${facts.commitsOutsideMain === 1 ? '' : 's'} not in main`] : []),
		...(facts.changed.length ? [`${facts.changed.length} changed, untracked or ignored file${facts.changed.length === 1 ? '' : 's'} (${facts.changed.slice(0, 5).join(', ')}${facts.changed.length > 5 ? ', ...' : ''})`] : []),
	];
	if (unique.length) return { action: 'card', reason: `${why}, but it holds ${unique.join(' and ')}`, unique: unique.join('; '), onlyIgnored: facts.commitsOutsideMain === 0 && facts.changed.every((entry) => entry.endsWith(IGNORED_MARK)) };
	return { action: 'remove', reason: `${why}; clean, nothing outside main` };
}

/** The status shows scratch under the root `.temp/` (untracked or ignored; an ignored nested one is removed with the forced removal, an untracked nested one is work): the folder is set aside before a removal and deleted only after it succeeded. */
export const hasScratch = (statusOutput: string): boolean => statusOutput.split('\0').some((entry) => (entry.startsWith('?? ') || entry.startsWith('!! ')) && isRootScratch(entry.slice(3).replace(/\/$/, '')));

/** The card's recommended option: a merge cannot carry a file git ignores, so when only such files are left the advice is to compare them, not to commit them. */
function leftoverAdvice(branch: string, onlyIgnored: boolean): { option: string; recommendation: string } {
	if (onlyIgnored) {
		return {
			option: '- **Compare the files first (recommended):** the session compares each ignored file with the one in the main checkout and tells you which are the same, which differ and which exist only here. Nothing is deleted until you answer again.',
			recommendation: 'Compare the files first: every commit of the branch is already in main and git ignores what is left, so there is nothing to commit or merge, but a file that exists only here would be lost with the folder.',
		};
	}
	return {
		option: `- **Save the work first (recommended):** commit it on \`${branch}\` and merge it (\`merge.ts\`); the next \`worktree.ts sweep\` then removes the worktree. Costs the usual merge.`,
		recommendation: 'Save the work first: it is the only choice that cannot lose anything, and the sweep never forces a removal.',
	};
}

/** The destructive question card for a worktree that holds work the sweep will not delete (the shape of domain/question-card.ts). */
export function worktreeCard(record: WorktreeRecord, teardown: { reason: string; unique: string; onlyIgnored: boolean }): { title: string; body: string } {
	const owner = `${record.ownerKind}${record.ownerSession ? ` ${record.ownerSession}` : ''}${record.ownerTasks.length ? `, task${record.ownerTasks.length === 1 ? '' : 's'} ${record.ownerTasks.join(', ')}` : ''}`;
	const advice = leftoverAdvice(record.branch, teardown.onlyIgnored);
	return {
		title: `Worktree ${record.path} holds work that is not in main`,
		body: [
			'## Question',
			'',
			`Keep or discard the work in the finished worktree \`${record.path}\` (branch \`${record.branch}\`)?`,
			'',
			'## Context',
			'',
			`The worktree's owner (${owner}) is done, so the cleanup sweep looked at it. ${teardown.reason}. It holds ${teardown.unique}. The sweep deleted nothing and never deletes the branch; it filed this card once and will not ask again.`,
			'',
			'## Options',
			'',
			advice.option,
			'- Keep it as it is: nothing changes and the sweep stays quiet; the folder and its files stay on disk until you remove them.',
			`- Discard the work: only you decide that, and only after you have looked at the folder; remove the worktree at the path above yourself once you are sure. The branch \`${record.branch}\` stays, but uncommitted, untracked and ignored files are lost for good. This card holds no command to paste, on purpose.`,
			'',
			'## Recommendation',
			'',
			advice.recommendation,
			'',
		].join('\n'),
	};
}
