// A project across repos (packages/core/src/storage/projects.ts: `repos` and `context` of project.json, setProjectRepos; project-repos.ts: the home
// repo, a session's repo, `--repo`). The CLIs that use it run in e2e/plans/task-repo.test.ts, e2e/review-items/pending-repo.test.ts and e2e/projects/home-root.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import type { ProjectRepo } from '@agent-planner/core/types/projects.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { homeRepo, projectRepos, projectsOfRepo, repoPath, resolveRepoFlag, sessionRepo } from '@agent-planner/core/storage/project-repos.ts';
import { addPlans, createProject, parseProjectFile, readProject, readProjectHistory, setProjectRepos } from '@agent-planner/core/storage/projects.ts';

// Real path: the repos are stored by real path, and tmpdir() is a symlink on macOS.
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-project-repos-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

/** A data folder <root>/home/.agents/dashboard with project terra; `home`, `fe` and `server` are the repo folders. */
function world(name: string) {
	const root = mkdtempSync(path.join(tmp, `${name}-`));
	const [home, fe, server] = ['home', 'fe', 'server'].map((repo) => path.join(root, repo)) as [string, string, string];
	const base = path.join(home, '.agents', 'dashboard');
	for (const folder of [home, fe, server]) {
		mkdirSync(folder, { recursive: true });
		spawnSync('git', ['-C', folder, 'init', '-q']);
	}
	createProject(base, { id: 'terra', title: 'Terrarium', ...CALLER });
	const goodRepos: ProjectRepo[] = [{ name: 'home', path: home, home: true }, { name: 'fe', path: fe }, { name: 'server', path: server }];
	/** Rewrites project.json's fields as a hand edit would. */
	const edit = (fields: Record<string, unknown>) => {
		const file = path.join(projectDir(base, 'terra'), 'project.json');
		writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), ...fields }));
		return readProject(base, 'terra');
	};
	return { root, home, fe, server, base, goodRepos, edit };
}

describe('project.json repos and context', () => {
	test('a checked list and its context are kept', () => {
		const w = world('keep');
		const project = w.edit({ repos: w.goodRepos, context: { fe: ['AGENTS.md', '.agents/specs/core/a.md'], server: [] } });
		assert.deepEqual(project?.repos, w.goodRepos);
		assert.deepEqual(project?.context, { fe: ['AGENTS.md', '.agents/specs/core/a.md'], server: [] });
	});

	test('a project with no repos reads as before: no repos, no context', () => {
		const w = world('plain');
		assert.equal(readProject(w.base, 'terra')?.repos, undefined);
		assert.equal('context' in (readProject(w.base, 'terra') ?? {}), false);
	});

	test('another repo\'s summary (no data folder to check the home against) reads no repos', () => {
		const w = world('summary');
		assert.equal(parseProjectFile('terra', { title: 'T', repos: w.goodRepos }).repos, undefined);
	});

	const hostile: [string, (w: ReturnType<typeof world>) => unknown][] = [
		['a relative path', (w) => [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: 'fe' }]],
		['a non-string path', (w) => [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: 7 }]],
		['two homes', (w) => [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: w.fe, home: true }]],
		['no home', (w) => [{ name: 'home', path: w.home }, { name: 'fe', path: w.fe }]],
		['a home that is not the data folder\'s repo', (w) => [{ name: 'home', path: w.fe, home: true }, { name: 'fe', path: w.home }]],
		['an uppercase name', (w) => [{ name: 'Home', path: w.home, home: true }]],
		['an empty name', (w) => [{ name: '', path: w.home, home: true }]],
		['a name that starts with a dash', (w) => [{ name: '-home', path: w.home, home: true }]],
		['a name of 25 characters', (w) => [{ name: 'a'.repeat(25), path: w.home, home: true }]],
		['a name with a slash', (w) => [{ name: 'a/b', path: w.home, home: true }]],
		['a duplicate name', (w) => [{ name: 'home', path: w.home, home: true }, { name: 'home', path: w.fe }]],
		['13 repos', (w) => [{ name: 'home', path: w.home, home: true }, ...Array.from({ length: 12 }, (_, i) => ({ name: `r${i}`, path: path.join(w.root, `r${i}`) }))]],
		['home that is not true', (w) => [{ name: 'home', path: w.home, home: 'yes' }]],
		['a path with a NUL byte', (w) => [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: `${w.fe}\0x` }]],
		['an empty list', () => []],
		['a string', () => 'fe'],
		['an object', (w) => ({ home: w.home })],
		['null', () => null],
		['a number', () => 3],
		['a list of strings', (w) => [w.home]],
	];
	for (const [label, repos] of hostile) {
		test(`drops repos and context whole for ${label}`, () => {
			const w = world('hostile');
			const project = w.edit({ repos: repos(w), context: { fe: ['AGENTS.md'] } });
			assert.equal(project?.repos, undefined);
			assert.equal(project?.context, undefined);
			assert.equal(project?.title, 'Terrarium', 'the rest of the file is read as before');
		});
	}

	test('12 repos are kept', () => {
		const w = world('twelve');
		const repos = [{ name: 'home', path: w.home, home: true }, ...Array.from({ length: 11 }, (_, i) => ({ name: `r${i}`, path: path.join(w.root, `r${i}`) }))];
		assert.equal(w.edit({ repos })?.repos?.length, 12);
	});

	const badContext: [string, unknown][] = [
		['a .. segment', { fe: ['../secret'] }],
		['a nested .. segment', { fe: ['docs/../../secret'] }],
		['an absolute path', { fe: ['/etc/passwd'] }],
		['a repo that is not listed', { nope: ['AGENTS.md'] }],
		['a non-list', { fe: 'AGENTS.md' }],
		['a non-string entry', { fe: [3] }],
		['a list instead of an object', ['AGENTS.md']],
	];
	for (const [label, context] of badContext) {
		test(`drops the context for ${label}, and keeps the repos`, () => {
			const w = world('context');
			const project = w.edit({ repos: w.goodRepos, context });
			assert.equal(project?.context, undefined);
			assert.deepEqual(project?.repos, w.goodRepos);
		});
	}

	test('setProjectRepos writes both, records one project history line, and is a no-op the second time', () => {
		const w = world('set');
		assert.equal(setProjectRepos(w.base, 'terra', w.goodRepos, { fe: ['AGENTS.md'] }, CALLER), true);
		assert.deepEqual(readProject(w.base, 'terra')?.repos, w.goodRepos);
		assert.deepEqual(readProject(w.base, 'terra')?.context, { fe: ['AGENTS.md'] });
		const line = readProjectHistory(projectDir(w.base, 'terra')).find((record) => record.change === 'repos');
		assert.deepEqual([line?.from, line?.to, line?.session, line?.trace], ['', 'home,fe,server', 'sess-1', 'tr_abcdefgh1']);
		assert.equal(setProjectRepos(w.base, 'terra', w.goodRepos, { fe: ['AGENTS.md'] }, CALLER), false);
		assert.equal(readProjectHistory(projectDir(w.base, 'terra')).filter((record) => record.change === 'repos').length, 1);
		assert.equal(setProjectRepos(w.base, 'terra', w.goodRepos.slice(0, 2), undefined, CALLER), true);
		assert.equal(readProject(w.base, 'terra')?.context, undefined, 'a rerun without context clears it');
	});

	test('setProjectRepos refuses what the reader would drop, and an unknown project', () => {
		const w = world('set-refuse');
		assert.throws(() => setProjectRepos(w.base, 'terra', [{ name: 'home', path: w.fe, home: true }], undefined, CALLER), /home repo must be/);
		assert.throws(() => setProjectRepos(w.base, 'terra', [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: 'fe' }], undefined, CALLER), /absolute path/);
		assert.throws(() => setProjectRepos(w.base, 'terra', w.goodRepos, { fe: ['../x'] }, CALLER), /context must map/);
		assert.throws(() => setProjectRepos(w.base, 'nope', w.goodRepos, undefined, CALLER), /unknown project/);
		assert.equal(readProject(w.base, 'terra')?.repos, undefined, 'nothing was written');
	});
});

describe('homeRepo', () => {
	test('the explicit overrides win, then the data folder\'s own repo, then the project root', () => {
		const w = world('home');
		const env = { AGENT_PLANNER_DATA: w.base, CLAUDE_PROJECT_DIR: w.fe };
		assert.equal(homeRepo(env, w.fe), w.home, 'a session in a member repo still means the data folder\'s repo');
		assert.equal(homeRepo({ ...env, AGENT_PLANNER_PROJECT: w.server }, w.fe), w.server);
		assert.equal(homeRepo({ ...env, DASHBOARD_REPO_ROOT: w.server }, w.fe), w.server);
		const loose = path.join(w.root, 'loose-data');
		mkdirSync(loose);
		assert.equal(homeRepo({ AGENT_PLANNER_DATA: loose, CLAUDE_PROJECT_DIR: w.fe }, w.fe), w.fe, 'a data folder outside .agents keeps today\'s rule');
	});
});

describe('the resolver', () => {
	test('projectRepos: the list, or the home alone for a project with none', () => {
		const w = world('list');
		const env = { AGENT_PLANNER_DATA: w.base, CLAUDE_PROJECT_DIR: w.fe };
		assert.deepEqual(projectRepos('terra', w.base, env), [{ name: 'home', path: w.home, home: true }]);
		setProjectRepos(w.base, 'terra', w.goodRepos, undefined, CALLER);
		assert.deepEqual(projectRepos('terra', w.base, env).map((repo) => repo.name), ['home', 'fe', 'server']);
	});

	test('sessionRepo: containment, the deepest repo, and a linked worktree reads as its main checkout', () => {
		const w = world('session');
		const nested = path.join(w.home, 'repos', 'inner');
		mkdirSync(path.join(nested, 'src'), { recursive: true });
		const repos = [...w.goodRepos, { name: 'inner', path: nested }];
		assert.equal(sessionRepo(repos, { CLAUDE_PROJECT_DIR: w.fe })?.name, 'fe');
		assert.equal(sessionRepo(repos, {}, path.join(w.fe, 'src'))?.name, 'fe', 'a subfolder of a repo; the cwd when there is no CLAUDE_PROJECT_DIR');
		assert.equal(sessionRepo(repos, { CLAUDE_PROJECT_DIR: path.join(nested, 'src') })?.name, 'inner', 'a member inside the home is its own repo');
		assert.equal(sessionRepo(repos, { CLAUDE_PROJECT_DIR: path.join(w.home, 'docs') })?.name, 'home');
		assert.equal(sessionRepo(repos, { CLAUDE_PROJECT_DIR: w.root }), null, 'outside every listed repo');
		assert.equal(sessionRepo(repos, { CLAUDE_PROJECT_DIR: `${w.fe}-other` }), null, 'a folder whose name starts like a repo is not inside it');
		const git = (...args: string[]) => spawnSync('git', ['-C', w.fe, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
		git('init', '-q');
		git('commit', '-q', '--allow-empty', '-m', 'first');
		const worktree = path.join(w.root, 'fe-worktree');
		assert.equal(git('worktree', 'add', '-q', worktree).status, 0);
		assert.equal(sessionRepo(repos, { CLAUDE_PROJECT_DIR: worktree })?.name, 'fe');
	});

	test('projectsOfRepo: the projects whose repos hold a folder; a project with no list belongs to the home', () => {
		const w = world('of-repo');
		createProject(w.base, { id: 'other', title: 'Other', ...CALLER });
		const env = { AGENT_PLANNER_DATA: w.base, CLAUDE_PROJECT_DIR: w.home };
		assert.deepEqual(projectsOfRepo(w.fe, w.base, env), [], 'no list: only the home');
		assert.deepEqual(projectsOfRepo(w.home, w.base, env), ['other', 'terra']);
		setProjectRepos(w.base, 'terra', w.goodRepos, undefined, CALLER);
		assert.deepEqual(projectsOfRepo(path.join(w.fe, 'src'), w.base, env), ['terra']);
	});

	test('repoPath: a name gives its folder, no name the home, an unlisted name null', () => {
		const w = world('path');
		createPlan(w.base, { id: 'alpha', title: 'Alpha' });
		addPlans(w.base, 'terra', ['alpha'], CALLER);
		setProjectRepos(w.base, 'terra', w.goodRepos, undefined, CALLER);
		assert.equal(repoPath(w.base, 'alpha', 'fe'), w.fe);
		assert.equal(repoPath(w.base, 'project:terra', 'server'), w.server);
		assert.equal(repoPath(w.base, 'alpha'), w.home);
		assert.equal(repoPath(w.base, 'alpha', 'nope'), null);
	});

	test('resolveRepoFlag: a listed name, the session\'s repo as the default, and the refusals', () => {
		const w = world('flag');
		createPlan(w.base, { id: 'alpha', title: 'Alpha' });
		createPlan(w.base, { id: 'loose', title: 'Loose' });
		addPlans(w.base, 'terra', ['alpha'], CALLER);
		const inFe = { CLAUDE_PROJECT_DIR: w.fe };
		assert.deepEqual(resolveRepoFlag(w.base, 'alpha', undefined, inFe), { ok: true, repo: undefined }, 'a project with no repos stores nothing');
		const refused = resolveRepoFlag(w.base, 'alpha', 'fe', inFe);
		assert.equal(refused.ok, false);
		setProjectRepos(w.base, 'terra', w.goodRepos, undefined, CALLER);
		assert.deepEqual(resolveRepoFlag(w.base, 'alpha', undefined, inFe), { ok: true, repo: 'fe' });
		assert.deepEqual(resolveRepoFlag(w.base, 'alpha', undefined, { CLAUDE_PROJECT_DIR: w.root }), { ok: true, repo: undefined });
		assert.deepEqual(resolveRepoFlag(w.base, 'alpha', 'server', inFe), { ok: true, repo: 'server' });
		assert.deepEqual(resolveRepoFlag(w.base, 'project:terra', 'fe', inFe), { ok: true, repo: 'fe' });
		const bad = resolveRepoFlag(w.base, 'alpha', 'web', inFe);
		assert.deepEqual(bad, { ok: false, message: "repo web is not one of project terra's repos: home, fe, server" });
		assert.equal(resolveRepoFlag(w.base, 'loose', 'fe', inFe).ok, false, 'a plan in no project');
		assert.deepEqual(resolveRepoFlag(w.base, 'loose', undefined, inFe), { ok: true, repo: undefined });
		assert.equal(resolveRepoFlag(w.base, 'alpha', '', inFe).ok, false, 'an empty name is not a repo');
		assert.equal(resolveRepoFlag(w.base, 'alpha', '../fe', inFe).ok, false);
	});
});
