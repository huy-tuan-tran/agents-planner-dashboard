// Where things are, found through configuration instead of through this folder's own nesting:
//   HOME_DIR      this code (the agent-planner-dashboard repo root): apps/ and packages/.
//   dataDir()     the project's dashboard data: plans/<id>/, projects/<id>/ and .runtime/. AGENT_PLANNER_DATA, else (inside a linked git worktree)
//                 its child pointer's data folder, then the main checkout's, else the nearest .agents/dashboard (or .agents/planner) folder found
//                 walking up from CLAUDE_PROJECT_DIR / the current directory.
//   projectRoot() the project the dashboard is about (git panel, file watcher, plan markdown, cwd of the main session):
//                 AGENT_PLANNER_PROJECT, else CLAUDE_PROJECT_DIR, else the linked worktree whose data folder lives elsewhere, else the folder that
//                 holds `.agents`.
//   defaultPlanId() an OPTIONAL plan used when a command names none (AGENT_PLANNER_PLAN). Unset by default: plans are created by an agent
//                 session (plans.ts create) and every command names its plan with --plan.
// The older DASHBOARD_PLANS_BASE / DASHBOARD_REPO_ROOT stay as aliases (the tests use them).

import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ChildPointer, gitCommonDir, readChildPointer } from './worktree-pointer.ts';

// Docs and review items that belong to no single plan are addressed as this "plan" (their folder is <data folder>/global/). It cannot match a plan id.
export const GLOBAL_ID = '_global';

// This file is packages/core/src/storage/locations.ts: the code home is the repo root four folders up.
export const HOME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const DATA_FOLDER_NAMES = [path.join('.agents', 'dashboard'), path.join('.agents', 'planner')];
const PLAN_NAME_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

/** The nearest data folder at or above `start`, or null. */
export function findDataDir(start: string): string | null {
	for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
		for (const name of DATA_FOLDER_NAMES) {
			const candidate = path.join(dir, name);
			if (existsSync(path.join(candidate, 'plans')) || existsSync(path.join(candidate, '.runtime'))) return candidate;
		}
		if (path.dirname(dir) === dir) return null;
	}
}

/**
 * The repo that holds the data folder `data`: its grandparent when the folder is `<repo>/.agents/dashboard` or `<repo>/.agents/planner`, else null
 * (a data folder anywhere else belongs to no repo). The one definition of "the home" that project.json's check and the session's home share.
 */
export function dataFolderHome(data: string): string | null {
	const folder = path.resolve(data);
	const parent = path.dirname(folder);
	return path.basename(parent) === '.agents' && DATA_FOLDER_NAMES.some((name) => path.basename(name) === path.basename(folder)) ? path.dirname(parent) : null;
}

/** A git checkout found at or above a folder: its top folder, and the repo's main checkout (itself, unless it is a linked worktree). */
export interface GitCheckout {
	root: string;
	mainCheckout: string;
	linked: boolean;
}

/**
 * The git checkout at or above `start`, read from its `.git` without running git (gitCommonDir), or null. A linked worktree's common dir is the
 * main checkout's `.git`. A submodule (its common dir is `.git/modules/...`) or a bare repo has no main checkout to share, so it reads as null.
 */
export function gitCheckoutOf(start: string): GitCheckout | null {
	for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
		if (existsSync(path.join(dir, '.git'))) {
			const common = gitCommonDir(dir);
			if (!common || path.basename(common) !== '.git') return null;
			const mainCheckout = path.dirname(common);
			return { root: dir, mainCheckout, linked: !statSync(path.join(dir, '.git')).isDirectory() };
		}
		if (path.dirname(dir) === dir) return null;
	}
}

/** The linked worktree a session runs in, and the pointer peers.ts left for it (null when it opened none). */
export interface ChildWorktree {
	root: string;
	/** The repo's main checkout (from the common dir); the pointer's mainCheckout is the main session's checkout, the links' source. */
	mainCheckout: string;
	pointer: ChildPointer | null;
}

/** The linked worktree at or above CLAUDE_PROJECT_DIR (else `cwd`), or null outside one. Its name is its folder's, which Orca takes from `--name`. */
export function childWorktreeOf(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): ChildWorktree | null {
	const checkout = gitCheckoutOf(env.CLAUDE_PROJECT_DIR || cwd);
	if (!checkout?.linked) return null;
	return { root: checkout.root, mainCheckout: checkout.mainCheckout, pointer: readChildPointer(checkout.root, path.basename(checkout.root), env) };
}

/** The folder holding plans/ and .runtime/. Throws a message that says how to set it when nothing is configured. */
export function dataDir(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
	// DASHBOARD_PLANS_BASE / DASHBOARD_DATA_DIR are per-process overrides (the tests use them) and win over AGENT_PLANNER_DATA.
	const configured = env.DASHBOARD_PLANS_BASE || env.DASHBOARD_DATA_DIR || env.AGENT_PLANNER_DATA;
	if (configured) return path.resolve(configured);
	// Orca puts a worktree in a sibling folder, so walking up from it finds no data folder, or the worktree's own tracked copy of one: a linked
	// worktree uses the data folder its pointer names, else the main checkout's.
	const child = childWorktreeOf(env, cwd);
	if (child?.pointer) return child.pointer.dataDir;
	const shared = child ? findDataDir(child.mainCheckout) : null;
	if (shared) return shared;
	const found = findDataDir(env.CLAUDE_PROJECT_DIR || cwd) ?? findDataDir(cwd);
	if (found) return found;
	throw new Error('no dashboard data folder: set AGENT_PLANNER_DATA to a folder (it will hold plans/ and .runtime/), or run init.ts for the project');
}

/** The project root. */
export function projectRoot(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
	const configured = env.AGENT_PLANNER_PROJECT || env.DASHBOARD_REPO_ROOT;
	if (configured) return path.resolve(configured);
	if (env.CLAUDE_PROJECT_DIR) return path.resolve(env.CLAUDE_PROJECT_DIR);
	try {
		const data = dataDir(env, cwd);
		const child = childWorktreeOf(env, cwd);
		if (child && path.relative(child.root, data).startsWith('..')) return child.root;
		const parent = path.dirname(data);
		if (path.basename(parent) === '.agents') return path.dirname(parent);
	} catch {
		// no data folder: fall through to the current directory
	}
	return path.resolve(cwd);
}

// A project where a plan id would go (the CLIs' --project, the server's project runtime, a doc's storedOn): `project:<id>`. Like GLOBAL_ID it can
// never match a plan id, so code that takes "a plan" never mistakes it for one.
export const PROJECT_SCOPE_PREFIX = 'project:';
export const projectScope = (id: string): string => `${PROJECT_SCOPE_PREFIX}${id}`;
/** The project id of a `project:<id>` scope, or '' for anything else. */
export const projectOfScope = (scope: unknown): string => /^project:([a-z0-9][a-z0-9-]{1,39})$/.exec(String(scope ?? ''))?.[1] ?? '';

/** <data folder>/projects/: one folder per project (packages/core/src/storage/projects.ts), plus _deleted/. */
export function projectsDir(baseDir: string): string {
	return path.join(baseDir, 'projects');
}

/** <data folder>/projects/<id>/. Throws for an id that does not match the plan id pattern, so a request can never make it a path. */
export function projectDir(baseDir: string, id: string): string {
	if (!PLAN_NAME_RE.test(id)) throw new Error('project id must be 2-40 chars: lowercase letters, digits, dashes');
	return path.join(projectsDir(baseDir), id);
}

/**
 * <data folder>/projects/<id>/brainstorm/temp/: the one folder the project's Brainstorm session may write files in (its Write and Edit tools,
 * ask-policy.ts), outside every repo's tracked tree; files in it are copied into an ask card by a body image line (`ask-card.ts add|edit`).
 */
export function brainstormWorkspace(baseDir: string, id: string): string {
	return path.join(projectDir(baseDir, id), 'brainstorm', 'temp');
}

/** The configured default plan id, or null (the normal case). */
export function defaultPlanId(env: NodeJS.ProcessEnv = process.env): string | null {
	const id = env.AGENT_PLANNER_PLAN || env.DASHBOARD_PLAN || '';
	return PLAN_NAME_RE.test(id) ? id : null;
}
