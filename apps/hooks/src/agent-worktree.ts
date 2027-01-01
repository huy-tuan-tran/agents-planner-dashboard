// What the WorktreeCreate and WorktreeRemove hooks (worktree-create.ts, worktree-remove.ts) decide, apart from running git: the worktree's name,
// where it goes, which branch it gets and whether a path may be removed. Claude Code's own default is mirrored: <repo>/.claude/worktrees/<name>
// on branch worktree-<name>, where <name> is the slug Claude Code passes (`agent-<id>` for a subagent).

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { objectFields, textField } from '@agent-planner/core/storage/json-fields.ts';

/** Letters, digits, `-`, `_` and inner dots, 1 to 64 characters, starting with a letter or digit: one folder name and a safe branch tail. */
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The folder under the main checkout that holds the worktrees (Claude Code's own place for them). */
export const WORKTREES_FOLDER = path.join('.claude', 'worktrees');

/** The hook's `name` when it is a strict slug (no slash, no `..`, no `.lock` ending), else null. */
export function validWorktreeName(name: unknown): string | null {
	if (typeof name !== 'string' || !NAME_PATTERN.test(name) || name.includes('..') || name.endsWith('.') || name.endsWith('.lock')) return null;
	return name;
}

export const worktreePathFor = (root: string, name: string): string => path.join(root, WORKTREES_FOLDER, name);
export const branchFor = (name: string): string => `worktree-${name}`;

/** Whether `target` lies strictly inside `<root>/.claude/worktrees/` (resolved paths, and the real path of what exists, so a link cannot leave it). */
export function isManagedWorktreePath(root: string, target: string): boolean {
	if (!target || target.includes('\0') || !path.isAbsolute(target)) return false;
	const base = path.join(path.resolve(root), WORKTREES_FOLDER);
	const inside = (parent: string, child: string): boolean => {
		const relative = path.relative(parent, child);
		return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
	};
	const resolved = path.resolve(target);
	if (!inside(base, resolved)) return false;
	if (!existsSync(resolved)) return true;
	try {
		return existsSync(base) && inside(realpathSync(base), realpathSync(resolved));
	} catch {
		return false;
	}
}

/** The branch a worktree's removal may delete: only the one this hook made (`worktree-<name>` of the folder's own name). */
export const ownBranchOf = (worktreePath: string, branch: string): string | null => (validWorktreeName(path.basename(worktreePath)) && branch === branchFor(path.basename(worktreePath)) ? branch : null);

/** The command that builds the web pages in a new worktree, or why it is skipped. */
export function buildPlan(worktree: string): { command: string[] } | { skipped: string } {
	if (!existsSync(path.join(worktree, 'apps', 'web', 'package.json'))) return { skipped: 'no apps/web here, so nothing to build' };
	if (!existsSync(path.join(worktree, 'node_modules'))) return { skipped: 'no node_modules here, so the build cannot run' };
	return { command: ['bun', 'run', 'build'] };
}

/** The fields of the hook's stdin JSON these hooks read. Anything that is not a string reads as ''. */
export function readWorktreeInput(raw: string): { name: string; cwd: string; worktreePath: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		parsed = null;
	}
	const fields = objectFields(parsed) ?? {};
	return { name: textField(fields.name), cwd: textField(fields.cwd), worktreePath: textField(fields.worktree_path) };
}

// What the two worktree hooks share: their lines go to stderr, since stdout of worktree-create.ts is the path alone.
export const say = (line: string): void => console.error(`agent-planner: ${line}`);
export function fail(line: string): never {
	say(line);
	process.exit(1);
}
export const git = (root: string, ...args: string[]) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
/** The hook's input, '' when there is none. */
export function readStdin(): string {
	try {
		return readFileSync(0, 'utf8');
	} catch {
		return ''; // no stdin: refused by the hook
	}
}
