// What worktree-setup.ts links into a new linked worktree from the main checkout, decided without changing anything (planWorktreeLinks), then
// applied (applyWorktreeLinks). An item is linked only when it exists in the source, is missing in the child and git does not track it there,
// so a link never replaces a path and never stands in for a tracked file.
// node_modules is shared only when it cannot point the child at the main checkout's code: Bun links a workspace package relatively
// (node_modules/@agent-planner/core -> ../../packages/core), so a shared node_modules would run the main checkout's packages from the child.
// A pnpm checkout never shares it either: a later `pnpm install` in the child would write through the link into the main checkout's node_modules.

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { readJsonFile } from '@agent-planner/core/storage/fs-safe.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';

/** The data folder's list of extra paths to link, one relative path per line (`#` starts a comment). */
export const WORKTREE_LINKS_FILE = 'worktree-links.txt';

/** The lockfiles a frozen install can follow, each with that install. The first one the source holds decides. */
const LOCKFILE_INSTALLS: readonly { lockfile: string; command: string[] }[] = [
	{ lockfile: 'bun.lock', command: ['bun', 'install', '--frozen-lockfile'] },
	{ lockfile: 'bun.lockb', command: ['bun', 'install', '--frozen-lockfile'] },
	{ lockfile: 'package-lock.json', command: ['npm', 'ci'] },
	{ lockfile: 'pnpm-lock.yaml', command: ['pnpm', 'install', '--frozen-lockfile'] },
	{ lockfile: 'yarn.lock', command: ['yarn', 'install', '--frozen-lockfile'] },
];

/** How the child gets its node_modules: linked from the source, installed from its own lockfile, or left alone (with why). */
export type NodeModulesPlan = { kind: 'link'; paths: string[] } | { kind: 'install'; command: string[]; reason: string } | { kind: 'none'; reason: string };

export interface WorktreeLinkPlan {
	/** Relative paths to link, each from the source to the same place in the child. */
	links: string[];
	/** Paths not linked, with the reason (shown so a missing link is never silent). */
	skipped: { path: string; reason: string }[];
	nodeModules: NodeModulesPlan;
}

export interface WorktreeLinkInput {
	/** The main checkout the links point into. */
	source: string;
	/** The new linked worktree. */
	child: string;
	/** The dashboard data folder that may hold worktree-links.txt, or null. */
	dataDir: string | null;
	/** The paths (of those given, relative to the child) that git tracks in the child. */
	trackedInChild: (paths: readonly string[]) => Set<string>;
}

/** A relative path that stays inside its checkout and is not git's own folder; anything else in worktree-links.txt is ignored. */
export function isSafeRelativePath(entry: string): boolean {
	if (!entry || path.isAbsolute(entry) || entry.includes('\0')) return false;
	const parts = entry.split(/[\\/]+/).filter(Boolean);
	return parts.length > 0 && !parts.some((part) => part === '..' || part === '.' || part === '.git');
}

const exists = (file: string): boolean => {
	try {
		lstatSync(file);
		return true;
	} catch {
		return false;
	}
};

const listDir = (dir: string): string[] => {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
};

/** `.env` and every `.env.*` at the source's top level. */
function envFilesOf(source: string): string[] {
	return listDir(source).filter((name) => name === '.env' || name.startsWith('.env.'));
}

/** The paths worktree-links.txt lists; unsafe lines are reported, not linked. */
function listedLinks(dataDir: string | null): { paths: string[]; rejected: string[] } {
	if (!dataDir) return { paths: [], rejected: [] };
	let text = '';
	try {
		text = readFileSync(path.join(dataDir, WORKTREE_LINKS_FILE), 'utf8');
	} catch {
		return { paths: [], rejected: [] };
	}
	const lines = text.split('\n').map((line) => line.replace(/#.*$/, '').trim()).filter(Boolean);
	return { paths: lines.filter(isSafeRelativePath).map((line) => path.normalize(line)), rejected: lines.filter((line) => !isSafeRelativePath(line)) };
}

/** The workspace folders the source's package.json names (`dir/*` and plain paths; other globs are not expanded). */
export function workspaceFolders(source: string): string[] {
	const pkg = objectFields(readJsonFile(path.join(source, 'package.json'), null));
	const declared = Array.isArray(pkg?.workspaces) ? pkg.workspaces : objectFields(pkg?.workspaces)?.packages;
	const patterns = Array.isArray(declared) ? declared.filter((item): item is string => typeof item === 'string') : [];
	const folders = new Set<string>();
	for (const pattern of patterns) {
		const parent = pattern.endsWith('/*') ? pattern.slice(0, -2) : null;
		if (parent !== null && isSafeRelativePath(parent)) {
			for (const name of listDir(path.join(source, parent))) if (existsSync(path.join(source, parent, name, 'package.json'))) folders.add(path.join(parent, name));
		} else if (isSafeRelativePath(pattern) && !/[*?[{]/.test(pattern)) folders.add(path.normalize(pattern));
	}
	return [...folders].sort();
}

const isInside = (folder: string, file: string): boolean => {
	const relative = path.relative(folder, file);
	return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/** The first link in a node_modules folder (top level and `@scope/` level) that resolves into the checkout's own code, or null. */
export function workspaceLinkIn(nodeModules: string, checkout: string): string | null {
	const realCheckout = realpathSync(checkout);
	const entries = listDir(nodeModules).flatMap((name) => (name.startsWith('@') ? listDir(path.join(nodeModules, name)).map((inner) => path.join(name, inner)) : [name]));
	for (const entry of entries) {
		const file = path.join(nodeModules, entry);
		try {
			if (!lstatSync(file).isSymbolicLink()) continue;
			const target = realpathSync(file);
			if (isInside(realCheckout, target) && !target.split(path.sep).includes('node_modules')) return path.relative(checkout, file);
		} catch {
			// a dangling link points nowhere, so not into the checkout
		}
	}
	return null;
}

function planNodeModules(source: string, child: string): NodeModulesPlan {
	const folders = ['.', ...workspaceFolders(source)].map((folder) => path.join(folder, 'node_modules'));
	const inSource = folders.filter((folder) => exists(path.join(source, folder)));
	if (!inSource.length) return { kind: 'none', reason: 'the main checkout has no node_modules' };
	if (exists(path.join(child, 'node_modules'))) return { kind: 'none', reason: 'the worktree has its own node_modules' };
	const lock = LOCKFILE_INSTALLS.find(({ lockfile }) => existsSync(path.join(source, lockfile)));
	if (!lock) return { kind: 'none', reason: 'the main checkout has no lockfile, so node_modules can be neither shared nor installed frozen' };
	const install = (reason: string): NodeModulesPlan => ({ kind: 'install', command: lock.command, reason });
	// pnpm rewrites node_modules (its virtual store and every dependency link) on any later install, and that write goes through a linked
	// node_modules into the main checkout's, so removing the worktree would break the main checkout (terrarium-defense, 2026-12-21, imp-55).
	if (lock.command[0] === 'pnpm' || exists(path.join(source, 'node_modules', '.pnpm'))) return install('pnpm writes through a linked node_modules into the main checkout\'s, so the worktree gets its own');
	const childLock = path.join(child, lock.lockfile);
	if (!existsSync(childLock) || !readFileSync(childLock).equals(readFileSync(path.join(source, lock.lockfile)))) return install(`${lock.lockfile} differs from the main checkout's`);
	for (const folder of inSource) {
		const link = workspaceLinkIn(path.join(source, folder), source);
		if (link) return install(`${link} links into the main checkout's own code`);
	}
	return { kind: 'link', paths: inSource.map((folder) => path.normalize(folder)) };
}

/** Decides every link and the node_modules step. Reads only; changes nothing. */
export function planWorktreeLinks({ source, child, dataDir, trackedInChild }: WorktreeLinkInput): WorktreeLinkPlan {
	const listed = listedLinks(dataDir);
	const candidates = [...new Set([...envFilesOf(source), path.join('.claude', 'settings.local.json'), ...listed.paths])];
	const present = candidates.filter((entry) => exists(path.join(source, entry)));
	const tracked = trackedInChild(present);
	const links: string[] = [];
	const skipped = listed.rejected.map((entry) => ({ path: entry, reason: `not a relative path inside the checkout (${WORKTREE_LINKS_FILE})` }));
	for (const entry of present) {
		if (tracked.has(entry)) skipped.push({ path: entry, reason: 'tracked by git in the worktree' });
		else if (exists(path.join(child, entry))) skipped.push({ path: entry, reason: 'already in the worktree' });
		else links.push(entry);
	}
	return { links, skipped, nodeModules: planNodeModules(source, child) };
}

/**
 * Whether a folder (or, when it does not exist yet, its nearest existing ancestor) really lies inside the child: a tracked symlink in the child
 * (`.claude`, a workspace folder, a prefix in worktree-links.txt) would otherwise make a link or a folder land outside the checkout.
 */
function staysInside(realChild: string, folder: string): boolean {
	let existing = folder;
	while (!exists(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
	try {
		const real = realpathSync(existing);
		return real === realChild || isInside(realChild, real);
	} catch {
		return false;
	}
}

/**
 * Links each path from the source into the child (creating its parent folder), skipping one that appeared meanwhile and refusing one whose folder
 * resolves outside the child. -> the paths linked, and those refused
 */
export function applyWorktreeLinks(source: string, child: string, paths: readonly string[]): { linked: string[]; refused: string[] } {
	const realChild = realpathSync(child);
	const linked: string[] = [];
	const refused: string[] = [];
	for (const entry of paths) {
		const target = path.join(child, entry);
		if (exists(target)) continue;
		const folder = path.dirname(target);
		if (!staysInside(realChild, folder)) {
			refused.push(entry);
			continue;
		}
		mkdirSync(folder, { recursive: true });
		if (!staysInside(realChild, folder)) {
			refused.push(entry);
			continue;
		}
		symlinkSync(path.join(source, entry), target);
		linked.push(entry);
	}
	return { linked, refused };
}
