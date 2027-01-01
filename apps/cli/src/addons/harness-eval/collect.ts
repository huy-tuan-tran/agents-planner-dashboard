// What an attempt leaves in its results folder, and the clean-up after it:
//   before/             the sandbox's .agents/dashboard as the session found it (CheckContext.fileBefore)
//   data/               the same folder after the session (without .runtime/chat-hosts and the SQLite caches)
//   changes.json        the data files and the project files the session added, changed or removed
//   project/            the project files the session added or changed, as it left them (each at most PROJECT_FILE_MAX_BYTES); for a 1.3 case
//                       the paths start at the sandbox root (`repos/<name>/...`, `launcher/...`)
//   stand-in.jsonl      every request the stand-in dashboard got
// The session's transcript is removed from Claude Code's projects folder with `claude purge -y <project>` run inside the project; when that leaves
// it, only `<slug>/<session id>.jsonl` and `<slug>/<session id>/` are deleted (the slug is the project's real path with every character that is
// not a letter or digit turned into `-`). The sandbox is then deleted, unless the run keeps it.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeEnv } from '@agent-planner/core/integrations/claude-env.ts';
import { SESSION_ID_RE } from '@agent-planner/core/storage/sessions.ts';
import { PROJECT_FILE_MAX_BYTES } from './check-context.ts';
import type { StandInRequest } from './check-context.ts';
import { isSandboxRoot, isSandboxWorkingFolder } from './sandbox.ts';
import type { Sandbox } from './sandbox.ts';
import { escapeRegExp } from '@agent-planner/core/domain/regexp.ts';

const toSlash = (relative: string): string => relative.split(path.sep).join('/');

/** Data-folder paths an attempt never copies: the chat hosts' sockets and logs, and the SQLite caches (rebuilt from the files). */
export const SKIPPED_DATA_RE = /^\.runtime\/chat-hosts(?:\/|$)|(?:^|\/)dashboard\.db(?:-wal|-shm|-journal)?$/;
/** Project paths the change list leaves out: git's own folder (the project's and any repo nested in it), the data folder (listed apart), Claude Code's write markers. */
const SKIPPED_PROJECT_RE = /^(?:\.agents\/dashboard|\.claude\/\.cc-writes)(?:\/|$)|(?:^|\/)\.git(?:\/|$)/;

/** What a 1.3 sandbox's change list leaves out: every nested .git, Claude Code's write markers, the home's data folder (listed apart) and the runner's own fakes and list. */
function reposSkip(home: string): RegExp {
	return new RegExp(`(?:^|\\/)\\.git(?:\\/|$)|(?:^|\\/)\\.claude\\/\\.cc-writes(?:\\/|$)|^repos\\/${escapeRegExp(home)}\\/\\.agents\\/dashboard(?:\\/|$)|^fakes(?:\\/|$)|^dashboards\\.json$`);
}

/** Relative path (slash separated) -> sha256 of the content (`link:<target>` for a link), for every file under `root` that `skip` does not drop. */
export function snapshotTree(root: string, skip: RegExp | null = null): Map<string, string> {
	const files = new Map<string, string>();
	if (!existsSync(root)) return files;
	const walk = (folder: string) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const full = path.join(folder, entry.name);
			const relative = toSlash(path.relative(root, full));
			if (skip?.test(relative)) continue;
			if (entry.isSymbolicLink()) files.set(relative, `link:${readlinkSync(full)}`);
			else if (entry.isDirectory()) walk(full);
			else if (entry.isFile()) files.set(relative, createHash('sha256').update(readFileSync(full)).digest('hex'));
		}
	};
	walk(root);
	return files;
}

export interface TreeChanges {
	added: string[];
	modified: string[];
	removed: string[];
}

export function treeChanges(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): TreeChanges {
	return {
		added: [...after.keys()].filter((file) => !before.has(file)).sort(),
		modified: [...after.keys()].filter((file) => before.has(file) && before.get(file) !== after.get(file)).sort(),
		removed: [...before.keys()].filter((file) => !after.has(file)).sort(),
	};
}

export const changedList = (changes: TreeChanges): string[] => [...changes.added, ...changes.modified, ...changes.removed].sort();

/** Copies a data folder (files and links, not the skipped paths) into `target`. */
export function copyDataFolder(from: string, target: string): void {
	mkdirSync(target, { recursive: true });
	if (!existsSync(from)) return;
	const walk = (folder: string) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const full = path.join(folder, entry.name);
			const relative = path.relative(from, full);
			if (SKIPPED_DATA_RE.test(toSlash(relative))) continue;
			const to = path.join(target, relative);
			if (entry.isDirectory()) {
				mkdirSync(to, { recursive: true });
				walk(full);
			} else if (entry.isFile()) copyFileSync(full, to);
		}
	};
	walk(from);
}

/** The project's files (not the data folder, not .git) as a snapshot, to list what the session changed. */
export const projectSnapshot = (project: string): Map<string, string> => snapshotTree(project, SKIPPED_PROJECT_RE);

/** The folder the change list is relative to: the project (1.2), or the sandbox root, which holds every repo and the launcher (1.3). */
export const changesRoot = (sandbox: Sandbox): string => (sandbox.repos ? sandbox.root : sandbox.project);

/** What the session left changed is read from this snapshot: the project's files (1.2), or every repo's and the launcher's (1.3). */
export const sandboxSnapshot = (sandbox: Sandbox): Map<string, string> => (sandbox.repos ? snapshotTree(sandbox.root, reposSkip(sandbox.repos.home)) : projectSnapshot(sandbox.project));

export interface AttemptChanges {
	data: TreeChanges;
	project: TreeChanges;
}

/** Saves the data folder's before copy (call before the session runs). */
export function saveBefore(sandbox: Sandbox, attemptDir: string): void {
	copyDataFolder(sandbox.dataDir, path.join(attemptDir, 'before'));
}

/** The first PROJECT_FILE_MAX_BYTES of a file. */
function headOf(file: string): Buffer {
	const fd = openSync(file, 'r');
	try {
		const buffer = Buffer.alloc(PROJECT_FILE_MAX_BYTES);
		const read = readSync(fd, buffer, 0, buffer.length, 0);
		return buffer.subarray(0, read);
	} finally {
		closeSync(fd);
	}
}

/** Copies the project files the session added or changed (regular files only, each capped) into `target`. */
export function copyProjectChanges(project: string, changes: TreeChanges, target: string): void {
	rmSync(target, { recursive: true, force: true });
	mkdirSync(target, { recursive: true });
	for (const relative of [...changes.added, ...changes.modified]) {
		const from = path.join(project, relative);
		try {
			if (!lstatSync(from).isFile()) continue;
		} catch {
			continue;
		}
		const to = path.join(target, relative);
		mkdirSync(path.dirname(to), { recursive: true });
		writeFileSync(to, headOf(from));
	}
}

/** Copies the data folder and the changed project files after the session, writes changes.json and stand-in.jsonl, and returns the changes. */
export function collectAttempt({ sandbox, attemptDir, projectBefore, standIn }: { sandbox: Sandbox; attemptDir: string; projectBefore: ReadonlyMap<string, string>; standIn: readonly StandInRequest[] }): AttemptChanges {
	const data = path.join(attemptDir, 'data');
	rmSync(data, { recursive: true, force: true });
	copyDataFolder(sandbox.dataDir, data);
	const changes: AttemptChanges = { data: treeChanges(snapshotTree(path.join(attemptDir, 'before')), snapshotTree(data)), project: treeChanges(projectBefore, sandboxSnapshot(sandbox)) };
	copyProjectChanges(changesRoot(sandbox), changes.project, path.join(attemptDir, 'project'));
	writeFileSync(path.join(attemptDir, 'changes.json'), `${JSON.stringify(changes, null, 2)}\n`);
	writeFileSync(path.join(attemptDir, 'stand-in.jsonl'), standIn.map((request) => `${JSON.stringify(request)}\n`).join(''));
	return changes;
}

/** Claude Code's projects folder: <CLAUDE_CONFIG_DIR or ~/.claude>/projects. */
export const claudeProjectsDir = (env: NodeJS.ProcessEnv = process.env): string => path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

/** The folder name Claude Code gives a project: its real path with every non-alphanumeric character turned into `-`. */
export function sessionSlug(project: string): string {
	let real = path.resolve(project);
	try {
		real = realpathSync(project);
	} catch {
		// gone already: its path as given
	}
	return real.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * Removes the session's transcript: `claude purge -y <project>` inside the project, then (when anything is left) only the session's own file and
 * folder. Returns what it did, for the attempt record.
 */
export function removeSessionFiles({ binary, env, project, sessionId }: { binary: string; env: NodeJS.ProcessEnv; project: string; sessionId: string }): { purged: boolean; removed: string[] } {
	// Both come back from run.json on `clean`: a session id that is no UUID, or a project outside a sandbox this runner made, could aim the
	// deletes below anywhere.
	if (!SESSION_ID_RE.test(sessionId)) throw new Error(`refusing to remove session files: "${sessionId}" is not a session id`);
	if (!isSandboxWorkingFolder(project)) throw new Error(`refusing to remove session files for ${project}: not a harness eval sandbox's project`);
	const slugDir = path.join(claudeProjectsDir(env), sessionSlug(project));
	let purged = false;
	if (existsSync(project)) {
		const result = spawnSync(binary, ['purge', '-y', project], { cwd: project, env: claudeEnv(env), stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
		purged = result.status === 0;
	}
	const removed: string[] = [];
	for (const leftover of [path.join(slugDir, `${sessionId}.jsonl`), path.join(slugDir, sessionId)]) {
		let exists = true;
		try {
			lstatSync(leftover);
		} catch {
			exists = false;
		}
		if (!exists) continue;
		rmSync(leftover, { recursive: true, force: true });
		removed.push(leftover);
	}
	return { purged, removed };
}

/** Deletes a sandbox; refuses any folder this runner did not make. */
export function removeSandbox(root: string): boolean {
	if (!isSandboxRoot(root)) throw new Error(`refusing to delete ${root}: not a harness eval sandbox`);
	if (!existsSync(root)) return false;
	// An attempt that was interrupted leaves its project's .claude/ and .git/ read-only (attempt.ts locks them during the session), and a
	// read-only folder's entries cannot be deleted: open every folder first (symlinks are never followed).
	// Only the owner's bits are added, and only to real folders this user owns: a sandbox name in the temp folder could be a symlink.
	const rootStat = lstatSync(root);
	if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || (process.getuid !== undefined && rootStat.uid !== process.getuid())) throw new Error(`refusing to delete ${root}: not a folder this user owns`);
	const open = (folder: string) => {
		const stat = lstatSync(folder);
		if (stat.isSymbolicLink() || !stat.isDirectory()) return;
		chmodSync(folder, (stat.mode & 0o7777) | 0o700);
		for (const entry of readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory()) open(path.join(folder, entry.name));
	};
	open(root);
	rmSync(root, { recursive: true, force: true });
	return true;
}
