// The machine's list of dashboards through its commands: init.ts adds the repo (and moves it off a port another repo holds), dashboards.ts add,
// remove, prune and list, a linked worktree refused, a missing session or trace id refused, the shared-port warning, and the trace events.
// The list's own rules are unit tested in packages/core/test/dashboards/registry.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import type { DashboardEntry, SkippedDashboard } from '@agent-planner/core/types/dashboards.ts';
import type { TraceEvent } from '@agent-planner/core/types/trace.ts';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-list-cli-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SESSION = '33333333-aaaa-bbbb-cccc-000000000003';
let counter = 0;

/** A world: its own list file and a data folder of its own (where the dashboards.* events go). */
function world() {
	const root = path.join(tmp, `world-${(counter += 1)}`);
	const own = path.join(root, 'own', '.agents', 'dashboard');
	mkdirSync(path.join(own, 'plans'), { recursive: true });
	const list = path.join(root, 'list', 'dashboards.json');
	const env = { ...process.env, AGENT_PLANNER_REGISTRY: list, AGENT_PLANNER_DATA: own, CLAUDE_CODE_SESSION_ID: SESSION };
	const run = (cli: string, args: string[], extra: Record<string, string | undefined> = {}) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', cli), ...args], { encoding: 'utf8', cwd: root, env: { ...env, ...extra } });
	const repo = (name: string) => {
		const dir = path.join(root, name);
		mkdirSync(path.join(dir, '.agents', 'dashboard', 'plans'), { recursive: true });
		return dir;
	};
	const stored = () => parseJson<{ dashboards: DashboardEntry[] }>(readFileSync(list, 'utf8')).dashboards;
	const events = () => parseJsonLines<TraceEvent>(readFileSync(path.join(own, 'global', 'trace.jsonl'), 'utf8'));
	return { root, list, run, repo, stored, events };
}

describe('init.ts', () => {
	test('adds the repo to the list and names its URL on the machine server; no repo gets a port of its own', () => {
		const w = world();
		const first = path.join(w.root, 'first');
		const second = path.join(w.root, 'second');
		mkdirSync(first);
		mkdirSync(second);
		const one = w.run('init.ts', [first], { CLAUDE_CODE_SESSION_ID: undefined });
		assert.equal(one.status, 0, one.stderr);
		assert.match(one.stdout, /added first on the list of dashboards .*: the machine server serves it at http:\/\/127\.0\.0\.1:4173\/d\/first\//);
		assert.match(one.stdout, new RegExp(`"AGENT_PLANNER_REGISTRY": "${w.list.replaceAll('/', '\\/')}"`), 'a named list follows the project\'s sessions');
		const two = w.run('init.ts', [second, '--write-settings'], { CLAUDE_CODE_SESSION_ID: undefined });
		assert.equal(two.status, 0, two.stderr);
		assert.match(two.stdout, /\/d\/second\//);
		const settings = parseJson<{ env: Record<string, string> }>(readFileSync(path.join(second, '.claude', 'settings.local.json'), 'utf8'));
		assert.equal(settings.env.DASHBOARD_PORT, undefined, 'no port in the settings: the machine server serves it');
		assert.deepEqual(w.stored().map((entry) => `${entry.name}:${entry.port}`), ['first:4173', 'second:4173']);
		const again = w.run('init.ts', [second], { CLAUDE_CODE_SESSION_ID: undefined });
		assert.match(again.stdout, /kept second on the list/);
	});

	test('a linked worktree is set up but not added', () => {
		const w = world();
		const main = path.join(w.root, 'main');
		const linked = path.join(w.root, 'linked');
		const gitdir = path.join(main, '.git', 'worktrees', 'linked');
		mkdirSync(gitdir, { recursive: true });
		writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
		mkdirSync(linked);
		writeFileSync(path.join(linked, '.git'), `gitdir: ${gitdir}\n`);
		const result = w.run('init.ts', [linked]);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /not added to the list of dashboards: not added: the project is a linked git worktree/);
		const refused = w.run('dashboards.ts', ['add', linked, '--trace', 'new']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /linked git worktree/);
	});
});

describe('dashboards.ts', () => {
	test('add, list, remove and prune, each change traced in global/trace.jsonl', () => {
		const w = world();
		const alpha = w.repo('alpha');
		const beta = w.repo('beta');
		const added = w.run('dashboards.ts', ['add', alpha, '--trace', 'new']);
		assert.equal(added.status, 0, added.stderr);
		assert.match(added.stdout, /^added alpha {2}http:\/\/127\.0\.0\.1:4173\/d\/alpha\/ /);
		mkdirSync(path.join(beta, '.claude'));
		writeFileSync(path.join(beta, '.claude', 'settings.local.json'), JSON.stringify({ env: { DASHBOARD_PORT: '4302' } }));
		assert.match(w.run('dashboards.ts', ['add', beta, '--name', 'the-beta', '--trace', 'new']).stdout, /^added the-beta {2}http:\/\/127\.0\.0\.1:4173\/d\/the-beta\/ /, 'an old DASHBOARD_PORT in its settings is not a port of its own');
		const listed = w.run('dashboards.ts', ['list']);
		assert.match(listed.stdout, /^machine server: not running on port 4173$/m);
		assert.match(listed.stdout, /^alpha {2}http:\/\/127\.0\.0\.1:4173\/d\/alpha\/ {2}\| 0 to review/m);
		const json = parseJson<{ machine: { running: boolean; port: number }; dashboards: { name: string; url: string; toReview: number }[]; skipped: SkippedDashboard[] }>(w.run('dashboards.ts', ['list', '--json']).stdout);
		assert.deepEqual([json.machine.running, json.machine.port], [false, 4173]);
		assert.deepEqual(json.dashboards.map((row) => `${row.name}:${row.url}:${row.toReview}`), ['alpha:http://127.0.0.1:4173/d/alpha/:0', 'the-beta:http://127.0.0.1:4173/d/the-beta/:0']);
		assert.equal(w.run('dashboards.ts', ['remove', 'the-beta', '--trace', 'new']).status, 0);
		assert.equal(w.run('dashboards.ts', ['remove', 'the-beta', '--trace', 'new']).status, 1, 'no such entry any more');
		rmSync(alpha, { recursive: true, force: true });
		const pruned = w.run('dashboards.ts', ['prune', '--trace', 'new']);
		assert.match(pruned.stdout, /dropped alpha: the data folder is gone/);
		assert.deepEqual(w.stored(), []);
		assert.deepEqual(w.events().map((event) => `${event.action} ${event.target}`), ['dashboards.add dashboard:alpha', 'dashboards.add dashboard:the-beta', 'dashboards.remove dashboard:the-beta', 'dashboards.prune dashboards']);
		assert.ok(w.events().every((event) => event.session === SESSION && /^tr_/.test(event.trace)));
	});

	test('a change without a session id or a trace id is refused and writes nothing', () => {
		const w = world();
		const alpha = w.repo('alpha');
		const noTrace = w.run('dashboards.ts', ['add', alpha]);
		assert.equal(noTrace.status, 2);
		assert.match(noTrace.stderr, /missing trace id/);
		const noSession = w.run('dashboards.ts', ['add', alpha, '--trace', 'new'], { CLAUDE_CODE_SESSION_ID: undefined });
		assert.equal(noSession.status, 2);
		assert.match(noSession.stderr, /missing session id/);
		for (const verb of [['remove', 'alpha'], ['prune']]) assert.equal(w.run('dashboards.ts', [...verb, '--trace', 'new'], { CLAUDE_CODE_SESSION_ID: undefined }).status, 2, verb.join(' '));
		assert.equal(w.run('dashboards.ts', ['list']).status, 0, 'list reads only and needs neither');
		assert.match(w.run('dashboards.ts', ['list']).stdout, /No dashboards on the list yet/);
	});

	test('list notes an entry that still names a port of its own; a bad port is refused', () => {
		const w = world();
		assert.equal(w.run('dashboards.ts', ['add', w.repo('one'), '--port', '4400', '--trace', 'new']).status, 0);
		assert.match(w.run('dashboards.ts', ['list']).stderr, /note: one's entry still names port 4400, from before the machine server; it is served at http:\/\/127\.0\.0\.1:4173\/d\/one\//);
		const bad = w.run('dashboards.ts', ['add', w.repo('three'), '--port', '80', '--trace', 'new']);
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /--port must be a whole number from 1024/);
	});

	test('list reports the entries it skips and why', () => {
		const w = world();
		mkdirSync(path.dirname(w.list), { recursive: true });
		writeFileSync(w.list, JSON.stringify({ version: 1, dashboards: [{ name: 'evil', dataDir: '/etc', projectRoot: '/', port: 4000, addedAt: 'x' }] }));
		const listed = w.run('dashboards.ts', ['list']);
		assert.match(listed.stderr, /skipped entry 0 \(evil\): the data folder (is neither|path goes through a symlink)/);
	});
});
