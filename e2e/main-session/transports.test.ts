// Terminal transports: Orca first when the session came from Orca, a tmux pane (the dashboard's own, or the
// one a main session registered) otherwise or as the fallback, and `session.ts` owning that tmux session.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { defined } from '@agent-planner/test-support/values.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { DeliveryReply, ErrorReply, FakeCall, FakeTmuxSessions, ScreenReply } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-transports-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const SESSION = 'abcdef12-1111-2222-3333-444444444444';
const HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';

// An idle session's screen: nothing open, the input box empty (the fakes show the typed text in it).
const IDLE = ['⏺ Done.', '─'.repeat(40), '❯ ', '─'.repeat(40), '  ? for shortcuts'];

describe('server: a tmux-only main session, no Orca anywhere', async () => {
	const hooks = path.join(tmp, 'hooks');
	const projects = path.join(tmp, 'proj');
	const root = path.join(tmp, 'root');
	const fakeLog = path.join(tmp, 'calls.log');
	const transcript = path.join(projects, 'p1', `${SESSION}.jsonl`);
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;
	const post = (route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const calls = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')) : []);
	const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
	async function start(env: Record<string, string> = {}) {
		child?.kill();
		await sleep(250);
		rmSync(fakeLog, { force: true });
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_ORCA_BIN: path.join(tmp, 'no-such-orca'), DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_TMUX_DIR: tmp, FAKE_TRANSCRIPT: transcript, ...env },
			stdio: 'ignore',
		});
		await waitForServer(origin);
	}
	beforeAll(async () => {
		for (const dir of [path.join(root, 'pending'), path.join(root, 'pickup'), path.join(root, 'done'), hooks, path.join(projects, 'p1'), path.join(tmp, 'base')]) mkdirSync(dir, { recursive: true });
		writeFileSync(transcript, '{}\n');
		writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, tmux: { target: '%7', socket: '/tmp/tmux-501/default' } } }, workers: [] });
		await start();
	});
	afterAll(() => child?.kill());

	test('chat send, keys and screen go through tmux and say so; the nonce is proved from the transcript', async () => {
		const sent = await jsonBody<DeliveryReply>(await post('/api/chat/send', { plan: 'tera', text: 'hello via tmux' }));
		assert.deepEqual([sent.submitted, sent.via, sent.verifiedBy], [true, 'tmux', 'transcript']);
		assert.deepEqual(calls().filter((c) => c[3] === 'send-keys' || c[1] === 'send-keys').map((c) => c.slice(-2)), [['--', 'hello via tmux'], ['%7', 'Enter']]);
		assert.ok(calls().every((c) => c[0] === 'tmux'), 'Orca was never asked');
		assert.equal((await post('/api/chat/key', { plan: 'tera', key: 'interrupt' })).status, 200);
		assert.deepEqual(calls()?.at(-1)?.slice(-2), ['%7', 'C-c']);
	});

	test('an Enter that does not land is repeated, then the tmux screen explains', async () => {
		await start({ FAKE_TMUX_MODE: 'never', FAKE_ECHO_BOX: '1', FAKE_SCREEN: JSON.stringify(IDLE) });
		const sent = await jsonBody<DeliveryReply>(await post('/api/chat/send', { plan: 'tera', text: 'are you there' }));
		assert.deepEqual([sent.submitted, sent.state, sent.verifiedBy, sent.enterRepeated, sent.via], [false, 'stuck-in-input', 'terminal', true, 'tmux']);
		const screen = await jsonBody<ScreenReply>(await fetch(`${origin}/api/chat/screen?plan=tera`));
		assert.ok(screen.lines?.some((line) => line.includes('are you there')));
	});

	test('a pane that is gone gives a way back, nothing is typed', async () => {
		await start({ FAKE_TMUX_PANES: '%99' });
		const res = await post('/api/chat/send', { plan: 'tera', text: 'hi' });
		assert.equal(res.status, 409);
		assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /tmux pane %7 is not running/);
		assert.ok(!calls().some((c) => c.includes('send-keys')));
	});

	test('both registered, Orca missing: tmux takes over; Orca working: Orca is used', async () => {
		writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, terminal: HANDLE, tmux: { target: '%7' } } }, workers: [] });
		await start();
		const viaTmux = await jsonBody<DeliveryReply>(await post('/api/chat/send', { plan: 'tera', text: 'fallback' }));
		assert.equal(viaTmux.via, 'tmux');
		await start({ DASHBOARD_ORCA_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts'), FAKE_HANDLE: HANDLE });
		const viaOrca = await jsonBody<DeliveryReply>(await post('/api/chat/send', { plan: 'tera', text: 'first choice' }));
		assert.equal(viaOrca.via, 'orca');
	});

	test('an idle session (no transcript change for 15 minutes) whose claude still holds its id gets the send; unheld or displaced it is refused', async () => {
		const config = path.join(tmp, 'idle-claude-config');
		mkdirSync(path.join(config, 'sessions'), { recursive: true });
		const idle = () => utimesSync(transcript, new Date(Date.now() - 20 * 60 * 1000), new Date(Date.now() - 20 * 60 * 1000));
		writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, tmux: { target: '%7', socket: '/tmp/tmux-501/default' } } }, workers: [] });
		idle();
		await start({ CLAUDE_CONFIG_DIR: config });
		const unheld = await post('/api/chat/send', { plan: 'tera', text: 'nobody home' });
		assert.equal(unheld.status, 409);
		assert.match((await jsonBody<ErrorReply>(unheld)).error ?? '', /not alive/);
		const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', '--resume', SESSION], { stdio: 'ignore' });
		try {
			const pid = defined(holder.pid, 'the stand-in claude');
			writeFileSync(path.join(config, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: SESSION, entrypoint: 'cli' }));
			const sent = await waitFor(async () => {
				const res = await post('/api/chat/send', { plan: 'tera', text: 'still waiting for you' });
				return res.status === 200 ? jsonBody<DeliveryReply>(res) : null;
			}, 'the send to the idle session that still runs');
			assert.deepEqual([sent.submitted, sent.via], [true, 'tmux']);
			writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, tmux: { target: '%7', socket: '/tmp/tmux-501/default' }, displacedBy: 'fedcba98-1111-2222-3333-444444444444', displacedAt: new Date().toISOString() } }, workers: [] });
			idle();
			const displaced = await post('/api/chat/send', { plan: 'tera', text: 'not here any more' });
			assert.equal(displaced.status, 409, 'a displaced registration still reads stale');
		} finally {
			holder.kill();
		}
	});
});

describe('server: a herdr-only main session', async () => {
	const hooks = path.join(tmp, 'h-hooks');
	const projects = path.join(tmp, 'h-proj');
	const root = path.join(tmp, 'h-root');
	const fakeLog = path.join(tmp, 'h-calls.log');
	const transcript = path.join(projects, 'p1', `${SESSION}.jsonl`);
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;
	const post = (route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const calls = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')) : []);
	const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
	async function start(env: Record<string, string> = {}) {
		child?.kill();
		await sleep(250);
		rmSync(fakeLog, { force: true });
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_DB_PATH: path.join(tmp, 'h.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'hc.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'h-base'), DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_ORCA_BIN: path.join(tmp, 'no-orca'), DASHBOARD_TMUX_BIN: path.join(tmp, 'no-tmux'), DASHBOARD_HERDR_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-herdr.ts'), FAKE_SCREEN: JSON.stringify(IDLE), DASHBOARD_CONFIRM_MS: '600', FAKE_LOG: fakeLog, FAKE_TRANSCRIPT: transcript, ...env }, stdio: 'ignore' });
		await waitForServer(origin);
	}
	beforeAll(async () => {
		for (const dir of [path.join(root, 'pending'), path.join(root, 'pickup'), path.join(root, 'done'), hooks, path.join(projects, 'p1'), path.join(tmp, 'h-base')]) mkdirSync(dir, { recursive: true });
		writeFileSync(transcript, '{}\n');
		writeTestRegistry(hooks, { plans: { tera: { sessionId: SESSION, herdr: { pane: 'w7:p8' } } }, workers: [] });
		await start();
	});
	afterAll(() => child?.kill());
	test('send, keys and screen go through herdr (no orca, no tmux), say so, and a missing pane gives a reason', async () => {
		const sent = await jsonBody<DeliveryReply>(await post('/api/chat/send', { plan: 'tera', text: 'hello via herdr' }));
		assert.deepEqual([sent.submitted, sent.via, sent.verifiedBy], [true, 'herdr', 'transcript']);
		assert.deepEqual(calls().filter((c) => c[2] === 'send-text' || c[2] === 'send-keys').map((c) => c.slice(2)), [['send-text', 'w7:p8', 'hello via herdr'], ['send-keys', 'w7:p8', 'enter']]);
		assert.equal((await post('/api/chat/key', { plan: 'tera', key: 'interrupt' })).status, 200);
		assert.deepEqual(calls()?.at(-1)?.slice(1), ['pane', 'send-keys', 'w7:p8', 'ctrl+c'].slice(0, 1).concat(['send-keys', 'w7:p8', 'ctrl+c']));
		await start({ FAKE_HERDR_MODE: 'never', FAKE_ECHO_BOX: '1', FAKE_SCREEN: JSON.stringify(IDLE), FAKE_HERDR_PLAIN: '1' });
		const stuck = await jsonBody<DeliveryReply>(await post('/api/chat/send', { plan: 'tera', text: 'are you there' }));
		assert.deepEqual([stuck.state, stuck.verifiedBy, stuck.via, stuck.enterRepeated], ['stuck-in-input', 'terminal', 'herdr', true]);
		await start({ FAKE_HERDR_PANES: 'w9:p9' });
		const res = await post('/api/chat/send', { plan: 'tera', text: 'hi' });
		assert.equal(res.status, 409);
		assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /herdr pane w7:p8 is not available/);
	});
});

describe('session.ts owns a tmux session', () => {
	const hooks = path.join(tmp, 'sess-hooks');
	const tdir = path.join(tmp, 'sess-tmux');
	const projects = path.join(tmp, 'sess-proj');
	mkdirSync(hooks, { recursive: true });
	mkdirSync(tdir, { recursive: true });
	mkdirSync(projects, { recursive: true });
	const env = { ...process.env, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: projects, DASHBOARD_TMUX_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-tmux.ts'), DASHBOARD_CLAUDE_BIN: 'claude-x', DASHBOARD_REPO_ROOT: tmp, FAKE_TMUX_DIR: tdir, FAKE_LOG: path.join(tmp, 'sess.log') };
	const session = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/session.ts'), ...args], { encoding: 'utf8', env });
	const tmuxState = () => parseJson<FakeTmuxSessions>(readFileSync(path.join(tdir, 'sessions.json'), 'utf8'));
	let firstId: string | undefined;

	test('start creates "dashboard-tera" running claude with a fixed session id and registers it', () => {
		const started = session('start', '--', '--model', 'sonnet');
		assert.equal(started.status, 0, started.stderr);
		assert.match(started.stdout, /started tmux session dashboard-tera/);
		const created = defined(tmuxState()['dashboard-tera'], 'the dashboard-tera tmux session');
		assert.equal(created.cwd, tmp);
		assert.deepEqual(created.command.slice(0, 2), ['claude-x', '--session-id']);
		assert.deepEqual(created.command.slice(3), ['--model', 'sonnet']);
		firstId = created.command[2];
		const entry = defined(readRegistry(hooks).plans.tera, 'entry');
		assert.deepEqual([entry.sessionId, entry.tmux], [firstId, { target: 'dashboard-tera' }]);
		assert.match(session('start').stdout, /already running/, 'a second start does not create another');
		assert.equal(parseJson<{ running: boolean }>(session('status').stdout).running, true);
	});

	test('stop keeps the registration; start --resume brings the same conversation back; restart does both', () => {
		assert.match(session('stop').stdout, /stopped tmux session dashboard-tera/);
		assert.equal(parseJson<{ running: boolean }>(session('status').stdout).running, false);
		assert.equal(readRegistry(hooks)?.plans.tera?.sessionId, firstId);
		assert.equal(session('start', '--resume').status, 0);
		assert.deepEqual(tmuxState()['dashboard-tera']?.command.slice(0, 3), ['claude-x', '--resume', firstId]);
		assert.equal(session('restart').status, 0);
		assert.deepEqual(tmuxState()['dashboard-tera']?.command.slice(0, 3), ['claude-x', '--resume', firstId]);
	});

	test('it will not take over a plan whose main session is alive elsewhere (without --force), and starts nothing', () => {
		session('stop');
		const other = 'fedcba98-1111-2222-3333-444444444444';
		mkdirSync(path.join(projects, 'p1'), { recursive: true });
		writeFileSync(path.join(projects, 'p1', `${other}.jsonl`), '{}\n');
		writeTestRegistry(hooks, { plans: { tera: { sessionId: other, terminal: HANDLE } }, workers: [] });
		const refused = session('start');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /live main session/);
		assert.ok(!('dashboard-tera' in tmuxState()));
		assert.equal(session('start', '--force').status, 0);
		assert.notEqual(readRegistry(hooks)?.plans.tera?.sessionId, other);
	});

	test('tmux and claude get no Orca, herdr or parent tmux variables; ones a running tmux server holds are unset for claude', () => {
		writeTestRegistry(hooks, { plans: {}, workers: [] });
		session('stop');
		const starter = { ORCA_TERMINAL_HANDLE: 'term_b8b4a7d6', ORCA_AGENT_PANE: 'tab1:leaf1', ORCA_AGENT_LAUNCH: '1', ORCA_AGENT_HOOK_TOKEN: 'secret', HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p2', TMUX: '/tmp/tmux-501/default,1,0', TMUX_PANE: '%9', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'parent' };
		const started = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/session.ts'), 'start'], { encoding: 'utf8', env: { ...env, ...starter } });
		assert.equal(started.status, 0, started.stderr);
		const created = defined(tmuxState()['dashboard-tera'], 'the dashboard-tera tmux session');
		assert.deepEqual(created.env, {}, 'none of the starter\'s terminal identity reaches tmux');
		assert.equal(created.command[0], 'claude-x', 'a tmux server that was not running holds nothing to unset');
		session('stop');
		writeTestRegistry(hooks, { plans: {}, workers: [] });
		const global = 'ORCA_AGENT_PANE=tab1:leaf1\nHERDR_PANE_ID=w1:p2\nTMUX_PANE=%1\nPATH=/usr/bin\n-ORCA_GONE';
		assert.equal(spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/session.ts'), 'start'], { encoding: 'utf8', env: { ...env, ...starter, FAKE_TMUX_GLOBAL_ENV: global } }).status, 0);
		assert.deepEqual(tmuxState()['dashboard-tera']?.command.slice(0, 6), ['env', '-u', 'ORCA_AGENT_PANE', '-u', 'HERDR_PANE_ID', 'claude-x']);
		session('stop');
	});

	test('start --resume is refused while a process still holds the session id, says where it runs, and starts nothing', async () => {
		const held = 'cbf4a979-1111-2222-3333-444444444444';
		const config = path.join(tmp, 'sess-claude-config');
		mkdirSync(path.join(config, 'sessions'), { recursive: true });
		writeTestRegistry(hooks, { plans: { tera: { sessionId: held, terminal: null, tmux: { target: 'dashboard-tera' } } }, workers: [] });
		// A stand-in for the claude that already runs the conversation: its command line names the id, as `claude --resume <id>` does.
		const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', '--resume', held], { stdio: 'ignore' });
		try {
			const pid = defined(holder.pid, 'the stand-in claude');
			writeFileSync(path.join(config, 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: held, entrypoint: 'cli', cwd: '/Users/u/terrarium' }));
			const resume = () => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/session.ts'), 'start', '--resume'], { encoding: 'utf8', env: { ...env, CLAUDE_CONFIG_DIR: config } });
			const refused = await waitFor(() => {
				const result = resume();
				return result.status === 1 ? result : null;
			}, 'the stand-in claude has started');
			assert.match(refused.stderr, new RegExp(`a process still holds the session id ${held} \\(pid ${pid}.*in /Users/u/terrarium, registered in tmux session dashboard-tera\\)`));
			assert.ok(!('dashboard-tera' in tmuxState()), 'nothing started');
			assert.equal(readRegistry(hooks).plans.tera?.sessionId, held, 'the registration is unchanged');
		} finally {
			holder.kill();
		}
		await waitFor(() => holder.exitCode !== null || holder.signalCode !== null, 'the stand-in has exited');
		assert.equal(spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/session.ts'), 'start', '--resume'], { encoding: 'utf8', env: { ...env, CLAUDE_CONFIG_DIR: config } }).status, 0, 'once it has ended the resume starts');
		session('stop');
	});

	test('without tmux it says what to do; resume with nothing registered is refused; bad usage is 2', () => {
		const noTmux = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/session.ts'), 'start'], { encoding: 'utf8', env: { ...env, DASHBOARD_TMUX_BIN: path.join(tmp, 'nope') } });
		assert.equal(noTmux.status, 2);
		assert.match(noTmux.stderr, /tmux was not found.*Orca/);
		writeTestRegistry(hooks, { plans: {}, workers: [] });
		session('stop');
		assert.match(session('start', '--resume').stderr, /nothing to resume/);
		assert.equal(session('frobnicate').status, 2);
	});
});
