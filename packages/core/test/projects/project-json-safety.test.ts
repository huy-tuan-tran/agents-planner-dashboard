// project.json as a file other things can edit: the writers keep every key they did not change (also the ones parsing drops), the repos' paths are
// checked on disk where a folder is about to be trusted, and one definition of "the home" serves both the file's check and the session.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { dataFolderHome, projectDir } from '@agent-planner/core/storage/locations.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { homeRepo, repoPath, resolveRepoFlag } from '@agent-planner/core/storage/project-repos.ts';
import { addPlans, createProject, readProject, setImprovementsProject, setProjectRepos, setProjectStatus, setProjectTitle } from '@agent-planner/core/storage/projects.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-project-json-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };

const git = (folder: string, ...args: string[]) => spawnSync('git', ['-C', folder, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

/** Home, fe and server as git checkouts (home with a commit, so it can have a linked worktree), the data folder under home, and project terra. */
function world(name: string, dataFolder = path.join('.agents', 'dashboard')) {
	const root = mkdtempSync(path.join(tmp, `${name}-`));
	const [home, fe, server] = ['home', 'fe', 'server'].map((repo) => path.join(root, repo)) as [string, string, string];
	for (const folder of [home, fe, server]) {
		mkdirSync(folder, { recursive: true });
		git(folder, 'init', '-q');
		git(folder, 'commit', '-q', '--allow-empty', '-m', 'first');
	}
	const base = path.join(home, dataFolder);
	mkdirSync(path.join(base, '.runtime'), { recursive: true });
	createProject(base, { id: 'terra', title: 'Terrarium', ...CALLER });
	const goodRepos = [{ name: 'home', path: home, home: true }, { name: 'fe', path: fe }, { name: 'server', path: server }];
	const file = path.join(projectDir(base, 'terra'), 'project.json');
	const stored = () => parseJson<Record<string, unknown>>(readFileSync(file, 'utf8'));
	const hand = (fields: Record<string, unknown>) => writeFileSync(file, JSON.stringify({ ...stored(), ...fields }));
	return { root, home, fe, server, base, goodRepos, file, stored, hand };
}

describe('the writers keep what parsing dropped', () => {
	// A repo list that is invalid right now (a repo moved): parsing drops it, the file still holds it.
	const brokenRepos = (w: ReturnType<typeof world>) => ({ repos: [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: path.join(w.root, 'moved') }], context: { fe: ['AGENTS.md'] }, future: { kept: true } });

	test('a title change keeps repos, context and unknown keys', () => {
		const w = world('title');
		w.hand(brokenRepos(w));
		w.hand({ repos: [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: 'relative' }] });
		assert.equal(readProject(w.base, 'terra')?.repos, undefined, 'parsing drops it');
		setProjectTitle(w.base, 'terra', 'Renamed', CALLER);
		assert.deepEqual(w.stored().repos, [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: 'relative' }]);
		assert.deepEqual(w.stored().context, { fe: ['AGENTS.md'] });
		assert.deepEqual(w.stored().future, { kept: true });
		assert.equal(w.stored().title, 'Renamed');
	});

	test('a status change and a move of the improvements project keep them too', () => {
		const w = world('status');
		w.hand({ ...brokenRepos(w), repos: 'not a list' });
		setProjectStatus(w.base, 'terra', 'done', CALLER);
		assert.equal(w.stored().repos, 'not a list');
		assert.deepEqual(w.stored().future, { kept: true });
		createProject(w.base, { id: 'other', title: 'Other', ...CALLER });
		setImprovementsProject(w.base, 'terra', CALLER);
		setImprovementsProject(w.base, 'other', CALLER);
		assert.equal(w.stored().repos, 'not a list', 'unmarked as the improvements project');
		assert.equal(w.stored().takesImprovements, undefined);
		assert.deepEqual(w.stored().future, { kept: true });
	});

	test('setProjectRepos keeps unknown keys and replaces a repos list parsing had dropped', () => {
		const w = world('repos');
		w.hand({ future: { kept: true }, repos: 'junk' });
		assert.equal(setProjectRepos(w.base, 'terra', w.goodRepos, undefined, CALLER), true);
		assert.deepEqual(w.stored().future, { kept: true });
		assert.equal(readProject(w.base, 'terra')?.repos?.length, 3);
	});
});

describe('repos are checked on disk where they are about to be trusted', () => {
	test('parsing refuses an entry with an unknown key, the root and the home directory', () => {
		const w = world('parse');
		for (const bad of [{ name: 'fe', path: w.fe, extra: 1 }, { name: 'fe', path: '/' }, { name: 'fe', path: homedir() }]) {
			w.hand({ repos: [{ name: 'home', path: w.home, home: true }, bad] });
			assert.equal(readProject(w.base, 'terra')?.repos, undefined, JSON.stringify(bad));
		}
	});

	test('more than 20 context entries for a repo drop the context; 20 are kept', () => {
		const w = world('context-cap');
		const files = (count: number) => Array.from({ length: count }, (_, i) => `docs/${i}.md`);
		w.hand({ repos: w.goodRepos, context: { fe: files(20) } });
		assert.equal(readProject(w.base, 'terra')?.context?.fe?.length, 20);
		w.hand({ context: { fe: files(21) } });
		assert.equal(readProject(w.base, 'terra')?.context, undefined);
	});

	test('a project.json over 64 KB reads as no project instead of being parsed', () => {
		const w = world('cap');
		w.hand({ padding: 'x'.repeat(70 * 1024) });
		assert.equal(readProject(w.base, 'terra'), null);
	});

	test('setProjectRepos refuses a missing folder, a plain folder, a subfolder of a checkout, the root and a file', () => {
		const w = world('write-refuse');
		const plain = path.join(w.root, 'plain');
		mkdirSync(path.join(plain), { recursive: true });
		const sub = path.join(w.fe, 'src');
		mkdirSync(sub);
		const file = path.join(w.root, 'afile');
		writeFileSync(file, 'x');
		for (const bad of [path.join(w.root, 'missing'), plain, sub, '/', file]) {
			assert.throws(() => setProjectRepos(w.base, 'terra', [{ name: 'home', path: w.home, home: true }, { name: 'bad', path: bad }], undefined, CALLER), /bad|root|checkout|folder/, bad);
		}
		assert.equal(readProject(w.base, 'terra')?.repos, undefined, 'nothing was written');
	});

	test('setProjectRepos stores the real path of a symlinked checkout', () => {
		const w = world('symlink');
		const link = path.join(w.root, 'fe-link');
		symlinkSync(w.fe, link);
		assert.equal(setProjectRepos(w.base, 'terra', [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: link }], undefined, CALLER), true);
		assert.equal(readProject(w.base, 'terra')?.repos?.[1]?.path, realpathSync(w.fe));
	});

	test('a hand-edited path that is not a checkout root is refused where a CLI would run git in it', () => {
		const w = world('use');
		createPlan(w.base, { id: 'alpha', title: 'Alpha' });
		addPlans(w.base, 'terra', ['alpha'], CALLER);
		const sub = path.join(w.fe, 'src');
		mkdirSync(sub);
		w.hand({ repos: [{ name: 'home', path: w.home, home: true }, { name: 'fe', path: sub }, { name: 'server', path: w.server }] });
		assert.equal(repoPath(w.base, 'alpha', 'fe'), null);
		const flagged = resolveRepoFlag(w.base, 'alpha', 'fe', {});
		assert.equal(flagged.ok, false);
		assert.match(flagged.ok ? '' : flagged.message, /not the root of a git checkout/);
		assert.equal(repoPath(w.base, 'alpha', 'server'), realpathSync(w.server));
		assert.deepEqual(resolveRepoFlag(w.base, 'alpha', 'server', {}), { ok: true, repo: 'server' });
	});
});

describe('one definition of the home', () => {
	test('dataFolderHome: <repo>/.agents/dashboard and <repo>/.agents/planner, nothing else', () => {
		assert.equal(dataFolderHome('/r/home/.agents/dashboard'), '/r/home');
		assert.equal(dataFolderHome('/r/home/.agents/planner'), '/r/home');
		assert.equal(dataFolderHome('/r/home/custom/data'), null);
		assert.equal(dataFolderHome('/r/home/.agents/other'), null);
	});

	test('setProjectRepos refuses a data folder that is not <repo>/.agents/dashboard, as homeRepo would not call its grandparent the home', () => {
		const w = world('custom-data', path.join('custom', 'data'));
		assert.throws(() => setProjectRepos(w.base, 'terra', w.goodRepos, undefined, CALLER), /<repo>\/\.agents\/dashboard/);
		assert.equal(homeRepo({ AGENT_PLANNER_DATA: w.base, CLAUDE_PROJECT_DIR: w.fe }, w.fe), w.fe, 'the session\'s own root, as before');
	});

	test('the .agents/planner data folder works for both', () => {
		const w = world('planner', path.join('.agents', 'planner'));
		assert.equal(setProjectRepos(w.base, 'terra', w.goodRepos, undefined, CALLER), true);
		assert.equal(homeRepo({ AGENT_PLANNER_DATA: w.base, CLAUDE_PROJECT_DIR: w.fe }, w.fe), w.home);
	});

	test('a session in a linked worktree of a member repo reads the home\'s files, not the member worktree\'s', () => {
		const w = world('member-worktree');
		const worktree = path.join(w.root, 'fe-worktree');
		assert.equal(git(w.fe, 'worktree', 'add', '-q', worktree).status, 0);
		assert.equal(homeRepo({ AGENT_PLANNER_DATA: w.base, CLAUDE_PROJECT_DIR: worktree }, worktree), w.home);
	});

	test('a linked worktree of the home repo keeps its own root while the data folder is the main checkout\'s', () => {
		const w = world('home-worktree');
		const worktree = path.join(w.root, 'home-worktree');
		assert.equal(git(w.home, 'worktree', 'add', '-q', worktree).status, 0);
		assert.equal(homeRepo({ AGENT_PLANNER_DATA: w.base, CLAUDE_PROJECT_DIR: worktree }, worktree), worktree);
	});
});
