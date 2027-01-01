// The pinned tree of an autopilot merge: main's code as it is before `git merge`, in a detached git worktree outside the repo.
// A branch under merge must never run against the real data folder before the merge is kept (specs/decisions.md, 2026-12-09, "a branch under
// merge never runs against the real data"): merge.ts runs every command that writes the data folder (the record, `pending.ts add review`) from this
// tree, and only typecheck, tests and build run on the merged tree, with a throwaway data folder.

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RunStep } from './merge-run.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';

export type PinnedTree = { ok: true; dir: string; release: () => void } | { ok: false; message: string };

const WORKSPACE_PARENTS = ['apps', 'packages'];

/** The workspace folders of a checkout (`apps/*`, `packages/*`), relative to it. */
function workspaceFolders(checkout: string): string[] {
	return WORKSPACE_PARENTS.flatMap((parent) => {
		const folder = path.join(checkout, parent);
		return existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(parent, entry.name)) : [];
	});
}

/**
 * Gives the pinned tree the repo's node_modules without a `bun install`: each entry is a link to the repo's own. Bun links a workspace package
 * relatively (node_modules/@agent-planner/core -> ../../packages/core), so a linked @agent-planner folder would load the merged code: it is made a
 * folder of the pinned tree whose links lead to the pinned tree's own packages.
 */
export function linkNodeModules(repoDir: string, pinnedDir: string): void {
	for (const folder of ['.', ...workspaceFolders(pinnedDir)]) {
		const source = path.join(repoDir, folder, 'node_modules');
		if (!existsSync(source)) continue;
		const target = path.join(pinnedDir, folder, 'node_modules');
		mkdirSync(target, { recursive: true });
		for (const entry of readdirSync(source)) {
			const from = path.join(source, entry);
			if (entry !== '@agent-planner') {
				symlinkSync(realpathSync(from), path.join(target, entry));
				continue;
			}
			mkdirSync(path.join(target, entry));
			for (const workspace of readdirSync(from)) {
				const link = path.join(from, workspace);
				const leadsInto = path.relative(repoDir, path.resolve(path.dirname(link), lstatSync(link).isSymbolicLink() ? readlinkSync(link) : link));
				symlinkSync(path.join(pinnedDir, leadsInto), path.join(target, entry, workspace));
			}
		}
	}
}

/**
 * A detached worktree of the repo's HEAD in a folder of its own under the OS temp folder, with the repo's node_modules linked. `release` removes it
 * (git worktree remove, then the folder). Any failure leaves nothing behind and answers `ok: false`: merge.ts refuses before git merges.
 */
export function pinTree(input: { repoDir: string; run: RunStep }): PinnedTree {
	const folder = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'merge-pinned-'));
	const dir = path.join(folder, 'tree');
	const release = (): void => {
		input.run('git', ['worktree', 'remove', '--force', dir], input.repoDir);
		rmSync(folder, { recursive: true, force: true });
		input.run('git', ['worktree', 'prune'], input.repoDir);
	};
	const added = input.run('git', ['worktree', 'add', '--detach', dir, 'HEAD'], input.repoDir);
	if (added.status !== 0) {
		release();
		return { ok: false, message: `git worktree add --detach ${dir} HEAD failed:\n${`${added.stdout}\n${added.stderr}`.trim()}` };
	}
	try {
		linkNodeModules(input.repoDir, dir);
	} catch (err) {
		release();
		return { ok: false, message: `could not link node_modules into ${dir}: ${errorMessage(err)}` };
	}
	return { ok: true, dir, release };
}
