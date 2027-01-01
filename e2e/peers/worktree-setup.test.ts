// Child worktrees end to end, in a throwaway git repo with a real linked worktree: worktree-setup.ts links the untracked items from the main
// checkout the child pointer names (never a tracked file), plans.ts run in the child writes to the main session's data folder (the pointer's,
// else the main checkout's), and init.ts --orca-setup prints the orca.yaml block and --write adds it once.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import { writeChildPointer } from '@agent-planner/core/storage/worktree-pointer.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-worktree-setup-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = 'abcdef12-1111-2222-3333-444444444444';

// The child finds its data folder by itself: nothing configured, and git reads no config of the user's.
const { AGENT_PLANNER_DATA: _data, DASHBOARD_PLANS_BASE: _base, DASHBOARD_DATA_DIR: _dir, AGENT_PLANNER_PLAN: _plan, AGENT_PLANNER_PROJECT: _project, DASHBOARD_REPO_ROOT: _root, ORCA_ROOT_PATH: _orca, ...inherited } = process.env;
const env = { ...inherited, HOME: tmp, DASHBOARD_WORKTREE_POINTERS_DIR: path.join(tmp, 'pointers'), GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1', CLAUDE_CODE_SESSION_ID: MAIN, CLAUDE_PROJECTS_DIR: path.join(tmp, 'claude-projects') };

const git = (cwd: string, ...args: string[]) => {
	const run = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
};
const bunScript = (cwd: string, script: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { cwd, env, encoding: 'utf8' });
const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};

// The main checkout: a tracked .env.example and package.json, an untracked .env, settings file and data folder.
const main = path.join(tmp, 'main');
write(path.join(main, 'package.json'), '{"name":"app"}\n');
write(path.join(main, '.env.example'), 'EXAMPLE=1\n');
git(main, 'init', '-q', '-b', 'main');
git(main, 'add', 'package.json', '.env.example');
git(main, 'commit', '-q', '-m', 'init');
write(path.join(main, '.env'), 'SECRET=1\n');
write(path.join(main, '.claude', 'settings.local.json'), '{}\n');
mkdirSync(path.join(main, '.agents', 'dashboard', 'plans'), { recursive: true });

test('worktree-setup.ts links the untracked items from the pointer\'s checkout, never a tracked file, and plans.ts writes to the pointer\'s data folder', () => {
	const child = path.join(tmp, 'impl-t1-ab12');
	git(main, 'worktree', 'add', '-q', '-b', 'peer-t1', child);
	const pointerData = path.join(tmp, 'pointer-data');
	writeChildPointer({ mainCheckout: main, dataDir: pointerData, plan: 'impl', owner: { kind: 'plan', id: 'impl' }, childName: 'impl-t1-ab12', createdAt: '2026-11-23T00:00:00.000Z' }, env);
	rmSync(path.join(child, '.env.example'));

	const setup = bunScript(child, 'apps/cli/worktree-setup.ts');
	assert.equal(setup.status, 0, setup.stderr);
	assert.match(setup.stdout, /agent-planner: linking from .*main \(peer of plan impl\)/);
	assert.match(setup.stdout, /agent-planner: linked \.env\n/);
	assert.match(setup.stdout, /agent-planner: linked \.claude\/settings\.local\.json\n/);
	assert.match(setup.stdout, /agent-planner: skipped \.env\.example: tracked by git in the worktree/);
	assert.match(setup.stdout, /agent-planner: node_modules: the main checkout has no node_modules/);
	assert.equal(readlinkSync(path.join(child, '.env')), path.join(main, '.env'));
	assert.equal(existsSync(path.join(child, '.env.example')), false);
	assert.match(bunScript(child, 'apps/cli/worktree-setup.ts').stdout, /skipped \.env: already in the worktree/);

	const made = bunScript(path.join(child), 'apps/cli/plans.ts', 'create', 'from-child', 'From the child', '--trace', 'new');
	assert.equal(made.status, 0, made.stderr);
	assert.ok(existsSync(path.join(pointerData, 'plans', 'from-child')), 'the plan is in the pointer\'s data folder');
	assert.equal(existsSync(path.join(child, '.agents')), false);
});

test('without a pointer: the links come from the .git file\'s main checkout, and plans.ts writes to the main checkout\'s data folder', () => {
	const child = path.join(tmp, 'by-hand');
	git(main, 'worktree', 'add', '-q', '-b', 'by-hand', child);
	const setup = bunScript(child, 'apps/cli/worktree-setup.ts');
	assert.equal(setup.status, 0, setup.stderr);
	assert.ok(lstatSync(path.join(child, '.claude', 'settings.local.json')).isSymbolicLink());
	const made = bunScript(child, 'apps/cli/plans.ts', 'create', 'by-hand-plan', 'By hand', '--trace', 'new');
	assert.equal(made.status, 0, made.stderr);
	assert.ok(existsSync(path.join(main, '.agents', 'dashboard', 'plans', 'by-hand-plan')));
	assert.match(bunScript(main, 'apps/cli/worktree-setup.ts').stdout, /is not a linked git worktree: nothing to link/);
});

test('init.ts --orca-setup prints the block and the settings it needs; --write adds it once and refuses another setup script', () => {
	const project = path.join(tmp, 'orca-project');
	mkdirSync(project);
	const printed = bunScript(project, 'apps/cli/init.ts', '--orca-setup');
	assert.equal(printed.status, 0, printed.stderr);
	assert.match(printed.stdout, /--- orca\.yaml ---\nscripts:\n  setup: \|\n    if \[ -n "\$AGENT_PLANNER_HOME" \]; then bun "\$AGENT_PLANNER_HOME\/apps\/cli\/worktree-setup\.ts"/);
	assert.match(printed.stdout, /export AGENT_PLANNER_HOME=/);
	assert.match(printed.stdout, /setupAgentStartupPolicy\) to wait-for-setup/);
	assert.equal(existsSync(path.join(project, 'orca.yaml')), false, 'printing writes nothing');
	assert.equal(existsSync(path.join(project, '.agents')), false, '--orca-setup does not set up the data folder');

	const written = bunScript(project, 'apps/cli/init.ts', project, '--orca-setup', '--write');
	assert.equal(written.status, 0, written.stderr);
	assert.match(readFileSync(path.join(project, 'orca.yaml'), 'utf8'), /^scripts:\n  setup: \|\n/);
	assert.match(bunScript(project, 'apps/cli/init.ts', '--orca-setup', '--write').stdout, /already runs worktree-setup\.ts, left alone/);

	writeFileSync(path.join(project, 'orca.yaml'), 'scripts:\n  setup: |\n    make dev\n');
	const refused = bunScript(project, 'apps/cli/init.ts', '--orca-setup', '--write');
	assert.equal(refused.status, 2);
	assert.match(refused.stderr, /already has a `scripts\.setup`/);
	assert.equal(bunScript(project, 'apps/cli/init.ts', project, '--write').status, 2, '--write alone is refused');
});
