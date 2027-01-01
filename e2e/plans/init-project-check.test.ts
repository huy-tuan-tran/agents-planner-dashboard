// init.ts --check and --discover: both only read. --check fails, with a line per repo, for each way a repo can stop reaching the one dashboard.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { INIT_PORT, initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';

const worlds: { remove: () => void }[] = [];
afterEach(() => {
	for (const created of worlds.splice(0)) created.remove();
});

/** A world with the project set up; `check` runs --check as a session in `from` (a repo name or a folder). */
function setUp({ withPort = true } = {}) {
	const w = initProjectWorld('init-project-check');
	worlds.push(w);
	w.write(path.join(w.repos.fe, 'AGENTS.md'), '# fe');
	const args = w.projectArgs();
	const first = w.init(withPort ? args : args.filter((arg, index) => arg !== '--port' && args[index - 1] !== '--port'));
	assert.equal(first.status, 0, first.stderr);
	const check = (from: keyof typeof w.repos | string = 'fe', env: Record<string, string | undefined> = {}) =>
		w.init(['--check', '--project', 'terra'], { AGENT_PLANNER_DATA: w.data, CLAUDE_PROJECT_DIR: from in w.repos ? w.repos[from as keyof typeof w.repos] : from, ...env });
	return { ...w, check };
}

type Setup = ReturnType<typeof setUp>;

test('--check passes for every repo, from the home or a member, and finds the data folder through the repo\'s own settings', () => {
	const w = setUp();
	for (const from of ['workspace', 'server'] as const) {
		const result = w.check(from);
		assert.equal(result.status, 0, result.stdout);
		assert.deepEqual(result.stdout.trim().split('\n').slice(0, 4), ['workspace: ok', 'fe: ok', 'server: ok', 'design: ok']);
	}
	const viaSettings = w.check('design', { AGENT_PLANNER_DATA: '' });
	assert.equal(viaSettings.status, 0, viaSettings.stdout);
});

test('a project set up without --port (served by the machine server) writes no DASHBOARD_PORT and passes --check', () => {
	const w = setUp({ withPort: false });
	for (const repo of Object.values(w.repos)) assert.ok(!JSON.stringify(w.settingsOf(repo)).includes('DASHBOARD_PORT'), repo);
	const result = w.check('workspace');
	assert.equal(result.status, 0, result.stdout);
	assert.deepEqual(result.stdout.trim().split('\n').slice(0, 4), ['workspace: ok', 'fe: ok', 'server: ok', 'design: ok']);
});

test('--check writes nothing', () => {
	const w = setUp();
	const before = w.snapshot();
	w.check();
	assert.deepEqual(w.snapshot(), before);
});

const BREAKS: { name: string; repo: string; expect: RegExp; make: (w: Setup) => void }[] = [
	{ name: 'settings name another data folder', repo: 'fe', expect: /^fe: FAIL AGENT_PLANNER_DATA is \/elsewhere, want /, make: (w) => w.write(w.settingsFile(w.repos.fe), JSON.stringify({ env: { AGENT_PLANNER_DATA: '/elsewhere', DASHBOARD_PORT: INIT_PORT } })) },
	{ name: 'the port differs', repo: 'server', expect: /^server: FAIL DASHBOARD_PORT is 1234, want 4311/, make: (w) => w.write(w.settingsFile(w.repos.server), JSON.stringify({ env: { AGENT_PLANNER_DATA: w.data, DASHBOARD_PORT: '1234' } })) },
	{ name: 'settings missing', repo: 'design', expect: /^design: FAIL .*settings\.local\.json is missing/, make: (w) => rmSync(w.settingsFile(w.repos.design)) },
	{ name: 'settings not json', repo: 'design', expect: /^design: FAIL .*settings\.local\.json is not valid JSON/, make: (w) => w.write(w.settingsFile(w.repos.design), 'nope') },
	{ name: 'a skill link removed', repo: 'server', expect: /^server: FAIL skill verify-cards is not linked/, make: (w) => rmSync(path.join(w.repos.server, '.claude', 'skills', 'verify-cards')) },
	{
		name: 'a skill link pointing elsewhere',
		repo: 'fe',
		expect: /^fe: FAIL skill agent-planner is not linked/,
		make: (w) => {
			rmSync(path.join(w.repos.fe, '.claude', 'skills', 'agent-planner'));
			symlinkSync(w.root, path.join(w.repos.fe, '.claude', 'skills', 'agent-planner'));
		},
	},
	{ name: 'the data folder not excluded', repo: 'workspace', expect: /^workspace: FAIL the data folder is not excluded from git/, make: (w) => writeFileSync(w.excludeFile(w.repos.workspace), '') },
	{ name: 'the home not on the list of dashboards', repo: 'workspace', expect: /^workspace: FAIL the data folder is not on the list of dashboards/, make: (w) => rmSync(w.registry) },
	{ name: 'a context entry missing', repo: 'fe', expect: /^fe: FAIL context AGENTS\.md is missing/, make: (w) => rmSync(path.join(w.repos.fe, 'AGENTS.md')) },
	{ name: 'a folder gone', repo: 'design', expect: /^design: FAIL folder .* is missing/, make: (w) => rmSync(w.repos.design, { recursive: true }) },
];

for (const broken of BREAKS) {
	test(`--check fails and names it when ${broken.name}`, () => {
		const w = setUp();
		broken.make(w);
		const result = w.check('workspace');
		assert.equal(result.status, 1, result.stdout);
		const line = result.stdout.split('\n').find((candidate) => candidate.startsWith(`${broken.repo}: `)) ?? '';
		assert.match(line, broken.expect);
		const lines = result.stdout.trim().split('\n');
		assert.deepEqual(lines.slice(0, 4).map((candidate) => candidate.split(':')[0]), ['workspace', 'fe', 'server', 'design'], 'one line per repo, first');
		assert.equal(lines.filter((candidate) => candidate.includes(': FAIL')).length, 1, result.stdout);
	});
}

test('--check notes a git repo the project does not list but passes by its repos, says nothing for any other folder, and fails for an unknown project or one with no repos', () => {
	const w = setUp();
	const stranger = w.newRepo(path.join(w.root, 'repos', 'stranger'));
	const unlisted = w.check(stranger);
	assert.equal(unlisted.status, 0, unlisted.stdout);
	assert.match(unlisted.stdout, new RegExp(`${stranger}: note: not a repo of project terra \\(repos: workspace, fe, server, design\\); add it with --repo if it belongs`));
	assert.doesNotMatch(unlisted.stdout, /FAIL/);
	const plain = path.join(w.root, 'not-a-repo');
	mkdirSync(plain, { recursive: true });
	const elsewhere = w.check(plain);
	assert.equal(elsewhere.status, 0, elsewhere.stdout);
	assert.doesNotMatch(elsewhere.stdout, /note:|FAIL/);
	const unknown = w.init(['--check', '--project', 'nope'], { AGENT_PLANNER_DATA: w.data });
	assert.equal(unknown.status, 1);
	assert.match(unknown.stdout, /^project nope: FAIL not found in /);
	createProject(w.data, { id: 'plain', title: 'Plain', session: 'sess-1', trace: 'tr_abcdefgh1' });
	const bare = w.init(['--check', '--project', 'plain'], { AGENT_PLANNER_DATA: w.data, CLAUDE_PROJECT_DIR: w.repos.workspace });
	assert.equal(bare.status, 1);
	assert.match(bare.stdout, /^project plain: FAIL project\.json lists no repos/);
});

const writeDoc = (w: Setup, name: string, text: string) => w.write(path.join(w.data, 'projects', 'terra', 'docs', name), text);

test('--check docs: ok when every backticked repo path exists, a note when there are none', () => {
	const w = setUp();
	const none = w.check('fe');
	assert.equal(none.status, 0, none.stdout);
	assert.match(none.stdout, /^docs: none yet \(write them with docs\.ts add --project terra, project-init step 5\)$/m);
	mkdirSync(path.join(w.repos.workspace, 'prds'));
	writeDoc(w, 'overview.md', 'Read `fe/AGENTS.md` and `workspace/prds/`, not `fe/src/*.ts`, `fe/<x>`, `other/none.md` or `run bun`.');
	const ok = w.check('fe');
	assert.equal(ok.status, 0, ok.stdout);
	assert.match(ok.stdout, /^docs: ok$/m);
});

test('--check docs: a missing path, a folder named as a file, a .. escape and a symlink out of the repo fail with the doc and the path', () => {
	const w = setUp();
	w.write(path.join(w.root, 'outside.md'), 'secret');
	symlinkSync(path.join(w.root, 'outside.md'), path.join(w.repos.fe, 'leak.md'));
	symlinkSync(w.root, path.join(w.repos.fe, 'out'));
	w.write(path.join(w.repos.fe, 'file.txt'), 'x');
	writeDoc(w, 'a.md', 'See `fe/gone.md`, `fe/../server/x`, `fe/leak.md`, `fe/out/outside.md` and `fe/file.txt/`.');
	const result = w.check('fe');
	assert.equal(result.status, 1, result.stdout);
	assert.match(result.stdout, /^docs: FAIL a\.md: fe\/gone\.md does not exist; a\.md: fe\/\.\.\/server\/x does not exist; a\.md: fe\/leak\.md does not exist; a\.md: fe\/out\/outside\.md does not exist; a\.md: fe\/file\.txt\/ does not exist$/m);
});

test('--check previews what a fresh session starts with: "you are in" for the repo it runs from, the home otherwise, then the project docs', () => {
	const w = setUp();
	writeDoc(w, 'overview.md', '---\ntitle: Overview\nkind: note\ntarget: project\n---\nbody');
	const fromFe = w.check('fe');
	assert.match(fromFe.stdout, /^a fresh session in fe starts with:\n {2}\[dashboard\] Project "terra" spans 4 repos: .*fe \S+ \(you are in fe\)/m);
	assert.match(fromFe.stdout, /^ {2}Read first: fe\/AGENTS\.md/m);
	const plain = path.join(w.root, 'not-a-repo');
	mkdirSync(plain, { recursive: true });
	const elsewhere = w.check(plain);
	assert.match(elsewhere.stdout, /^a fresh session in workspace starts with:\n {2}\[dashboard\] Project "terra" spans 4 repos: .*workspace \S+ \(home\) \(you are in workspace\)/m);
	assert.doesNotMatch(elsewhere.stdout, /\(you are in fe\)/);
});

test('--discover lists git repos up to two levels below each root with their origin, and writes nothing', () => {
	const w = initProjectWorld('init-project-discover');
	worlds.push(w);
	const root = path.join(w.root, 'projects');
	const flat = w.newRepo(path.join(root, 'flat'));
	const nested = w.newRepo(path.join(root, 'group', 'nested'));
	w.newRepo(path.join(root, 'a', 'b', 'too-deep'));
	w.newRepo(path.join(root, 'node_modules', 'dep'));
	w.newRepo(path.join(root, '.hidden', 'repo'));
	mkdirSync(path.join(root, 'plain-folder'));
	const second = w.newRepo(path.join(w.root, 'elsewhere', 'solo'));
	for (const [repo, url] of [[flat, 'git@github.com:acme/flat.git'], [second, 'https://user:p@ss@example.com/acme/solo.git']] as const) {
		assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', url], { env: w.gitEnv() }).status, 0);
	}
	// A linked worktree has a .git file, not a folder, so it is not a repo of its own.
	w.write(path.join(root, 'worktree', '.git'), `gitdir: ${path.join(flat, '.git', 'worktrees', 'worktree')}\n`);
	const before = readdirSync(w.root, { recursive: true }).map(String).sort();

	const result = w.init(['--discover', root, path.join(w.root, 'elsewhere')]);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(result.stdout.trim().split('\n'), [
		`${flat}  git@github.com:acme/flat.git`,
		`${nested}  (no origin)`,
		`${second}  https://example.com/acme/solo.git`,
	]);
	assert.deepEqual(readdirSync(w.root, { recursive: true }).map(String).sort(), before);
	assert.equal(w.init(['--discover', path.join(w.root, 'missing')]).status, 1);
});
