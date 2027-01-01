// `--dashboard <name>` on the read commands, run as processes: a session on its own dashboard reads another one on the machine's list (its plans, a
// plan's board and task, its review items, comments and docs), a command that changes something is refused before it writes, and an unknown name
// lists the known ones. Which commands take the flag is unit tested in apps/cli/test/dashboards/dashboard-flag.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-flag-e2e-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SESSION = '44444444-aaaa-bbbb-cccc-000000000004';
const list = path.join(tmp, 'list', 'dashboards.json');
const own = path.join(tmp, 'apd', '.agents', 'dashboard');
const terrariumRoot = path.join(tmp, 'terrarium');
const terrarium = path.join(terrariumRoot, '.agents', 'dashboard');
mkdirSync(path.join(own, 'plans'), { recursive: true });
mkdirSync(path.join(terrarium, 'plans'), { recursive: true });
addDashboard({ projectDir: terrariumRoot, port: 4173, name: 'terrarium' }, { AGENT_PLANNER_REGISTRY: list });

const baseEnv: NodeJS.ProcessEnv = { ...process.env, AGENT_PLANNER_REGISTRY: list, CLAUDE_CODE_SESSION_ID: SESSION };
for (const name of ['AGENT_PLANNER_PLAN', 'DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_HOOK_STATE_DIR', 'DASHBOARD_REPO_ROOT']) delete baseEnv[name];
/** Runs a CLI as a session of the dashboard whose data folder is `data` (the own one by default). */
const run = (cli: string, args: string[], data = own) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', cli), ...args], { encoding: 'utf8', cwd: tmp, env: { ...baseEnv, AGENT_PLANNER_DATA: data } });
const ok = (result: ReturnType<typeof run>) => {
	assert.equal(result.status, 0, result.stderr);
	return result.stdout;
};

// terrarium's own session fills its board; the apd session (AGENT_PLANNER_DATA = own) then reads it with --dashboard terrarium.
ok(run('plans.ts', ['create', 'tplan', 'Terrarium plan', '--trace', 'new'], terrarium));
ok(run('plan.ts', ['--plan', 'tplan', 'task', 'add', '--id', 'grow', '--phase', 'One', '--title', 'Grow the moss', '--trace', 'new'], terrarium));
ok(run('pending.ts', ['--plan', 'tplan', 'add', 'review', 'Moss report', '--body', '## Summary\n\nThe moss grew.', '--trace', 'new'], terrarium));
ok(run('docs.ts', ['--plan', 'tplan', 'add', '--body', 'All about moss.', '--title', 'Moss notes', '--name', 'moss.md', '--trace', 'new'], terrarium));

describe('--dashboard <name> on the read commands', () => {
	test('reads the named dashboard\'s data folder instead of the session\'s own', () => {
		assert.match(ok(run('plans.ts', ['list'])), /No plans yet/, 'the own dashboard has no plan');
		assert.match(ok(run('plans.ts', ['list', '--dashboard', 'terrarium'])), /tplan {2}Terrarium plan/);
		assert.match(ok(run('plan.ts', ['--dashboard', 'terrarium', '--plan', 'tplan', 'status'])), /grow/);
		assert.match(ok(run('plan.ts', ['--plan', 'tplan', 'tasks', '--dashboard', 'terrarium'])), /Grow the moss/);
		assert.match(ok(run('plan.ts', ['--plan', 'tplan', 'show', 'grow', '--dashboard', 'terrarium'])), /"id": "grow"/);
		const spec = run('plan.ts', ['--plan', 'tplan', 'spec', 'grow', '--dashboard', 'terrarium']);
		assert.match(spec.stdout + spec.stderr, /task grow has no spec_file/, 'the task is found on terrarium');
		assert.match(ok(run('pending.ts', ['--plan', 'tplan', 'list', '--dashboard', 'terrarium'])), /Moss report/);
		assert.equal(ok(run('comments.ts', ['--plan', 'tplan', 'list', '--dashboard', 'terrarium'])).trim(), 'No open comments.');
		assert.match(ok(run('docs.ts', ['--plan', 'tplan', 'list', '--dashboard', 'terrarium'])), /Moss notes/);
		assert.match(ok(run('docs.ts', ['--plan', 'tplan', 'show', 'moss', '--dashboard', 'terrarium'])), /All about moss\./);
		assert.equal(run('plan.ts', ['--plan', 'tplan', 'status']).status, 2, 'without the flag the plan is unknown on the own dashboard');
	});

	test('a command that changes something is refused, and neither dashboard changes', () => {
		const before = readdirSync(path.join(terrarium, 'plans'));
		const refused = run('plans.ts', ['create', 'sneak', 'Sneak', '--trace', 'new', '--dashboard', 'terrarium']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /--dashboard goes with the read commands only \(plans\.ts list\): plans\.ts create changes something, so it runs on this session's own dashboard; drop --dashboard/);
		assert.deepEqual(readdirSync(path.join(terrarium, 'plans')), before);
		assert.equal(existsSync(path.join(own, 'plans', 'sneak')), false);
		const finish = run('plan.ts', ['--plan', 'tplan', 'finish', 'grow', 'done', '--trace', 'new', '--dashboard', 'terrarium']);
		assert.equal(finish.status, 2);
		assert.match(finish.stderr, /plan\.ts finish changes something/);
		assert.equal(run('pending.ts', ['--plan', 'tplan', 'add', 'review', 'X', '--body', '## Summary\n\nx', '--trace', 'new', '--dashboard', 'terrarium']).status, 2);
		assert.equal(run('docs.ts', ['--plan', 'tplan', 'add', '--body', 'x', '--trace', 'new', '--dashboard', 'terrarium']).status, 2);
	});

	test('an unknown name prints the known names', () => {
		const unknown = run('plans.ts', ['list', '--dashboard', 'nope']);
		assert.equal(unknown.status, 2);
		assert.match(unknown.stderr, /unknown dashboard "nope" \(dashboards: terrarium; dashboards\.ts list shows them\)/);
	});
});
