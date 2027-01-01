// `context.ts session`, end to end: the status a session reads before saving, registering the library session (with its ids, its name and
// one session, one role), a live holder refusing another session, and releasing the role. Liveness here is the transcript's age: the test's
// CLAUDE_PROJECTS_DIR holds a fresh transcript for the live session. `session start` and `stop` run against the fake tmux.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { libraryPaths } from '@agent-planner/core/storage/library.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { libraryClaudeArgs, librarySessionFile, libraryTmuxSession, readLibrarySession, writeLibrarySession as writeLibrarySessionFile } from '../../apps/cli/src/addons/library/library-session.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scratch = mkdtempSync(path.join(tmpdir(), 'library-session-e2e-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const LIBRARIAN = '11111111-2222-3333-4444-555555555555';
const OTHER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
let folders = 0;

function freshDashboard() {
	const base = path.join(scratch, `data-${(folders += 1)}`);
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	const projectsDir = path.join(scratch, `projects-${folders}`);
	mkdirSync(path.join(projectsDir, 'repo'), { recursive: true });
	const run = (session: string, ...args: string[]) =>
		spawnSync(process.execPath, [path.join(repoRoot, 'apps', 'cli', 'context.ts'), ...args], {
			encoding: 'utf8',
			env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: session, CLAUDE_PROJECTS_DIR: projectsDir, CLAUDE_CONFIG_DIR: path.join(scratch, `config-${folders}`), DASHBOARD_LIBRARY_WORKER: 'off' },
		});
	/** A transcript written now: the session reads alive. */
	const liveTranscript = (session: string) => writeFileSync(path.join(projectsDir, 'repo', `${session}.jsonl`), '{}\n');
	return { base, run, liveTranscript, paths: libraryPaths(base) };
}

describe('context.ts session', () => {
	test('with none registered it says to search and save yourself, needs no ids and writes nothing', () => {
		const { run, paths } = freshDashboard();
		const result = run('', 'session');
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), 'no library session: search and save the library yourself (context.ts search, note, link, add)');
		assert.equal(existsSync(librarySessionFile(paths)), false);
	});

	test('register needs a session id, a trace id and a plain --name, and traces library.session.register', () => {
		const { base, run, liveTranscript, paths } = freshDashboard();
		assert.match(run(LIBRARIAN, 'session', 'register', '--name', 'lib-1').stderr, /missing trace id/);
		const noName = run(LIBRARIAN, 'session', 'register', '--trace', 'new');
		assert.equal(noName.status, 2);
		assert.match(noName.stderr, /--name <your ListAgents name>/);
		assert.equal(run(LIBRARIAN, 'session', 'register', '--name', 'two words', '--trace', 'new').status, 2);
		assert.equal(existsSync(librarySessionFile(paths)), false);

		const ok = run(LIBRARIAN, 'session', 'register', '--name', 'lib-1', '--trace', 'new');
		assert.equal(ok.status, 0, ok.stderr);
		assert.match(ok.stdout, /^registered: this session is the library session lib-1/m);
		const saved = defined(readLibrarySession(paths), 'the registration');
		assert.deepEqual([saved.sessionId, saved.name], [LIBRARIAN, 'lib-1']);
		const events = readTraceEvents(path.join(base, 'global')).filter((event) => event.action === 'library.session.register');
		assert.deepEqual(events.map((event) => [event.session, event.target]), [[LIBRARIAN, 'library:session']]);

		liveTranscript(LIBRARIAN);
		const status = run(OTHER, 'session');
		assert.equal(status.status, 0);
		assert.match(status.stdout, /^library session lib-1 \(session 11111111, alive, since /m);
		assert.match(status.stdout, /^reach it: SendMessage to "lib-1"/m);
	});

	test('a live holder refuses another session; a stale or unknown one is taken over', () => {
		const { run, liveTranscript, paths } = freshDashboard();
		assert.equal(run(LIBRARIAN, 'session', 'register', '--name', 'lib-1', '--trace', 'new').status, 0);
		liveTranscript(LIBRARIAN);
		const refused = run(OTHER, 'session', 'register', '--name', 'lib-2', '--trace', 'new');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /library session lib-1 \(11111111\) is alive: send it what you need with SendMessage to "lib-1"/);
		assert.equal(readLibrarySession(paths)?.sessionId, LIBRARIAN);
		assert.match(run(OTHER, 'session', 'release', '--trace', 'new').stderr, /only it releases the role/);

		const { run: runFresh, paths: freshPathsOf } = freshDashboard();
		assert.equal(runFresh(LIBRARIAN, 'session', 'register', '--name', 'lib-1', '--trace', 'new').status, 0);
		const taken = runFresh(OTHER, 'session', 'register', '--name', 'lib-2', '--trace', 'new');
		assert.equal(taken.status, 0, taken.stderr);
		assert.match(taken.stdout, /took the role over from lib-1 \(11111111, unknown\)/);
		assert.equal(readLibrarySession(freshPathsOf)?.name, 'lib-2');
	});

	test('a main session or a peer cannot also be the library session', () => {
		const { base, run, paths } = freshDashboard();
		writeTestRegistry(path.join(base, '.runtime'), { plans: {}, projects: { apd: { sessionId: LIBRARIAN, terminal: null, registeredAt: '2026-12-03T00:00:00Z' } }, workers: [] });
		const refused = run(LIBRARIAN, 'session', 'register', '--name', 'lib-1', '--trace', 'new');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /one session, one role: this session is the main session of project "apd"/);
		assert.equal(existsSync(librarySessionFile(paths)), false);
	});

	test('the holder releases the role, traced; then nothing is registered', () => {
		const { base, run, paths } = freshDashboard();
		assert.equal(run(LIBRARIAN, 'session', 'register', '--name', 'lib-1', '--trace', 'new').status, 0);
		const released = run(LIBRARIAN, 'session', 'release', '--trace', 'new');
		assert.equal(released.status, 0, released.stderr);
		assert.match(released.stdout, /^released: no library session now/m);
		assert.equal(readLibrarySession(paths), null);
		assert.deepEqual(readTraceEvents(path.join(base, 'global')).filter((event) => event.action === 'library.session.release').map((event) => event.session), [LIBRARIAN]);
		assert.match(run(LIBRARIAN, 'session', 'release', '--trace', 'new').stderr, /no library session is registered/);
	});

	test('an unknown subcommand is a usage error', () => {
		const { run } = freshDashboard();
		const result = run(LIBRARIAN, 'session', 'take');
		assert.equal(result.status, 2);
		assert.match(result.stderr, /context\.ts session \[register --name <your ListAgents name> \| release \| start \[--project <id>\] \| stop\]/);
	});
});

describe('context.ts session start and stop: the library session in a tmux session the dashboard owns', () => {
	type FakeTmuxSession = { cwd?: string; command: string[]; env: Record<string, string>; pane?: string };
	function withTmux(projects: readonly string[] = ['apd'], extraEnv: Record<string, string> = {}) {
		const base = path.join(scratch, `data-${(folders += 1)}`);
		createPlan(base, { id: 'alpha', title: 'Alpha' });
		for (const id of projects) createProject(base, { id, title: id.toUpperCase(), session: OTHER, trace: 'tr_test' });
		const tmuxDir = path.join(scratch, `tmux-${folders}`);
		mkdirSync(tmuxDir, { recursive: true });
		const log = path.join(tmuxDir, 'calls.log');
		const run = (...args: string[]) =>
			spawnSync(process.execPath, [path.join(repoRoot, 'apps', 'cli', 'context.ts'), ...args], {
				encoding: 'utf8',
				env: { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: OTHER, CLAUDE_PROJECTS_DIR: path.join(scratch, `projects-${folders}`), CLAUDE_CONFIG_DIR: path.join(scratch, `config-${folders}`), DASHBOARD_LIBRARY_WORKER: 'off', DASHBOARD_TMUX_BIN: path.join(repoRoot, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', FAKE_TMUX_DIR: tmuxDir, FAKE_LOG: log, ORCA_TERMINAL_HANDLE: 'term_starter', ...extraEnv },
			});
		const tmuxSessions = (): Record<string, FakeTmuxSession> => (existsSync(path.join(tmuxDir, 'sessions.json')) ? parseJson<Record<string, FakeTmuxSession>>(readFileSync(path.join(tmuxDir, 'sessions.json'), 'utf8')) : {});
		return { base, run, tmuxSessions, paths: libraryPaths(base) };
	}

	test('start runs claude in dashboard-library_<project>-<hash> in dontAsk mode with the allowlist and the short first prompt, and registers it with its pane', () => {
		const { base, run, tmuxSessions, paths } = withTmux();
		const name = libraryTmuxSession('apd', base);
		assert.match(name, /^dashboard-library_apd-[0-9a-f]{6}$/);
		const started = run('session', 'start', '--trace', 'new');
		assert.equal(started.status, 0, started.stderr);
		const saved = defined(readLibrarySession(paths), 'the registration');
		assert.equal(saved.tmux, name);
		assert.equal(saved.name, name);
		assert.match(saved.sessionId, /^[0-9a-f-]{36}$/);
		assert.match(started.stdout, new RegExp(`^started tmux session ${name}: library session ${saved.sessionId}`, 'm'));
		const made = defined(tmuxSessions()[name], 'the tmux session');
		assert.equal(saved.pane, made.pane, 'the pane recorded is the one tmux made');
		assert.match(defined(saved.pane, 'the pane'), /^%\d+$/);
		const cli = path.join(repoRoot, 'apps', 'cli', 'context.ts');
		const expected = libraryClaudeArgs(saved.sessionId, cli, []);
		assert.deepEqual(made.command.slice(0, expected.indexOf('--allowedTools') + 5), ['env', 'DASHBOARD_AGENT_DRIVEN=1', 'claude-x', ...expected.slice(0, expected.indexOf('--allowedTools') + 2)]);
		assert.ok(made.command.includes(`Read(/${realpathSync(base)}/**)`) && made.command.includes(`Grep(/${realpathSync(base)}/**)`), 'the data folder is readable');
		assert.ok(!made.command.some((arg) => arg === 'Read' || arg === 'Grep' || arg === 'Glob'), 'no unscoped read tool');
		assert.deepEqual(made.command.slice(made.command.indexOf('--disallowedTools')), expected.slice(expected.indexOf('--disallowedTools')));
		assert.ok(made.command.includes('dontAsk') && !made.command.some((arg) => /bypass|dangerously|--bare/.test(arg)));
		assert.deepEqual(made.env, {}, 'tmux gets the environment without the starter terminal identity (claude-env.ts)');
		const events = readTraceEvents(path.join(base, 'global')).filter((event) => event.action === 'library.session.start');
		assert.deepEqual(events.map((event) => [event.session, event.target, event.detail]), [[OTHER, 'library:session', name]]);

		const again = run('session', 'start', '--trace', 'new');
		assert.equal(again.status, 0, again.stderr);
		assert.match(again.stdout, new RegExp(`^already running: tmux session ${name}`, 'm'));
		assert.equal(readLibrarySession(paths)?.sessionId, saved.sessionId);

		const status = run('session');
		assert.match(status.stdout, new RegExp(`tmux session ${name}`));
	});

	test('stop ends the tmux session and clears the registration, traced', () => {
		const { base, run, tmuxSessions, paths } = withTmux();
		assert.equal(run('session', 'start', '--trace', 'new').status, 0);
		const stopped = run('session', 'stop', '--trace', 'new');
		assert.equal(stopped.status, 0, stopped.stderr);
		assert.match(stopped.stdout, /^stopped tmux session dashboard-library_apd-[0-9a-f]{6}/m);
		assert.deepEqual(Object.keys(tmuxSessions()), []);
		assert.equal(readLibrarySession(paths), null);
		assert.equal(readTraceEvents(path.join(base, 'global')).filter((event) => event.action === 'library.session.stop').length, 1);
		assert.match(run('session', 'stop', '--trace', 'new').stdout, /^not running: no library session the dashboard started/m);
	});

	test('a dashboard of several projects names one with --project; an unknown one is refused', () => {
		const { base, run, tmuxSessions } = withTmux(['apd', 'web']);
		const unnamed = run('session', 'start', '--trace', 'new');
		assert.equal(unnamed.status, 2);
		assert.match(unnamed.stderr, /--project <id>: this dashboard holds apd, web/);
		assert.equal(run('session', 'start', '--project', 'nope', '--trace', 'new').status, 2);
		const named = run('session', 'start', '--project', 'web', '--trace', 'new');
		assert.equal(named.status, 0, named.stderr);
		assert.deepEqual(Object.keys(tmuxSessions()), [libraryTmuxSession('web', base)]);
	});

	test('a live self-registered library session refuses start; stop leaves a self-registered one alone', () => {
		const { run, paths, tmuxSessions } = withTmux();
		const projectsDir = path.join(scratch, `projects-${folders}`, 'repo');
		mkdirSync(projectsDir, { recursive: true });
		writeFileSync(path.join(projectsDir, `${LIBRARIAN}.jsonl`), '{}\n');
		writeLibrarySessionFile(paths, { sessionId: LIBRARIAN, name: 'lib-1', registeredAt: '2026-12-03T00:00:00Z', trace: 'tr_x' });
		const refused = run('session', 'start', '--trace', 'new');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /library session lib-1 \(11111111\) is alive/);
		assert.deepEqual(Object.keys(tmuxSessions()), []);
		const stop = run('session', 'stop', '--trace', 'new');
		assert.equal(stop.status, 1);
		assert.match(stop.stderr, /lib-1 registered itself.*context\.ts session release/);
		assert.equal(readLibrarySession(paths)?.name, 'lib-1');
	});

	test('start and stop need a session id and a trace id', () => {
		const { run, tmuxSessions } = withTmux();
		assert.match(run('session', 'start').stderr, /missing trace id/);
		assert.deepEqual(Object.keys(tmuxSessions()), []);
	});
});
