// Where a project's code is when it spans git repos: the home repo (the one that holds the data folder), the repos a project lists, the repo a
// session is in, and the one a `--repo <name>` flag names. A project with no `repos` is the home alone, so none of this changes what it does today.

import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { ProjectRepo } from '../types/projects.ts';
import { childWorktreeOf, dataDir, dataFolderHome, gitCheckoutOf, projectOfScope, projectRoot } from './locations.ts';
import { projectOf } from './membership.ts';
import { validateReposOnDisk } from './repo-checkout.ts';
import { REPO_NAME_RE, listProjectIds, readProject } from './projects.ts';

/**
 * The repo that holds the data folder, which is what every path stored relative to "the project" (plan markdown, history files, docs links) means.
 * The explicit overrides win (the tests pin the root with them); then the data folder's own repo (dataFolderHome), so a session in a member repo,
 * or in a linked worktree of one, still reads the home's files; else the caller's project root. A linked worktree of the home repo itself keeps its
 * own root while the data folder is the main checkout's (projectRoot's rule): its files are the ones its worker edits.
 */
export function homeRepo(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
	const configured = env.AGENT_PLANNER_PROJECT || env.DASHBOARD_REPO_ROOT;
	if (configured) return path.resolve(configured);
	try {
		const data = dataDir(env, cwd);
		const home = dataFolderHome(data);
		if (home) {
			const child = childWorktreeOf(env, cwd);
			const sameRepo = child !== null && real(child.mainCheckout) === real(home);
			return sameRepo && !contains(child.root, data) ? child.root : home;
		}
	} catch {
		// no data folder: the caller's project root
	}
	return projectRoot(env, cwd);
}

/** The folder a session runs in: CLAUDE_PROJECT_DIR, else the cwd; a linked worktree reads as its repo's main checkout. */
export function sessionFolder(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
	const start = path.resolve(env.CLAUDE_PROJECT_DIR || cwd);
	const checkout = gitCheckoutOf(start);
	return checkout?.linked ? checkout.mainCheckout : start;
}

// Git reports a checkout by its real path (a symlinked /tmp, a linked worktree's main checkout), a project file by the path it was given.
const real = (folder: string): string => {
	const rest: string[] = [];
	for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
		try {
			return path.join(realpathSync(dir), ...rest);
		} catch {
			if (path.dirname(dir) === dir) return path.resolve(folder);
			rest.unshift(path.basename(dir));
		}
	}
};

const contains = (folder: string, inner: string): boolean => {
	const rel = path.relative(real(folder), real(inner));
	return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** The repo of `repos` that holds `folder` (the deepest one, since a member can sit inside the home), or null. */
export function repoContaining(repos: readonly ProjectRepo[], folder: string): ProjectRepo | null {
	const target = path.resolve(folder);
	return repos.filter((repo) => contains(repo.path, target)).sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

/** The repo of `repos` the session is in, or null (a session outside every listed repo, or a project with no list). */
export function sessionRepo(repos: readonly ProjectRepo[], env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): ProjectRepo | null {
	return repoContaining(repos, sessionFolder(env, cwd));
}

const homeAlone = (env?: NodeJS.ProcessEnv): ProjectRepo => {
	const folder = homeRepo(env);
	const name = path.basename(folder).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
	return { name: REPO_NAME_RE.test(name) ? name : 'home', path: folder, home: true };
};

/** A project's repos: its list, or the home alone when it has none. */
export function projectRepos(projectId: string, base: string = dataDir(), env?: NodeJS.ProcessEnv): ProjectRepo[] {
	return readProject(base, projectId)?.repos ?? [homeAlone(env)];
}

/** The projects of this data folder whose code lives at `folder`: those listing a repo that holds it, and, for a project with no list, the home. */
export function projectsOfRepo(folder: string, base: string = dataDir(), env?: NodeJS.ProcessEnv): string[] {
	return listProjectIds(base).filter((id) => repoContaining(projectRepos(id, base, env), folder) !== null);
}

/** The project a scope (a plan id, `project:<id>`, or the global scope) belongs to, or ''. */
export function projectOfAnyScope(base: string, scope: string): string {
	const direct = projectOfScope(scope);
	if (direct) return direct;
	try {
		return projectOf(base, scope);
	} catch {
		return '';
	}
}

/**
 * The folder of repo `name` in the project of `scope`; no name means the home. null for a name the project does not list, and for a listed one whose
 * folder is no longer a git checkout root (a CLI runs git there, so the check is made here, at use, and not when project.json is parsed).
 */
export function repoPath(base: string, scope: string, name?: string, env?: NodeJS.ProcessEnv): string | null {
	const project = projectOfAnyScope(base, scope);
	if (!name) return (project ? projectRepos(project, base, env).find((repo) => repo.home)?.path : undefined) ?? homeRepo(env);
	const listed = (project ? projectRepos(project, base, env) : []).find((repo) => repo.name === name);
	const onDisk = listed ? validateReposOnDisk([listed]) : null;
	return onDisk?.ok ? (onDisk.repos[0]?.path ?? null) : null;
}

/** What a `--repo` flag comes to: `repo` is the name to store (undefined: store nothing), or `message` is the refusal. */
export type RepoFlag = { ok: true; repo: string | undefined } | { ok: false; message: string };

/**
 * `--repo <name>` for something in `scope`. A name must be one of the project's listed repos. With no flag, the session's repo is the default when
 * the project lists repos and the session is inside one. A project with no list stores nothing and refuses a flag.
 */
export function resolveRepoFlag(base: string, scope: string, value: string | undefined, env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): RepoFlag {
	const project = projectOfAnyScope(base, scope);
	const repos = (project ? readProject(base, project)?.repos : undefined) ?? [];
	if (value === undefined) return { ok: true, repo: repos.length ? sessionRepo(repos, env, cwd)?.name : undefined };
	if (!repos.length) return { ok: false, message: `${project ? `project ${project} lists no repos` : `${scope} is in no project`}: --repo needs a project with repos (init.ts --project)` };
	if (!repos.some((repo) => repo.name === value)) return { ok: false, message: `repo ${value} is not one of project ${project}'s repos: ${repos.map((repo) => repo.name).join(', ')}` };
	const onDisk = validateReposOnDisk(repos.filter((repo) => repo.name === value));
	if (!onDisk.ok) return { ok: false, message: onDisk.reason };
	return { ok: true, repo: value };
}
