// init.ts --project refuses before it writes anything: every problem is printed, and no folder, setting, link, list entry or project appears.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { INIT_PORT, initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';

const worlds: { remove: () => void }[] = [];
const world = () => {
	const created = initProjectWorld('init-project-refusals');
	worlds.push(created);
	return created;
};
afterEach(() => {
	for (const created of worlds.splice(0)) created.remove();
});

type World = ReturnType<typeof world>;

/** Runs init with `args` and expects a refusal that wrote nothing; -> the lines printed on stderr. */
function refused(w: World, args: string[], env: Record<string, string | undefined> = {}): string {
	const before = w.snapshot();
	const result = w.init(args, env);
	assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
	assert.equal(result.stdout, '');
	assert.deepEqual(w.snapshot(), before, 'a refusal must write nothing');
	assert.match(result.stderr, /nothing written: \d+ refusals?\n$/);
	return result.stderr;
}

const commit = (w: World, repo: string) => assert.equal(spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'x'], { env: w.gitEnv() }).status, 0);

test('a linked worktree is refused, and so is a submodule', () => {
	const w = world();
	commit(w, w.repos.fe);
	const linked = path.join(w.root, 'linked');
	assert.equal(spawnSync('git', ['-C', w.repos.fe, 'worktree', 'add', '-q', linked], { env: w.gitEnv() }).status, 0);
	const sub = path.join(w.root, 'sub');
	w.write(path.join(sub, '.git'), `gitdir: ${path.join(w.repos.workspace, '.git', 'modules', 'sub')}\n`);
	const text = refused(w, ['--project', 'terra', '--home', `workspace=${w.repos.workspace}`, '--repo', `fe=${linked}`, '--repo', `server=${sub}`, '--port', INIT_PORT]);
	assert.match(text, new RegExp(`refused: fe: ${linked} is a linked git worktree or a submodule, not a main checkout`));
	assert.match(text, new RegExp(`refused: server: ${sub} is a linked git worktree or a submodule, not a main checkout`));
});

test('a folder that is not a git checkout, or only inside one, is refused', () => {
	const w = world();
	const plain = path.join(w.root, 'plain');
	mkdirSync(plain);
	const inside = path.join(w.repos.fe, 'src');
	mkdirSync(inside);
	const text = refused(w, ['--project', 'terra', '--home', `workspace=${w.repos.workspace}`, '--repo', `plain=${plain}`, '--repo', `src=${inside}`, '--port', INIT_PORT]);
	assert.match(text, new RegExp(`refused: plain: ${plain} is not a git checkout`));
	assert.match(text, new RegExp(`refused: src: ${inside} is inside a git checkout but is not its root`));
	assert.match(refused(w, w.projectArgs('terra', { names: ['workspace', 'fe'] }).concat(['--repo', `gone=${path.join(w.root, 'gone')}`])), /refused: gone: .*gone is not a folder/);
});

test('a folder under the temporary folder is refused when the list is the machine\'s own', () => {
	const w = world();
	const text = refused(w, w.projectArgs(), { AGENT_PLANNER_REGISTRY: undefined, HOME: w.root });
	assert.match(text, new RegExp(`refused: workspace: ${w.repos.workspace} is under the temporary folder`));
	assert.match(text, /refused: design: .* is under the temporary folder/);
});

test('names must match the pattern and be unique', () => {
	const w = world();
	const text = refused(w, ['--project', 'terra', '--home', `workspace=${w.repos.workspace}`, '--repo', `Bad_Name=${w.repos.fe}`, '--repo', `x=${w.repos.server}`, '--repo', `x=${w.repos.design}`, '--repo', `${w.repos.design}`, '--port', INIT_PORT]);
	assert.match(text, /refused: repo name "Bad_Name" must match \^\[a-z0-9\]\[a-z0-9-\]\{0,23\}\$/);
	assert.match(text, /refused: repo name "x" is used twice/);
	assert.match(text, /refused: --repo .* needs the form <name>=<dir>/);
});

test('a repo inside another is refused, except a member in the home (but not in its .agents)', () => {
	const w = world();
	const innerFe = w.newRepo(path.join(w.repos.fe, 'inner'));
	const inAgents = w.newRepo(path.join(w.repos.workspace, '.agents', 'nested'));
	const text = refused(w, ['--project', 'terra', '--home', `workspace=${w.repos.workspace}`, '--repo', `fe=${w.repos.fe}`, '--repo', `inner=${innerFe}`, '--repo', `agents=${inAgents}`, '--repo', `same=${w.repos.fe}`, '--port', INIT_PORT]);
	assert.match(text, new RegExp(`refused: inner \\(${innerFe}\\) is inside fe \\(${w.repos.fe}\\)`));
	assert.match(text, new RegExp(`refused: agents \\(${inAgents}\\) is inside workspace's .agents folder`));
	assert.match(text, /refused: fe and same are the same folder/);
	const allowed = w.newRepo(path.join(w.repos.workspace, 'repos', 'x'));
	const ok = w.init(['--project', 'terra', '--home', `workspace=${w.repos.workspace}`, '--repo', `x=${allowed}`, '--port', INIT_PORT]);
	assert.equal(ok.status, 0, ok.stderr);
});

test('a member with a data folder of its own is refused', () => {
	const w = world();
	mkdirSync(path.join(w.repos.fe, '.agents', 'dashboard'), { recursive: true });
	mkdirSync(path.join(w.repos.server, '.agents', 'planner'), { recursive: true });
	const text = refused(w, w.projectArgs());
	assert.match(text, new RegExp(`refused: fe: ${path.join(w.repos.fe, '.agents', 'dashboard')} exists, so fe has a data folder of its own`));
	assert.match(text, new RegExp(`refused: server: ${path.join(w.repos.server, '.agents', 'planner')} exists`));
});

test('a member whose settings name another data folder, or are not JSON, is refused', () => {
	const w = world();
	w.write(w.settingsFile(w.repos.fe), JSON.stringify({ env: { AGENT_PLANNER_DATA: '/somewhere/.agents/dashboard' } }));
	w.write(w.settingsFile(w.repos.server), '{ not json');
	const text = refused(w, w.projectArgs());
	assert.match(text, /refused: fe: .*settings\.local\.json names AGENT_PLANNER_DATA \/somewhere\/\.agents\/dashboard, another data folder than /);
	assert.match(text, /refused: server: .*settings\.local\.json is not valid JSON, so it is left for you to fix/);
});

test('a repo already listed in another project of this data folder is refused', () => {
	const w = world();
	assert.equal(w.init(w.projectArgs('terra', { names: ['workspace', 'fe'] })).status, 0);
	const text = refused(w, w.projectArgs('other', { names: ['workspace', 'fe', 'server'] }));
	assert.match(text, new RegExp(`refused: fe \\(${w.repos.fe}\\) is already listed in project "terra" of ${w.data}`));
	assert.match(text, new RegExp(`refused: workspace \\(${w.repos.workspace}\\) is already listed in project "terra"`));
	assert.doesNotMatch(text, /server/);
});

test('a repo already listed in a project of another dashboard on the machine is refused', () => {
	const w = world();
	const otherHome = w.newRepo(path.join(w.root, 'repos', 'other-home'));
	assert.equal(w.init(['--project', 'first', '--home', `other-home=${otherHome}`, '--repo', `fe=${w.repos.fe}`, '--port', '4312']).status, 0);
	const text = refused(w, w.projectArgs('second', { names: ['workspace', 'fe'] }), {});
	assert.match(text, new RegExp(`refused: fe \\(${w.repos.fe}\\) is already listed in project "first" of ${path.join(otherHome, '.agents', 'dashboard')}`));
});

test('a list of dashboards that cannot be read stops the run, and a plan id cannot be a project id', () => {
	const w = world();
	w.write(w.registry, 'not json');
	assert.match(refused(w, w.projectArgs()), /refused: the list of dashboards .*dashboards\.json: the list is not JSON/);
	const v = world();
	mkdirSync(path.join(v.data, 'plans', 'terra'), { recursive: true });
	assert.match(refused(v, v.projectArgs()), /refused: "terra" is a plan id of .*: plans and projects share one id space/);
});

test('--context must name a repo, stay inside it, and exist', () => {
	const w = world();
	w.write(path.join(w.repos.fe, 'AGENTS.md'), '# fe');
	symlinkSync('AGENTS.md', path.join(w.repos.fe, 'link.md'));
	const text = refused(w, w.projectArgs('terra', { extra: ['--context', 'nope=AGENTS.md', '--context', 'fe=../x.md', '--context', 'fe=/etc/passwd', '--context', 'fe=missing.md'] }));
	assert.match(text, /refused: --context nope=AGENTS\.md: the name must be one of the repos \(workspace, fe, server, design\)/);
	assert.match(text, /refused: --context fe=\.\.\/x\.md: the path must be relative to the repo, with no \.\./);
	assert.match(text, /refused: --context fe=\/etc\/passwd: the path must be relative/);
	assert.match(text, /refused: --context fe=missing\.md: .*missing\.md does not exist/);
});

test('every refusal is printed, with their count', () => {
	const w = world();
	mkdirSync(path.join(w.repos.fe, '.agents', 'dashboard'), { recursive: true });
	w.write(w.settingsFile(w.repos.server), '[]');
	const text = refused(w, w.projectArgs());
	assert.equal(text.trim().split('\n').length, 3);
	assert.match(text, /nothing written: 2 refusals/);
});

test('usage errors exit 2', () => {
	const w = world();
	for (const args of [['--project', 'terra'], ['--check'], ['--discover'], ['--repo'], ['--project', 'terra', '--home', w.repos.workspace, '--port', 'x'], ['--check', '--project', 'terra', '--dry-run']]) {
		const result = w.init(args);
		assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
		assert.match(result.stderr, /usage: init\.ts --project/);
	}
});
