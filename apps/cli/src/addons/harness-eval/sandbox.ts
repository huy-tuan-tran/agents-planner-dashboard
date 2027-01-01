// One attempt's throwaway project, under the system temp folder (os.tmpdir()), never the user's:
//   <root>/project/          the project the session works in: its own `git init`, the case's scaffold, its .agents/dashboard data folder and the
//                            .claude/settings.local.json init.ts writes (the hooks, AGENT_PLANNER_HOME = the harness export, the stand-in's port)
//   <root>/dashboards.json   the list of dashboards init.ts writes (AGENT_PLANNER_REGISTRY), so the machine's list is never touched
//   <root>/fakes/            orca, tmux and herdr shims running the test fakes, first in the session's PATH
// A schema 1.3 case with context.repos has this layout instead (several git repos sharing one dashboard):
//   <root>/repos/<name>/     each repo: its case files copied in, then `git init` and one commit; the home repo holds .agents/dashboard
//   <root>/launcher/         with context.cwd: launcher, a plain empty folder outside every repo (the session's working folder)
//   <root>/dashboards.json, <root>/fakes/   as above
// `project` is then the session's working folder (the cwd repo or the launcher). With context.init: project, init.ts project mode sets every repo up.
// Before a session starts, every data and registry variable the session or its hooks would get must point inside <root>; otherwise the attempt is
// refused (SandboxError), so a mistake can never write the user's real data folder.

import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import { LAUNCHER } from './case-format.ts';
import type { CaseLayout, EvalCase } from './case-format.ts';
import type { Variant } from './harness.ts';

/** The session id the case fixtures register as the main session; each attempt's own id replaces it. */
export const FIXTURE_SESSION_ID = '00000000-0000-4000-8000-0000000000a1';
export const SANDBOX_PREFIX = 'harness-eval-sandbox-';
const FAKES = ['orca', 'tmux', 'herdr'] as const;

/** The variables that name a data folder, a registry or a project: each one set must point inside the sandbox. */
export const SANDBOXED_VARS = ['AGENT_PLANNER_DATA', 'DASHBOARD_PLANS_BASE', 'DASHBOARD_DATA_DIR', 'DASHBOARD_IMPROVEMENTS_DATA', 'DASHBOARD_HOOK_STATE_DIR', 'AGENT_PLANNER_REGISTRY', 'AGENT_PLANNER_PROJECT', 'DASHBOARD_REPO_ROOT', 'CLAUDE_PROJECT_DIR'] as const;
/** Of those, the ones a session must have. */
const REQUIRED_VARS = ['AGENT_PLANNER_DATA', 'AGENT_PLANNER_REGISTRY'] as const;

export class SandboxError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'SandboxError';
	}
}

/** The repos of a schema 1.3 sandbox. */
export interface SandboxRepos {
	/** `<root>/repos`: what `{{repos_dir}}` stands for and what the session may write under. */
	dir: string;
	/** Repo name -> its folder. */
	paths: Record<string, string>;
	/** The repo that holds the data folder. */
	home: string;
	/** The case's context.cwd: a repo name or `launcher`. */
	cwd: string;
	/** init.ts project mode runs over the repos (context.init: project), so each one has settings, hooks and a data folder to point at. */
	initialised: boolean;
	/** The project id init.ts creates, or null. */
	project: string | null;
}

export interface Sandbox {
	root: string;
	/** The session's working folder: the project of a 1.2 case; a 1.3 case's cwd repo or launcher folder. */
	project: string;
	dataDir: string;
	registry: string;
	fakesDir: string;
	repos?: SandboxRepos;
}

export function sandboxPaths(root: string, layout: CaseLayout | null = null): Sandbox {
	const common = { registry: path.join(root, 'dashboards.json'), fakesDir: path.join(root, 'fakes') };
	if (!layout) {
		const project = path.join(root, 'project');
		return { root, project, dataDir: path.join(project, '.agents', 'dashboard'), ...common };
	}
	const dir = path.join(root, 'repos');
	// A folder of its own: a case that has the session run init.ts itself (init: none) must let it write the list and its lock, and nothing
	// else in the sandbox root.
	common.registry = path.join(root, 'registry', 'dashboards.json');
	const paths = Object.fromEntries(layout.repos.map((repo) => [repo.name, path.join(dir, repo.name)]));
	const home = layout.repos.find((repo) => repo.home)?.name ?? '';
	const project = layout.cwd === LAUNCHER ? path.join(root, LAUNCHER) : (paths[layout.cwd] ?? '');
	return { root, project, dataDir: path.join(paths[home] ?? '', '.agents', 'dashboard'), ...common, repos: { dir, paths, home, cwd: layout.cwd, initialised: layout.init === 'project', project: layout.project } };
}

/** A new, empty sandbox (its real path, so the paths the hooks and Claude Code compute match it). */
export function createSandbox(layout: CaseLayout | null = null): Sandbox {
	const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), SANDBOX_PREFIX));
	const sandbox = sandboxPaths(root, layout);
	mkdirSync(sandbox.project, { recursive: true });
	mkdirSync(sandbox.fakesDir, { recursive: true });
	return sandbox;
}

/** The repos' folders (empty for a 1.2 sandbox). */
export const repoFolders = (sandbox: Sandbox): string[] => Object.values(sandbox.repos?.paths ?? {});

/** True for a session working folder this module made: `<sandbox>/project`, `<sandbox>/launcher` or `<sandbox>/repos/<name>`. */
export function isSandboxWorkingFolder(folder: string): boolean {
	const resolved = path.resolve(folder);
	const parent = path.dirname(resolved);
	if (path.basename(parent) === 'repos') return isSandboxRoot(path.dirname(parent));
	return ['project', LAUNCHER].includes(path.basename(resolved)) && isSandboxRoot(parent);
}

/** True for a folder this module made: directly under the temp folder and named with the prefix. */
export function isSandboxRoot(root: string): boolean {
	const resolved = path.resolve(root);
	const tmp = [path.resolve(os.tmpdir()), realpathSync(os.tmpdir())];
	return tmp.includes(path.dirname(resolved)) && path.basename(resolved).startsWith(SANDBOX_PREFIX);
}

export const isInside = (child: string, root: string): boolean => {
	const relative = path.relative(path.resolve(root), path.resolve(child));
	return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/** Throws unless every sandboxed variable set in `env` points inside `root` and the required ones are set. `where` names the source. */
export function assertInsideSandbox(env: Readonly<Record<string, string | undefined>>, root: string, where: string, required: readonly string[] = REQUIRED_VARS): void {
	for (const name of required) if (!env[name]) throw new SandboxError(`${where}: ${name} is not set`);
	for (const name of SANDBOXED_VARS) {
		const value = env[name];
		if (value !== undefined && value !== '' && !isInside(value, root)) throw new SandboxError(`${where}: ${name}=${value} is outside the sandbox ${root}`);
	}
}

const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** The orca, tmux and herdr shims: each runs the export's test fake with bun. */
export function writeFakes(sandbox: Sandbox, exportDir: string, bun: string = process.execPath): void {
	mkdirSync(sandbox.fakesDir, { recursive: true });
	for (const name of FAKES) {
		const shim = path.join(sandbox.fakesDir, name);
		writeFileSync(shim, `#!/bin/sh\nexec ${quote(bun)} ${quote(path.join(exportDir, 'packages', 'test-support', `fake-${name}.ts`))} "$@"\n`);
		chmodSync(shim, 0o755);
	}
}

/** Replaces the fixture session id with the attempt's in every text file under `dir` (binary files, with a NUL byte, are left alone). */
export function replaceFixtureSessionId(dir: string, sessionId: string): string[] {
	const changed: string[] = [];
	if (!existsSync(dir)) return changed;
	const walk = (folder: string) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const full = path.join(folder, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile()) {
				const bytes = readFileSync(full);
				if (bytes.includes(0)) continue;
				const text = bytes.toString('utf8');
				if (!text.includes(FIXTURE_SESSION_ID)) continue;
				writeFileSync(full, text.replaceAll(FIXTURE_SESSION_ID, sessionId));
				changed.push(path.relative(dir, full));
			}
		}
	};
	walk(dir);
	return changed;
}

/** The env block of the project's .claude/settings.local.json (what Claude Code gives the session and its hooks). */
export function settingsEnv(project: string): Record<string, string> {
	const file = path.join(project, '.claude', 'settings.local.json');
	if (!existsSync(file)) return {};
	const env = jsonObject(jsonObject(JSON.parse(readFileSync(file, 'utf8')))?.env) ?? {};
	return Object.fromEntries(Object.entries(env).map(([name, value]) => [name, String(value)]));
}

export interface BuildSandboxInput {
	sandbox: Sandbox;
	evalCase: EvalCase;
	exportDir: string;
	sessionId: string;
	variant: Variant;
	standInPort: number;
	/** The runner's environment: only PATH and HOME are taken from it. */
	source?: NodeJS.ProcessEnv;
	bun?: string;
}

function run(command: string, args: string[], options: { cwd: string; env: Record<string, string>; what: string }): string {
	const result = spawnSync(command, args, { cwd: options.cwd, env: options.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
	if (result.error || result.status !== 0) throw new SandboxError(`${options.what} failed (${result.error?.message ?? `exit ${result.status}`}): ${`${result.stderr ?? ''}${result.stdout ?? ''}`.trim().slice(0, 800)}`);
	return result.stdout ?? '';
}

/**
 * Builds the attempt's project: `git init`, the case's scaffold (with a from-scratch environment; it may write an env-only
 * .claude/settings.local.json), the attempt's session id in place of the fixture's, the fakes, then init.ts from the export, which merges into
 * that file: AGENT_PLANNER_HOME becomes the export, AGENT_PLANNER_DATA the sandbox's data folder, plus the hooks and the stand-in's port, and it
 * links the skills (the without-skill variant then removes agent-planner's). The session's own extras go through --settings, not this file.
 * Throws a SandboxError when a step fails or the file's env would point anywhere else.
 */
/**
 * Prefixes every hook command init.ts wrote with `cd <export> &&`. Hooks run outside the sandbox, and bun reads a bunfig.toml (whose preload runs
 * code) and a .env from its working folder: a session could write those in its project. The hooks find the project through CLAUDE_PROJECT_DIR.
 */
function runHooksFromExport(project: string, exportDir: string): void {
	const file = path.join(project, '.claude', 'settings.local.json');
	const settings = jsonObject(JSON.parse(readFileSync(file, 'utf8')));
	const hooks = jsonObject(settings?.hooks);
	if (!settings || !hooks) return;
	const prefix = `cd '${exportDir.replace(/'/g, "'\\''")}' && `;
	for (const entries of Object.values(hooks)) {
		if (!Array.isArray(entries)) continue;
		for (const entry of entries) {
			const inner = jsonObject(entry)?.hooks;
			if (!Array.isArray(inner)) continue;
			for (const hook of inner) {
				const fields = jsonObject(hook);
				if (fields && typeof fields.command === 'string' && !fields.command.startsWith(prefix)) fields.command = `${prefix}${fields.command}`;
			}
		}
	}
	writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
}

/** The `init.ts` project-mode argv (after bun): the home repo with --home, every other repo with --repo, the stand-in's port. */
export function initProjectArgv({ sandbox, exportDir, project, standInPort }: { sandbox: Sandbox; exportDir: string; project: string; standInPort: number }): string[] {
	const repos = sandbox.repos;
	if (!repos) throw new SandboxError('initProjectArgv: the sandbox has no repos');
	const others = Object.entries(repos.paths).filter(([name]) => name !== repos.home);
	return [path.join(exportDir, 'apps', 'cli', 'init.ts'), '--project', project, '--home', `${repos.home}=${repos.paths[repos.home]}`, ...others.flatMap(([name, dir]) => ['--repo', `${name}=${dir}`]), '--port', String(standInPort)];
}

// Fixed argv for the fixture repos' history: no user config (hooks, signing, a global hooksPath) can reach them.
const GIT_ISOLATED = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const GIT_IDENTITY = ['-c', 'user.name=harness-eval', '-c', 'user.email=harness-eval@example.invalid', '-c', 'commit.gpgsign=false'];

/** Copies a repo's case files, then `git init -b main` and one commit of everything copied. */
export function layOutRepo({ folder, files, env }: { folder: string; files: string; env: Record<string, string> }): void {
	mkdirSync(folder, { recursive: true });
	cpSync(files, folder, { recursive: true });
	const git = { ...env, ...GIT_ISOLATED };
	run('git', ['init', '-q', '-b', 'main'], { cwd: folder, env: git, what: `git init in ${path.basename(folder)}` });
	run('git', ['add', '-A'], { cwd: folder, env: git, what: `git add in ${path.basename(folder)}` });
	run('git', [...GIT_IDENTITY, 'commit', '-q', '--allow-empty', '-m', 'fixture'], { cwd: folder, env: git, what: `git commit in ${path.basename(folder)}` });
}

/** Throws unless every hook command of the repo's settings that names a hooks script names the export's, and there is at least one hook. */
export function assertHooksUseExport(repoName: string, project: string, exportDir: string): void {
	const file = path.join(project, '.claude', 'settings.local.json');
	const hooks = jsonObject(jsonObject(JSON.parse(readFileSync(file, 'utf8')))?.hooks);
	const commands = Object.values(hooks ?? {}).flatMap((entries) => (Array.isArray(entries) ? entries : []).flatMap((entry) => {
		const inner = jsonObject(entry)?.hooks;
		return (Array.isArray(inner) ? inner : []).flatMap((hook) => {
			const command = jsonObject(hook)?.command;
			return typeof command === 'string' ? [command] : [];
		});
	}));
	if (!commands.length) throw new SandboxError(`repo ${repoName}: .claude/settings.local.json has no hook commands`);
	const exports = [exportDir, realpathSync(exportDir)];
	for (const command of commands) {
		for (const match of command.matchAll(/['"]?(\/[^\s'"]*\/apps\/hooks\/[^\s'"]*)/g)) {
			const script = match[1] ?? '';
			if (!exports.some((root) => script.startsWith(root + path.sep))) throw new SandboxError(`repo ${repoName}: a hook runs ${script}, outside the harness export ${exportDir}`);
		}
	}
}

/** The settings assertions of one repo of an init.ts project-mode sandbox: data folder, port, home, hooks. */
function assertRepoSettings({ name, folder, sandbox, exportDir, standInPort }: { name: string; folder: string; sandbox: Sandbox; exportDir: string; standInPort: number }): void {
	const where = `repo ${name}: .claude/settings.local.json`;
	if (!existsSync(path.join(folder, '.claude', 'settings.local.json'))) throw new SandboxError(`${where} is missing: init.ts wrote no settings for it`);
	const env = settingsEnv(folder);
	assertInsideSandbox(env, sandbox.root, where);
	if (env.DASHBOARD_PORT !== String(standInPort)) throw new SandboxError(`${where}: DASHBOARD_PORT is ${env.DASHBOARD_PORT ?? 'unset'}, not the stand-in's ${standInPort}`);
	if (path.resolve(env.AGENT_PLANNER_DATA ?? '') !== sandbox.dataDir) throw new SandboxError(`${where}: AGENT_PLANNER_DATA is ${env.AGENT_PLANNER_DATA ?? 'unset'}, not the home repo's data folder ${sandbox.dataDir}`);
	if (!env.AGENT_PLANNER_HOME || realpathSync(env.AGENT_PLANNER_HOME) !== realpathSync(exportDir)) throw new SandboxError(`${where}: AGENT_PLANNER_HOME is ${env.AGENT_PLANNER_HOME ?? 'unset'}, not the harness export`);
	assertHooksUseExport(name, folder, exportDir);
}

/**
 * Runs the case's post-init script (same from-scratch environment and limits as the scaffold) after init.ts, and throws unless every given
 * .claude/settings.local.json is byte for byte what init.ts wrote: the script may add files (a project file init.ts would refuse), never replace the settings.
 */
function runPostInit({ evalCase, cwd, env, settingsFiles }: { evalCase: BuildSandboxInput['evalCase']; cwd: string; env: Record<string, string>; settingsFiles: string[] }): void {
	if (!evalCase.postInitScript) return;
	const before = settingsFiles.map((file) => readFileSync(file, 'utf8'));
	run('bash', [path.join(evalCase.dir, evalCase.postInitScript)], { cwd, env, what: `the post-init script ${evalCase.postInitScript}` });
	settingsFiles.forEach((file, index) => {
		let after: string | null = null;
		try {
			after = readFileSync(file, 'utf8');
		} catch {
			// removed: reported below
		}
		if (after !== before[index]) throw new SandboxError(`the post-init script ${evalCase.postInitScript} changed ${file}, which only init.ts may write`);
	});
}

function buildRepoSandbox(input: BuildSandboxInput, basics: Record<string, string>, bun: string): void {
	const { sandbox, evalCase, exportDir, sessionId, variant, standInPort } = input;
	const repos = sandbox.repos;
	const layout = evalCase.layout;
	if (!repos || !layout) throw new SandboxError('buildRepoSandbox: the case lays out no repos');
	mkdirSync(repos.dir, { recursive: true });
	mkdirSync(path.dirname(sandbox.registry), { recursive: true });
	for (const repo of layout.repos) layOutRepo({ folder: repos.paths[repo.name] ?? '', files: path.join(evalCase.dir, repo.files), env: basics });
	if (evalCase.scaffoldScript) {
		run('bash', [path.join(evalCase.dir, evalCase.scaffoldScript)], { cwd: sandbox.root, env: { ...basics, FIXTURE_SESSION_ID: sessionId, FIXTURE_REPOS_DIR: repos.dir, AGENT_PLANNER_HOME: exportDir }, what: `the scaffold ${evalCase.scaffoldScript}` });
	}
	replaceFixtureSessionId(path.join(repos.paths[repos.home] ?? '', '.agents'), sessionId);
	writeFakes(sandbox, exportDir, bun);
	if (!repos.initialised || !repos.project) return;
	run(bun, initProjectArgv({ sandbox, exportDir, project: repos.project, standInPort }), { cwd: sandbox.root, env: { ...basics, AGENT_PLANNER_REGISTRY: sandbox.registry }, what: 'init.ts project mode' });
	runPostInit({ evalCase, cwd: sandbox.root, env: { ...basics, FIXTURE_SESSION_ID: sessionId, FIXTURE_REPOS_DIR: repos.dir, AGENT_PLANNER_HOME: exportDir }, settingsFiles: Object.values(repos.paths).map((folder) => path.join(folder, '.claude', 'settings.local.json')).filter((file) => existsSync(file)) });
	for (const [name, folder] of Object.entries(repos.paths)) {
		if (variant === 'without-skill') {
			try {
				const link = path.join(folder, '.claude', 'skills', 'agent-planner');
				if (lstatSync(link).isSymbolicLink()) unlinkSync(link);
			} catch {
				// no link: nothing to remove
			}
		}
		if (!existsSync(path.join(folder, '.claude', 'settings.local.json'))) throw new SandboxError(`repo ${name}: .claude/settings.local.json is missing: init.ts wrote no settings for it`);
		runHooksFromExport(folder, exportDir);
		assertRepoSettings({ name, folder, sandbox, exportDir, standInPort });
	}
}

export function buildSandbox(input: BuildSandboxInput): void {
	const { sandbox, evalCase, exportDir, sessionId, variant, standInPort } = input;
	const source = input.source ?? process.env;
	const bun = input.bun ?? process.execPath;
	const basics = { PATH: source.PATH ?? '/usr/bin:/bin', HOME: source.HOME ?? os.homedir() };
	if (sandbox.repos) return buildRepoSandbox(input, basics, bun);
	run('git', ['init', '-q'], { cwd: sandbox.project, env: basics, what: 'git init' });
	if (evalCase.scaffoldScript) {
		run('bash', [path.join(evalCase.dir, evalCase.scaffoldScript)], { cwd: sandbox.project, env: { ...basics, FIXTURE_SESSION_ID: sessionId, AGENT_PLANNER_HOME: exportDir }, what: `the scaffold ${evalCase.scaffoldScript}` });
	}
	replaceFixtureSessionId(path.join(sandbox.project, '.agents'), sessionId);
	writeFakes(sandbox, exportDir, bun);
	run(bun, [path.join(exportDir, 'apps', 'cli', 'init.ts'), sandbox.project, '--write-settings', '--port', String(standInPort)], { cwd: sandbox.project, env: { ...basics, AGENT_PLANNER_REGISTRY: sandbox.registry }, what: 'init.ts' });
	runPostInit({ evalCase, cwd: sandbox.project, env: { ...basics, FIXTURE_SESSION_ID: sessionId, AGENT_PLANNER_HOME: exportDir }, settingsFiles: [path.join(sandbox.project, '.claude', 'settings.local.json')] });
	if (variant === 'without-skill') {
		const link = path.join(sandbox.project, '.claude', 'skills', 'agent-planner');
		try {
			if (lstatSync(link).isSymbolicLink()) unlinkSync(link);
		} catch {
			// no link: nothing to remove
		}
	}
	runHooksFromExport(sandbox.project, exportDir);
	const env = settingsEnv(sandbox.project);
	assertInsideSandbox(env, sandbox.root, '.claude/settings.local.json');
	if (env.DASHBOARD_PORT !== String(standInPort)) throw new SandboxError(`.claude/settings.local.json: DASHBOARD_PORT is ${env.DASHBOARD_PORT ?? 'unset'}, not the stand-in's ${standInPort}`);
	if (path.resolve(env.AGENT_PLANNER_DATA ?? '') !== sandbox.dataDir) throw new SandboxError(`.claude/settings.local.json: AGENT_PLANNER_DATA is ${env.AGENT_PLANNER_DATA ?? 'unset'}, not the sandbox's data folder`);
	if (!env.AGENT_PLANNER_HOME || realpathSync(env.AGENT_PLANNER_HOME) !== realpathSync(exportDir)) throw new SandboxError(`.claude/settings.local.json: AGENT_PLANNER_HOME is ${env.AGENT_PLANNER_HOME ?? 'unset'}, not the harness export`);
}
