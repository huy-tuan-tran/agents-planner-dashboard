// Whether a project's listed repo folders are what they claim to be on disk: an existing git checkout root, not the filesystem root or the home
// directory. Kept out of projects.ts's parsing (which stays a pure, cheap read of project.json that every page and hook runs) and run where a
// folder is about to be trusted: when repos are written (setProjectRepos) and before the CLIs run git in one (project-repos.ts, repoPath).

import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ProjectRepo } from '../types/projects.ts';
import { realOrNull } from './fs-safe.ts';

/** The git checkout root of `folder` as git reports it (fixed argv, no hooks, no fsmonitor), or null when it is not inside a checkout. */
function gitToplevel(folder: string): string | null {
	const run = spawnSync('git', ['-C', folder, '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 10000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
	return run.status === 0 ? realOrNull(run.stdout.trim()) : null;
}

export type OnDiskCheck = { ok: true; repos: ProjectRepo[] } | { ok: false; reason: string };

/** `repos` with every path replaced by its real path, or the first path that is missing, not a directory, too broad, or not a git checkout root. */
export function validateReposOnDisk(repos: readonly ProjectRepo[]): OnDiskCheck {
	const checked: ProjectRepo[] = [];
	for (const repo of repos) {
		const resolved = realOrNull(repo.path);
		if (!resolved || !statSync(resolved).isDirectory()) return { ok: false, reason: `repo "${repo.name}": ${repo.path} is not an existing folder` };
		if (resolved === path.parse(resolved).root || resolved === realOrNull(homedir())) return { ok: false, reason: `repo "${repo.name}": ${resolved} is the root or the home directory, not a repo` };
		if (gitToplevel(resolved) !== resolved) return { ok: false, reason: `repo "${repo.name}": ${resolved} is not the root of a git checkout` };
		checked.push({ ...repo, path: resolved });
	}
	return { ok: true, repos: checked };
}
