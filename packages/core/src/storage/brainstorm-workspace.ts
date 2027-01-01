// The Brainstorm workspace: the one folder the project's Brainstorm session writes and may read files from for its cards
// (`<data folder>/projects/<id>/brainstorm/temp/`, `brainstormWorkspace` in locations.ts; the user, 2026-12-09, specs/addons/chat-engine.md,
// "The Brainstorm session"). Every rule about "is this path in the workspace" is this one function, so the workspace can grow (copies of repos, a
// throwaway dashboard, screenshots) without a second copy of the check: the session's Write and Edit tools and its `--body-file`
// (apps/server/src/addons/chat-engine/chat-host/ask-policy.ts) and the card CLI's own checks (apps/cli/ask-card.ts) all call it.

import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { brainstormWorkspace } from './locations.ts';

/** The real path of `file`, in the letter case the disk has; for a path that is not there, its nearest existing folder's real path with the rest added back. */
export function realPathOrSelf(file: string): string {
	try {
		return realpathSync.native(file);
	} catch {
		const parent = path.dirname(file);
		return parent === file ? file : path.join(realPathOrSelf(parent), path.basename(file));
	}
}

/**
 * Where `file` stands against the workspace folder: `inside` (a file in it, by a path whose every part, a dangling end included, is a real folder or
 * file of it: `real` is the real path), `symlink` (named inside it, but a link on the way leads elsewhere) or `outside` (anywhere else, the folder
 * itself included). `..` is resolved first, so a climb out is `outside`.
 */
export function brainstormWorkspaceCheck(file: string, workspace: string): { state: 'inside'; real: string; relative: string } | { state: 'symlink' | 'outside' } {
	const root = path.resolve(workspace);
	const target = path.resolve(file);
	const relative = path.relative(root, target);
	if (relative === '' || relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) return { state: 'outside' };
	const real = realPathOrSelf(target);
	if (real.toLowerCase() !== path.join(realPathOrSelf(root), relative).toLowerCase()) return { state: 'symlink' };
	return { state: 'inside', real, relative };
}

/** Whether `file` is a file inside the workspace by a path with no link on the way and no second hard link (`brainstormWorkspaceCheck`): the one yes or no every caller can ask. */
export function insideBrainstormWorkspace(file: string, workspace: string): boolean {
	const where = brainstormWorkspaceCheck(file, workspace);
	if (where.state !== 'inside') return false;
	try {
		// A regular file with another name elsewhere (a hard link) is a way out too.
		return lstatSync(where.real).nlink <= 1;
	} catch {
		return true;
	}
}

/** The workspace of a project, made (owner only) when it is not there: the one place any project's workspace is created, on its first use. */
export function ensureBrainstormWorkspace(dataDir: string, projectId: string): string {
	const folder = brainstormWorkspace(dataDir, projectId);
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	return folder;
}
