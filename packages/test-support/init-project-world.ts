// Four temp git repos (a home `workspace` and members `fe`, `server`, `design`) for init.ts's project mode, and a runner for it that keeps the
// machine's own files out: the dashboards list is a file in the temp root and git reads no global or system config and no global ignore file.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const initCli = path.resolve(import.meta.dir, '..', '..', 'apps', 'cli', 'init.ts');

export const INIT_PORT = '4311';
export const NAMES = ['workspace', 'fe', 'server', 'design'] as const;
export type InitRepo = (typeof NAMES)[number];

type Env = Record<string, string | undefined>;

const gitEnv = (extra: Env = {}): Env => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: '/nonexistent', ...extra });

const definedOnly = (env: Env): Record<string, string> => Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));

export function initProjectWorld(prefix: string) {
	const root = realpathSync(mkdtempSync(path.join(tmpdir(), `${prefix}-`)));
	const registry = path.join(root, 'dashboards.json');
	const repos = Object.fromEntries(NAMES.map((name) => [name, path.join(root, 'repos', name)])) as Record<InitRepo, string>;
	/** A git repo with no commit at `folder` (made if missing). */
	const newRepo = (folder: string) => {
		mkdirSync(folder, { recursive: true });
		assert.equal(spawnSync('git', ['init', '-q', folder], { env: definedOnly(gitEnv()) }).status, 0);
		return folder;
	};
	for (const folder of Object.values(repos)) newRepo(folder);
	const data = path.join(repos.workspace, '.agents', 'dashboard');

	/** Runs init.ts with `args`; `env` overrides the defaults (a key set to undefined is removed). */
	const init = (args: string[], env: Env = {}) =>
		spawnSync(process.execPath, [initCli, ...args], { encoding: 'utf8', env: definedOnly(gitEnv({ AGENT_PLANNER_REGISTRY: registry, CLAUDE_CODE_SESSION_ID: undefined, ...env })), cwd: root });
	/** The arguments of a project run over the repos named (the first is the home), on the fixed port. */
	const projectArgs = (project = 'terra', { names = NAMES as readonly InitRepo[], extra = [] as string[] } = {}): string[] => {
		const [home, ...members] = names;
		return ['--project', project, '--home', `${home}=${repos[home as InitRepo]}`, ...members.flatMap((name) => ['--repo', `${name}=${repos[name]}`]), '--port', INIT_PORT, ...extra];
	};
	const excludeFile = (repo: string) => path.join(repo, '.git', 'info', 'exclude');
	const excludeLines = (repo: string) => readFileSync(excludeFile(repo), 'utf8').split('\n');
	const settingsFile = (repo: string) => path.join(repo, '.claude', 'settings.local.json');
	const settingsOf = (repo: string): Record<string, unknown> => JSON.parse(readFileSync(settingsFile(repo), 'utf8'));
	/** What a run could have written, to compare before and after a refused or dry run. */
	const snapshot = (): string[] => [
		...Object.values(repos).flatMap((repo) => [`${repo}/.agents:${existsSync(path.join(repo, '.agents'))}`, `${repo}/.claude:${existsSync(path.join(repo, '.claude'))}`, existsSync(excludeFile(repo)) ? readFileSync(excludeFile(repo), 'utf8') : '']),
		`registry:${existsSync(registry)}`,
	];
	const write = (file: string, text: string) => {
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, text);
	};
	const remove = () => rmSync(root, { recursive: true, force: true });
	return { root, registry, repos, data, init, projectArgs, newRepo, excludeFile, excludeLines, settingsFile, settingsOf, snapshot, write, remove, gitEnv: () => definedOnly(gitEnv()) };
}
