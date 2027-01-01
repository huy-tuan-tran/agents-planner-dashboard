// init.ts keeps what it does not own safe: a symlinked or oversized exclude file, a settings file's mode and later edits, a project that is
// already set up, and every check that used to fail only at the last step now refuses before the first write.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { INIT_PORT, initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';

const worlds: { remove: () => void }[] = [];
const world = () => {
	const created = initProjectWorld('init-project-safety');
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

/** A file outside the repos that a repo's exclude file links to, as a dotfiles tool would keep it. */
function linkExclude(w: World, repo: string, content: string): string {
	const target = path.join(w.root, 'dotfiles', `${path.basename(repo)}-exclude`);
	w.write(target, content);
	mkdirSync(path.dirname(w.excludeFile(repo)), { recursive: true });
	rmSync(w.excludeFile(repo), { force: true });
	symlinkSync(target, w.excludeFile(repo));
	return target;
}

test('a symlinked or oversized .git/info/exclude is refused, and its target is never overwritten', () => {
	const w = world();
	const target = linkExclude(w, w.repos.fe, '# managed by dotfiles\n');
	w.write(w.excludeFile(w.repos.server), `${'x'.repeat(1024 * 1024 + 10)}\n`);
	const text = refused(w, w.projectArgs());
	assert.match(text, new RegExp(`refused: fe: ${w.excludeFile(w.repos.fe)} is a symlink, so its lines are left for you to add`));
	assert.match(text, new RegExp(`refused: server: ${w.excludeFile(w.repos.server)} is larger than 1 MB, so its lines are left for you to add`));
	assert.equal(readFileSync(target, 'utf8'), '# managed by dotfiles\n');
});

test('single-repo init leaves a symlinked exclude file alone and says so', () => {
	const w = world();
	const target = linkExclude(w, w.repos.fe, '# managed by dotfiles\n');
	const result = w.init([w.repos.fe]);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, new RegExp(`warning: ${w.excludeFile(w.repos.fe)} is a symlink, so \\.claude/skills/agent-planner is not added to it: add that line by hand`));
	assert.equal(readFileSync(target, 'utf8'), '# managed by dotfiles\n');
});

test('an empty title, a half-made project folder, a full list and a symlinked .agents are refused up front', () => {
	const w = world();
	assert.match(refused(w, w.projectArgs('terra', { extra: ['--title', ' '] })), /refused: --title is empty/);
	mkdirSync(path.join(w.data, 'projects', 'terra'), { recursive: true });
	assert.match(refused(w, w.projectArgs()), new RegExp(`refused: ${path.join(w.data, 'projects', 'terra')} exists but its project.json is missing or not a usable project file`));
	const full = world();
	full.write(full.registry, JSON.stringify({ version: 1, dashboards: Array.from({ length: 100 }, () => ({})) }));
	assert.match(refused(full, full.projectArgs()), /refused: the list of dashboards .* already holds 100 dashboards: remove or prune some first/);
	const linked = world();
	const elsewhere = path.join(linked.root, 'elsewhere');
	mkdirSync(elsewhere);
	symlinkSync(elsewhere, path.join(linked.repos.workspace, '.agents'));
	assert.match(refused(linked, linked.projectArgs()), /refused: workspace: .*\.agents is a symlink/);
});

test('a home directory that is a symlink to a repo is refused in planning', () => {
	const w = world();
	const homeLink = path.join(w.root, 'home-link');
	symlinkSync(w.repos.workspace, homeLink);
	assert.match(refused(w, w.projectArgs('terra', { names: ['workspace', 'fe'] }), { HOME: homeLink }), /refused: repo "workspace": .* is the root or the home directory, not a repo/);
});

test('a home with a legacy .agents/planner data folder is refused, as a member is', () => {
	const w = world();
	mkdirSync(path.join(w.repos.workspace, '.agents', 'planner'), { recursive: true });
	assert.match(refused(w, w.projectArgs()), new RegExp(`refused: workspace: ${path.join(w.repos.workspace, '.agents', 'planner')} exists, so the home already has its data folder at .agents/planner: move it or name it with AGENT_PLANNER_DATA first`));
});

test('single-repo init refuses a repo that a project lists, and invalid or linked settings with --write-settings', () => {
	const w = world();
	assert.equal(w.init(w.projectArgs('terra', { names: ['workspace', 'fe'] })).status, 0);
	const before = w.settingsOf(w.repos.fe);
	for (const args of [[w.repos.fe], [w.repos.fe, '--write-settings']]) {
		const result = w.init(args);
		assert.equal(result.status, 1, result.stdout);
		assert.match(result.stderr, new RegExp(`refused: ${w.repos.fe} is a repo of project "terra" of ${w.data}.*init\\.ts --project terra`));
	}
	assert.ok(!existsSync(path.join(w.repos.fe, '.agents')), 'no data folder of its own');
	assert.deepEqual(w.settingsOf(w.repos.fe), before);
	assert.equal(readFileSync(w.registry, 'utf8').split('"dataDir"').length - 1, 1, 'still one list entry');

	w.write(w.settingsFile(w.repos.server), '{ not json');
	const invalid = w.init([w.repos.server, '--write-settings']);
	assert.equal(invalid.status, 1);
	assert.match(invalid.stderr, /refused: .*settings\.local\.json is not valid JSON, so it is left for you to fix/);
	assert.equal(readFileSync(w.settingsFile(w.repos.server), 'utf8'), '{ not json');
	assert.ok(!existsSync(path.join(w.repos.server, '.agents')));

	const target = path.join(w.root, 'dotfiles', 'settings.json');
	w.write(target, '{"permissions":{"allow":["Bash(ls:*)"]}}');
	mkdirSync(path.dirname(w.settingsFile(w.repos.design)), { recursive: true });
	symlinkSync(target, w.settingsFile(w.repos.design));
	const linked = w.init([w.repos.design, '--write-settings']);
	assert.equal(linked.status, 1);
	assert.match(linked.stderr, /settings\.local\.json is not a regular file/);
	assert.equal(readFileSync(target, 'utf8'), '{"permissions":{"allow":["Bash(ls:*)"]}}');
});

test('a settings file keeps its mode through a run', () => {
	const w = world();
	w.write(w.settingsFile(w.repos.fe), JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] } }));
	chmodSync(w.settingsFile(w.repos.fe), 0o600);
	assert.equal(w.init(w.projectArgs('terra', { names: ['workspace', 'fe'] })).status, 0);
	assert.equal(statSync(w.settingsFile(w.repos.fe)).mode & 0o777, 0o600);
});

test('a permission a live session adds between planning and the write is kept', async () => {
	const w = world();
	w.write(w.settingsFile(w.repos.fe), JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] } }));
	// The dashboards list is locked, so the run waits there after planning; the "always allow" lands in that gap.
	mkdirSync(`${w.registry}.lock`);
	const initCli = path.resolve(import.meta.dir, '..', '..', 'apps', 'cli', 'init.ts');
	const env: Record<string, string> = { ...w.gitEnv(), AGENT_PLANNER_REGISTRY: w.registry } as Record<string, string>;
	delete env.CLAUDE_CODE_SESSION_ID;
	const child = spawn(process.execPath, [initCli, ...w.projectArgs('terra', { names: ['workspace', 'fe'] })], { env, cwd: w.root });
	let out = '';
	child.stdout.on('data', (chunk) => (out += chunk));
	const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
	for (let waited = 0; !out.includes('data folder: created') && waited < 100; waited += 1) await new Promise((resolve) => setTimeout(resolve, 100));
	assert.match(out, /data folder: created/);
	w.write(w.settingsFile(w.repos.fe), JSON.stringify({ permissions: { allow: ['Bash(ls:*)', 'Bash(git status:*)'] } }));
	rmdirSync(`${w.registry}.lock`);
	assert.equal(await exited, 0, out);
	const after = w.settingsOf(w.repos.fe) as { permissions: { allow: string[] }; env: Record<string, string> };
	assert.deepEqual(after.permissions.allow, ['Bash(ls:*)', 'Bash(git status:*)']);
	assert.equal(after.env.AGENT_PLANNER_DATA, w.data);
});

test('a rerun says which repos left the list and which were renamed, and moves the renamed repo\'s context', () => {
	const w = world();
	w.write(path.join(w.repos.fe, 'notes.md'), '# notes');
	const first = w.init(w.projectArgs('terra', { names: ['workspace', 'fe', 'server'], extra: ['--context', 'fe=notes.md'] }));
	assert.equal(first.status, 0, first.stderr);
	const second = w.init(['--project', 'terra', '--home', `workspace=${w.repos.workspace}`, '--repo', `frontend=${w.repos.fe}`, '--port', INIT_PORT]);
	assert.equal(second.status, 0, second.stderr);
	assert.match(second.stdout, new RegExp(`server \\(${w.repos.server}\\) is no longer a repo of terra: its \\.claude/settings\\.local\\.json still points at ${w.data}; remove that block by hand or rerun with it`));
	assert.match(second.stdout, new RegExp(`fe \\(${w.repos.fe}\\) is now named frontend in terra: its context entries move to frontend`));
	const project = JSON.parse(readFileSync(path.join(w.data, 'projects', 'terra', 'project.json'), 'utf8')) as { context: Record<string, string[]> };
	assert.ok(project.context.frontend?.includes('notes.md'), JSON.stringify(project.context));
	assert.equal(project.context.fe, undefined);
});

test('settings the merge would lose or crash on are refused, and a folder named ..x inside a repo counts as inside it', () => {
	const w = world();
	w.write(w.settingsFile(w.repos.fe), JSON.stringify({ env: 'oops' }));
	w.write(w.settingsFile(w.repos.server), JSON.stringify({ hooks: { SessionStart: [null] } }));
	const text = refused(w, w.projectArgs());
	assert.match(text, /refused: fe: .*settings\.local\.json holds an env that is not an object, so it is left for you to fix/);
	assert.match(text, /refused: server: .*settings\.local\.json holds a SessionStart entry that is not an object with a list of hook objects, so it is left for you to fix/);
	const v = world();
	const dotted = v.newRepo(path.join(v.repos.fe, '..x'));
	assert.match(refused(v, ['--project', 'terra', '--home', `workspace=${v.repos.workspace}`, '--repo', `fe=${v.repos.fe}`, '--repo', `dotted=${dotted}`, '--port', INIT_PORT]), new RegExp(`refused: dotted \\(${dotted}\\) is inside fe`));
});

test('a repo whose .claude/skills links to a tracked folder of its own stays clean in git; one that links outside the repo is refused', () => {
	const w = world();
	const fe = w.repos.fe;
	const git = (args: string[]) => spawnSyncGit(w, fe, args);
	w.write(path.join(fe, '.agents', 'skills', 'own', 'SKILL.md'), 'own\n');
	mkdirSync(path.join(fe, '.claude'), { recursive: true });
	symlinkSync(path.join('..', '.agents', 'skills'), path.join(fe, '.claude', 'skills'));
	assert.equal(git(['add', '-A']).status, 0);
	assert.equal(git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'skills in a tracked folder']).status, 0);
	const result = w.init(w.projectArgs());
	assert.equal(result.status, 0, result.stderr);
	assert.ok(existsSync(path.join(fe, '.agents', 'skills', 'agent-planner')), 'the link lands in the tracked folder');
	assert.ok(w.excludeLines(fe).includes(path.join('.agents', 'skills', 'agent-planner')), 'the exclude line names where the link really is');
	assert.equal(git(['status', '--porcelain']).stdout, '', 'git sees nothing new in fe');

	const v = world();
	const outside = path.join(v.root, 'elsewhere-skills');
	mkdirSync(outside, { recursive: true });
	mkdirSync(path.join(v.repos.server, '.claude'), { recursive: true });
	symlinkSync(outside, path.join(v.repos.server, '.claude', 'skills'));
	assert.match(refused(v, v.projectArgs()), /server: .*\.claude\/skills links outside the repo, so the skill links would land there/);
});

function spawnSyncGit(w: World, repo: string, args: string[]) {
	return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: w.gitEnv() });
}
