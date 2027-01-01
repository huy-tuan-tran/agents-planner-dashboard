// A project across repos, on disk: a home repo `workspace` holding the data folder (<workspace>/.agents/dashboard), two member repos `fe` and
// `server` (each a git repo with no commit yet), project `terra` listing all three, and plan `alpha` in it. `run` and `hook` start a CLI or a hook
// the way a session in one of the repos would: CLAUDE_PROJECT_DIR is that repo and AGENT_PLANNER_DATA names the home's data folder.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject, setProjectRepos } from '@agent-planner/core/storage/projects.ts';

export const REPO_WORLD_CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const dashboardDir = path.resolve(import.meta.dir, '..', '..');

export type WorldRepo = 'workspace' | 'fe' | 'server';

/** An empty git checkout at `folder`: a listed repo must be one (its path is checked on disk when repos are set). */
export function gitCheckout(folder: string): string {
	mkdirSync(folder, { recursive: true });
	spawnSync('git', ['-C', folder, 'init', '-q']);
	return folder;
}

export function repoWorld(parent: string, name: string, { listRepos = true }: { listRepos?: boolean } = {}) {
	// Real path: a project's repos are stored by real path, and a temp folder is often a symlink (macOS /var).
	const root = realpathSync(mkdtempSync(path.join(parent, `${name}-`)));
	const repos: Record<WorldRepo, string> = { workspace: path.join(root, 'workspace'), fe: path.join(root, 'fe'), server: path.join(root, 'server') };
	for (const folder of Object.values(repos)) gitCheckout(folder);
	const data = path.join(repos.workspace, '.agents', 'dashboard');
	mkdirSync(path.join(data, '.runtime'), { recursive: true });
	createProject(data, { id: 'terra', title: 'Terrarium', ...REPO_WORLD_CALLER });
	if (listRepos) {
		setProjectRepos(data, 'terra', [{ name: 'workspace', path: repos.workspace, home: true }, { name: 'fe', path: repos.fe }, { name: 'server', path: repos.server }], { fe: ['AGENTS.md'] }, REPO_WORLD_CALLER);
	}
	createPlan(data, { id: 'alpha', title: 'Alpha' });
	addPlans(data, 'terra', ['alpha'], REPO_WORLD_CALLER);

	const env = (from: WorldRepo | string = 'fe', extra: Record<string, string> = {}): Record<string, string | undefined> => ({
		...process.env,
		AGENT_PLANNER_DATA: data,
		CLAUDE_PROJECT_DIR: from in repos ? repos[from as WorldRepo] : from,
		DASHBOARD_HOOK_STATE_DIR: path.join(data, '.runtime'),
		CLAUDE_CODE_SESSION_ID: 'sess-1',
		// The suite's defaults and the shell's overrides name other folders: this world is found through the data folder alone.
		AGENT_PLANNER_PLAN: '',
		AGENT_PLANNER_PROJECT: '',
		DASHBOARD_REPO_ROOT: '',
		DASHBOARD_ROOT: '',
		DASHBOARD_COMMENTS_PATH: '',
		...extra,
	});
	/** Runs apps/<app>/<file>.ts as a session in `from`. */
	const run = (script: string, args: string[], from: WorldRepo | string = 'fe', { input, extra }: { input?: string; extra?: Record<string, string> } = {}) =>
		spawnSync(process.execPath, [path.join(dashboardDir, 'apps', script), ...args], { encoding: 'utf8', env: env(from, extra), cwd: root, ...(input === undefined ? {} : { input }) });
	const cli = (name: string, args: string[], from: WorldRepo | string = 'fe') => run(path.join('cli', `${name}.ts`), args, from);
	return { root, repos, data, env, run, cli };
}
