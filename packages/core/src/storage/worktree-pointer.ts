// The child pointer: how a child worktree that peers.ts opened finds the main session's checkout and data folder. Orca puts worktrees in
// sibling folders, so walking up from a child finds no data folder (or the child's own tracked copy). peers.ts writes one pointer per child
// worktree before it starts the worker; dataDir()'s fallback and worktree-setup.ts read it from inside the child, which knows its own name (its
// folder's name, which Orca takes from --name).
//   ~/.cache/agent-planner/worktrees/<first 12 hex of sha256(the repo's git common dir)>-<child name>.json
// The pointer is keyed by the repo, not by a checkout: the main session may itself run in a linked worktree, and every checkout of one repo (the
// main session's, the child's, ORCA_ROOT_PATH) resolves to the same git common dir (gitCommonDir, which reads .git files and runs no git). The
// hash keeps two repos that use the same plan ids apart, and any folder inside a checkout (a monorepo package as the project) finds the same file.
// Only this user may read or write them: the folder is 0700, each file 0600, and a pointer file that is a symlink is refused, read or written.
// DASHBOARD_WORKTREE_POINTERS_DIR replaces the folder (the tests set it).

import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { MainSessionOwner } from '../types/sessions.ts';
import { readJsonFile, realOrResolved } from './fs-safe.ts';
import { jsonObject, objectFields } from './json-fields.ts';
import { PEER_WORKTREE_RE } from './peer-ids.ts';

/** What a child worktree needs to reach the main checkout's dashboard. */
export interface ChildPointer {
	/** The real path of the checkout the main session runs in: the source of the child's links. */
	mainCheckout: string;
	/** The main session's data folder (plans/, projects/, .runtime/). */
	dataDir: string;
	/** The root plan the peer works for. */
	plan: string;
	/** The owner whose main session opened the peer. */
	owner: MainSessionOwner;
	/** The child worktree's name. */
	childName: string;
	createdAt: string;
}

export function childPointersDir(env: NodeJS.ProcessEnv = process.env): string {
	return env.DASHBOARD_WORKTREE_POINTERS_DIR ? path.resolve(env.DASHBOARD_WORKTREE_POINTERS_DIR) : path.join(env.HOME || homedir(), '.cache', 'agent-planner', 'worktrees');
}

/** The nearest folder at or above `start` that holds a `.git`, or null. */
function checkoutRootOf(start: string): string | null {
	for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
		if (existsSync(path.join(dir, '.git'))) return dir;
		if (path.dirname(dir) === dir) return null;
	}
}

/**
 * The repo's shared git folder for any folder inside a checkout of it (the nearest `.git` at or above): that `.git` when it is a folder; for a
 * linked worktree, whose `.git` is a file, its `gitdir:` folder's `commondir`. A submodule's gitdir (`.git/modules/<name>`) has no commondir and
 * is its own repo. Null outside git.
 */
export function gitCommonDir(folder: string): string | null {
	const checkout = checkoutRootOf(folder);
	if (!checkout) return null;
	const dotGit = path.join(checkout, '.git');
	try {
		if (statSync(dotGit).isDirectory()) return realOrResolved(dotGit);
		const gitdirLine = readFileSync(dotGit, 'utf8').match(/^gitdir:[ \t]*(.+?)[ \t]*$/m)?.[1];
		if (!gitdirLine) return null;
		const gitdir = path.resolve(checkout, gitdirLine);
		let commondir = '';
		try {
			commondir = readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim();
		} catch {
			// no commondir: a submodule or an old layout, its gitdir is the repo's own
		}
		return realOrResolved(commondir ? path.resolve(gitdir, commondir) : gitdir);
	} catch {
		return null;
	}
}

/**
 * Where the pointer of `childName` lives, from any folder of any checkout of the repo (the main session's project, the child itself,
 * ORCA_ROOT_PATH): keyed by the repo's git common dir, or by the folder's own real path outside git. Throws for a name that is not a worktree name.
 */
export function childPointerPath(checkout: string, childName: string, env: NodeJS.ProcessEnv = process.env): string {
	if (!PEER_WORKTREE_RE.test(childName) || childName === 'current') throw new Error(`invalid child worktree name: ${JSON.stringify(childName)}`);
	const repoHash = createHash('sha256').update(gitCommonDir(checkout) ?? realOrResolved(checkout)).digest('hex').slice(0, 12);
	return path.join(childPointersDir(env), `${repoHash}-${childName}.json`);
}

const isSymlink = (file: string): boolean => {
	try {
		return lstatSync(file).isSymbolicLink();
	} catch {
		return false;
	}
};

/** Writes the pointer (0600, in a 0700 folder) through a temporary file and a rename; refuses a pointer file that is a symlink. */
export function writeChildPointer(pointer: ChildPointer, env: NodeJS.ProcessEnv = process.env): string {
	const file = childPointerPath(pointer.mainCheckout, pointer.childName, env);
	const folder = path.dirname(file);
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	chmodSync(folder, 0o700);
	if (isSymlink(file)) throw new Error(`refusing to write the child pointer ${file}: it is a symlink`);
	const temp = path.join(folder, `.${path.basename(file)}.${process.pid}.${Date.now().toString(36)}.tmp`);
	try {
		writeFileSync(temp, `${JSON.stringify({ ...pointer, mainCheckout: realOrResolved(pointer.mainCheckout) }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
		renameSync(temp, file);
	} catch (err) {
		rmSync(temp, { force: true });
		throw err;
	}
	return file;
}

/** The pointer of `childName`, found from any checkout of the repo, or null when it is missing or does not read as one. */
export function readChildPointer(checkout: string, childName: string, env: NodeJS.ProcessEnv = process.env): ChildPointer | null {
	let file: string;
	try {
		file = childPointerPath(checkout, childName, env);
	} catch {
		return null;
	}
	if (isSymlink(file)) return null;
	const fields = jsonObject(readJsonFile(file, null));
	const owner = objectFields(fields?.owner);
	if (!fields || !owner || (owner.kind !== 'plan' && owner.kind !== 'project') || typeof owner.id !== 'string') return null;
	const { mainCheckout, dataDir, plan, childName: name, createdAt } = fields;
	if (typeof mainCheckout !== 'string' || !path.isAbsolute(mainCheckout) || typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) return null;
	if (typeof plan !== 'string' || name !== childName || typeof createdAt !== 'string') return null;
	return { mainCheckout, dataDir, plan, owner: { kind: owner.kind, id: owner.id }, childName, createdAt };
}

export function removeChildPointer(checkout: string, childName: string, env: NodeJS.ProcessEnv = process.env): void {
	rmSync(childPointerPath(checkout, childName, env), { force: true });
}

/** Every readable pointer of this repo (found from any checkout of it), with its file. */
export function listChildPointers(checkout: string, env: NodeJS.ProcessEnv = process.env): { file: string; pointer: ChildPointer }[] {
	const repoPrefix = path.basename(childPointerPath(checkout, 'probe', env)).slice(0, -'probe.json'.length);
	let names: string[];
	try {
		names = readdirSync(childPointersDir(env));
	} catch {
		return [];
	}
	return names.flatMap((name) => {
		if (!name.startsWith(repoPrefix) || !name.endsWith('.json')) return [];
		const pointer = readChildPointer(checkout, name.slice(repoPrefix.length, -'.json'.length), env);
		return pointer ? [{ file: path.join(childPointersDir(env), name), pointer }] : [];
	});
}
