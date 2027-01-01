// The chat engine's contract tests: the chat host (apps/server/src/addons/chat-engine/chat-host/host.ts) driven through the real pinned Agent SDK against the fake
// `claude` (packages/test-support/fake-claude-cli.mjs, through DASHBOARD_CLAUDE_BIN): start and resume, the child's command line and environment,
// streaming rows, delivery, interrupt and stop, the guard hook, the stops it makes itself (SIGTERM, crash, takeover, plan removed), the
// registry's hostPid, and the refusals that come after the SDK loads. Every world has its own data folder, runtime folder and Claude config folder.
// The SDK is optional, so only `bun run test:chat-engine` runs this file (the name keeps `bun test` from finding it); the startup checks that need
// no SDK are in chat-host.test.ts beside it.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { agentSdkInstallCommand, agentSdkPin, clearStaleChatHosts, installedAgentSdk } from '@agent-planner/core/integrations/daemon.ts';
import { processRunning, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { ChatHostConnection, ChatHostPool, startChatHost, type ChatHostStarted, type ChatHostUpdate } from '../../apps/server/src/addons/chat-engine/chat-host/client.ts';
import { chatHostPaths, readChatHostRecord, type ChatHostStatus } from '../../apps/server/src/addons/chat-engine/chat-host/protocol.ts';
import type { ChatRow } from '../../apps/server/src/types.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined, failed, succeeded } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE_CLAUDE = path.join(dashboardDir, 'packages', 'test-support', 'fake-claude-cli.mjs');
const tmp = mkdtempSync(path.join(tmpdir(), 'chat-host-'));
const worlds: World[] = [];
const helpers: ChildProcess[] = [];
afterAll(() => {
	for (const w of worlds) {
		for (const owner of [...PLANS.map((id) => ({ kind: 'plan' as const, id })), { kind: 'project' as const, id: 'apd' }]) {
			const pid = readChatHostRecord(w.state, owner)?.pid;
			if (pid && processRunning(pid)) process.kill(pid, 'SIGKILL');
		}
		for (const pid of childPids(w)) if (processRunning(pid)) process.kill(pid, 'SIGKILL');
	}
	for (const helper of helpers) helper.kill('SIGKILL');
	rmSync(tmp, { recursive: true, force: true });
});

const PLANS = ['alpha', 'beta', 'gamma', 'delta', 'sub'];

/** What the fake logs, one object per line (see the top of fake-claude-cli.mjs). */
type FakeLogEntry = { start?: { argv: string[]; cwd: string; pid: number; envNames: string[]; headless: string | null; emitsState: string | null }; control?: string; hook?: { tool: string; decision: string; reason: string | null }; turn?: { text: string }; exit?: number };

type World = { dir: string; data: string; state: string; config: string; project: string; port: number; env: NodeJS.ProcessEnv };

async function world(name: string): Promise<World> {
	const dir = mkdtempSync(path.join(tmp, `${name}-`));
	const w: World = { dir, data: path.join(dir, 'data'), state: path.join(dir, 'rt'), config: path.join(dir, 'claude'), project: path.join(dir, 'project'), port: await freePort(), env: {} };
	for (const plan of PLANS) {
		const planDir = path.join(w.data, 'plans', plan);
		mkdirSync(planDir, { recursive: true });
		writeFileSync(path.join(planDir, 'state.json'), '{"meta":{},"tasks":[],"findings":[],"log":[]}\n');
		writeFileSync(path.join(planDir, 'plan-meta.json'), JSON.stringify(plan === 'sub' ? { title: 'Sub', status: 'active', kind: 'subplan', parent: 'alpha', parentTask: '1' } : { title: plan, status: 'active' }));
	}
	for (const folder of [w.state, w.config, w.project]) mkdirSync(folder, { recursive: true });
	// The host gets the server's whole environment; the leaks below prove `claude` gets only the allowlist.
	w.env = { ...process.env, AGENT_PLANNER_DATA: w.data, DASHBOARD_HOOK_STATE_DIR: w.state, AGENT_PLANNER_PROJECT: w.project, CLAUDE_CONFIG_DIR: w.config, CLAUDE_PROJECTS_DIR: path.join(w.config, 'projects'), DASHBOARD_CLAUDE_BIN: FAKE_CLAUDE, DASHBOARD_HEADLESS: 'on', DASHBOARD_PORT: String(w.port), ORCA_TERMINAL_HANDLE: 'term_leak', TMUX: '/tmp/tmux-leak,1,0', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'leak' };
	worlds.push(w);
	return w;
}

const fakeLog = (w: World): FakeLogEntry[] => (existsSync(path.join(w.config, 'fake-claude.log')) ? parseJsonLines<FakeLogEntry>(readFileSync(path.join(w.config, 'fake-claude.log'), 'utf8')) : []);
const childPids = (w: World): number[] => fakeLog(w).flatMap((entry) => (entry.start ? [entry.start.pid] : []));
const hostEntry = (w: World, plan = 'alpha') => readRegistry(w.state).plans[plan];

async function start(w: World, options: { plan?: string; project?: string; sessionId?: string; mode?: 'new' | 'resume'; env?: NodeJS.ProcessEnv; permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'auto'; model?: string } = {}): Promise<ChatHostStarted> {
	const owner = options.project ? { kind: 'project' as const, id: options.project } : { kind: 'plan' as const, id: options.plan ?? 'alpha' };
	return startChatHost({ stateDir: w.state, owner, sessionId: options.sessionId ?? crypto.randomUUID(), mode: options.mode ?? 'new', env: options.env ?? w.env, ...(options.permissionMode && { permissionMode: options.permissionMode }), ...(options.model && { model: options.model }), readyMs: 15000 });
}

/** Collects every update of a connection, to wait on. */
function watchUpdates(connection: ChatHostConnection): ChatHostUpdate[] {
	const updates: ChatHostUpdate[] = [];
	connection.onUpdate((update) => updates.push(update));
	return updates;
}
const statesSeen = (updates: ChatHostUpdate[]) => updates.flatMap((update) => (update.type === 'status' ? [update.status.state] : []));
const rowsSeen = (updates: ChatHostUpdate[]): ChatRow[] => updates.flatMap((update) => (update.type === 'rows' ? update.rows : []));
const textOf = (row: ChatRow | undefined) => (row && 'text' in row ? row.text : undefined);
const endedStatus = (connection: ChatHostConnection): Promise<ChatHostStatus> => waitFor(() => (connection.isClosed && connection.status && ['stopped', 'taken-over', 'crashed'].includes(connection.status.state) ? connection.status : null), 'the host to end');

test('the pinned Agent SDK is installed (every case below drives it)', () => {
	assert.equal(installedAgentSdk()?.version, defined(agentSdkPin(), 'the pin in apps/server/package.json'), `install it with: ${agentSdkInstallCommand()}`);
});

describe('start and stream', () => {
	test('a new session: registered as a chat session with the host pid, the socket owner-only, `claude` spawned with the planned options and only the allowlisted environment', async () => {
		const w = await world('start');
		const sessionId = crypto.randomUUID();
		const { connection, status } = succeeded(await start(w, { sessionId }));
		assert.equal(status.state, 'idle');
		assert.equal(status.sessionId, sessionId);
		assert.deepEqual(status.account, { apiProvider: 'firstParty', subscriptionType: 'Claude Team' }, 'never the email or the organization');
		assert.deepEqual(status.models.map((model) => [model.value, model.supportsAutoMode]), [['default', true], ['fake-sonnet', true], ['fake-haiku', false]]);
		assert.equal(status.autoAvailable, true);
		assert.ok(status.commands.some((command) => command.name === 'agent-planner'));
		assert.equal(status.claudeVersion, '2.1.328');
		const entry = defined(hostEntry(w), 'the registry entry');
		assert.equal(entry.sessionId, sessionId);
		assert.equal(entry.engine, 'chat');
		assert.equal(entry.hostPid, status.pid);
		const paths = chatHostPaths(w.state, 'plan:alpha');
		assert.equal(statSync(paths.socket).mode & 0o777, 0o600);
		assert.deepEqual({ ...readChatHostRecord(w.state, { kind: 'plan', id: 'alpha' }), updatedAt: '' }, { pid: status.pid, owner: 'plan:alpha', sessionId, epoch: status.epoch, mode: 'default', model: null, state: 'idle', updatedAt: '' });

		const launched = defined(fakeLog(w).find((entry) => entry.start)?.start, 'the child start');
		for (const arg of ['--input-format', '--include-partial-messages', '--replay-user-messages', '--setting-sources=user,project,local', '--permission-mode=default', `--session-id=${sessionId}`]) assert.ok(launched.argv.includes(arg), `${arg} in ${launched.argv.join(' ')}`);
		assert.ok(!launched.argv.some((arg) => arg.includes('bypassPermissions') || arg.includes('dangerously')));
		// The sandbox reaches the claude the SDK starts, in its flag settings: always on, never left, the chat hosts folder and the network view's files closed.
		const settingsArg = launched.argv.find((arg) => arg.startsWith('--settings=')) ?? launched.argv[launched.argv.indexOf('--settings') + 1] ?? '';
		const sandbox = (JSON.parse(settingsArg.replace(/^--settings=/, '') || '{}') as { sandbox?: Record<string, unknown> }).sandbox;
		assert.ok(sandbox, `a --settings sandbox block in ${launched.argv.join(' ')}`);
		assert.equal(sandbox.enabled, true);
		assert.equal(sandbox.allowUnsandboxedCommands, false);
		assert.equal(sandbox.autoAllowBashIfSandboxed, false);
		// The chat hosts folder, then the network view's setting and token (neither read nor written: sandbox.ts, chatSandbox).
		const denyWrite = (sandbox.filesystem as { denyWrite?: string[] }).denyWrite ?? [];
		assert.deepEqual([denyWrite[0], ...denyWrite.slice(1).map((file) => path.basename(file))], [paths.dir, 'network-view.json', 'network-view.token']);
		assert.equal(launched.cwd, realpathSync(w.project), 'the project root, never a request path');
		assert.equal(launched.headless, '1');
		assert.equal(launched.emitsState, '1');
		for (const name of launched.envNames) assert.ok(!/^(ORCA_|TMUX|HERDR_|CLAUDECODE$|CLAUDE_CODE_SESSION_ID$|DASHBOARD_(?!HEADLESS_SESSION$|AGENT_DRIVEN$))/.test(name), `${name} reached the child`);
		assert.ok(launched.envNames.includes('DASHBOARD_AGENT_DRIVEN'), 'marked agent-driven: the hook records no prompt of it as the user\'s words');
		assert.ok(launched.envNames.includes('CLAUDE_CONFIG_DIR'));
		connection.close();
		assert.ok(processRunning(status.pid), 'the host outlives the connection (a dashboard restart)');
		const again = defined(await ChatHostConnection.connect(w.state, { kind: 'plan', id: 'alpha' }), 'a new connection');
		assert.ok(await again.stop());
	});

	test('a message is delivered (claude replayed it), streams as drafts, and the transcript\'s final row replaces the draft', async () => {
		const w = await world('stream');
		const { connection } = succeeded(await start(w));
		const updates = watchUpdates(connection);
		const message = 'hello there, this is a long enough message that the echoed reply streams as more than one draft';
		const delivery = await connection.deliver(message);
		assert.equal(delivery.state, 'delivered');
		const final = await waitFor(() => rowsSeen(updates).find((row) => row.kind === 'text' && row.role === 'assistant' && !row.id.startsWith('draft:')), 'the final reply row');
		assert.equal(textOf(final), `echo: ${message}`);
		const drafts = rowsSeen(updates).filter((row) => row.id.startsWith('draft:'));
		assert.ok(drafts.length >= 1, 'the reply streamed as drafts first');
		assert.equal(final.replaces, defined(drafts[0], 'a draft').id);
		assert.ok(statesSeen(updates).includes('working'));
		await waitFor(() => connection.status?.state === 'idle', 'idle after the turn');
		const ids = connection.mirror.rows().map((row) => row.id);
		assert.ok(!ids.some((id) => id.startsWith('draft:')), 'the mirror dropped the draft');
		assert.ok(connection.mirror.rows().some((row) => row.kind === 'text' && row.role === 'user' && row.text === message), 'the user row from the transcript');
		assert.ok((connection.status?.costUsd ?? 0) > 0);
		await connection.stop();
	});

	test('a tool call aimed at the dashboard port is denied by the guard hook; a harmless one is not', async () => {
		const w = await world('guard');
		const { connection } = succeeded(await start(w));
		await connection.deliver(`tool Bash {"command":"curl -X POST http://127.0.0.1:${w.port}/api/chat/send"}`);
		await connection.deliver('tool Bash {"command":"ls"}');
		const hooks = await waitFor(() => {
			const seen = fakeLog(w).flatMap((entry) => (entry.hook ? [entry.hook] : []));
			return seen.length === 2 ? seen : null;
		}, 'both hook calls');
		assert.deepEqual(hooks, [
			{ tool: 'Bash', decision: 'deny', reason: `the chat session may not call the dashboard that drives it (port ${w.port})` },
			{ tool: 'Bash', decision: 'none', reason: null },
		]);
		const tools = await waitFor(() => {
			const rows = connection.mirror.rows().filter((row) => row.kind === 'tool' && row.done);
			return rows.length === 2 ? rows : null;
		}, 'both tool rows done');
		assert.deepEqual(tools.map((row) => row.kind === 'tool' && row.isError), [true, false]);
		await connection.stop();
	});

	test('interrupt cuts the streaming reply: its draft closes as interrupted, the next turn works, and a stop right after an interrupt is clean', async () => {
		const w = await world('interrupt');
		const { connection, status } = succeeded(await start(w));
		const updates = watchUpdates(connection);
		const slow = connection.deliver(`slow ${'word '.repeat(60)}`);
		await waitFor(() => rowsSeen(updates).some((row) => row.id.startsWith('draft:')), 'a draft on the page');
		assert.equal((await connection.interrupt()).ok, true);
		assert.equal((await slow).state, 'delivered');
		const closed = await waitFor(() => connection.mirror.rows().find((row) => row.id.startsWith('draft:') && row.kind === 'status'), 'the draft closed');
		assert.equal(closed.kind === 'status' && closed.status, 'interrupted');
		assert.match(textOf(closed) ?? '', /^echo: word/);
		assert.ok(connection.mirror.rows().some((row) => row.kind === 'status' && row.status === 'interrupted' && row.text === 'Request interrupted by user'));
		await waitFor(() => connection.status?.state === 'idle', 'idle after the interrupt');
		await connection.deliver('slow again');
		await waitFor(() => connection.status?.state === 'working', 'the next turn runs');
		await connection.interrupt();
		await waitFor(() => connection.status?.state === 'idle', 'idle again');
		assert.ok(await connection.stop(), 'the host went');
		assert.equal(fakeLog(w).find((entry) => entry.exit !== undefined)?.exit, 1, 'claude exited 1 after the interrupted turn');
		const record = defined(readChatHostRecord(w.state, { kind: 'plan', id: 'alpha' }), 'the record');
		assert.deepEqual([record.state, record.pid, record.reason], ['stopped', null, undefined], 'a clean stop, not crashed');
		assert.equal(hostEntry(w)?.hostPid, undefined, 'the pid is cleared');
		assert.equal(hostEntry(w)?.engine, 'chat', 'the session stays the plan\'s main session, parked');
		assert.ok(!existsSync(chatHostPaths(w.state, 'plan:alpha').socket));
		await waitFor(() => !processRunning(status.pid), 'the host process gone');
	});

	test('a message sent while a turn runs is queued, then taken', async () => {
		const w = await world('queue');
		const { connection } = succeeded(await start(w));
		void connection.deliver(`slow ${'busy '.repeat(20)}`);
		await waitFor(() => connection.status?.state === 'working', 'the slow turn');
		const queued = await connection.deliver('after the slow one', 100);
		assert.equal(queued.state, 'queued');
		await waitFor(() => connection.mirror.rows().some((row) => textOf(row) === 'echo: after the slow one'), 'the queued message answered', { attempts: 100 });
		await connection.stop();
	});

	test('mode and model: auto only on a model that supports it, the record keeps both, and a resume starts with them and history', async () => {
		const w = await world('modes');
		const sessionId = crypto.randomUUID();
		const { connection } = succeeded(await start(w, { sessionId }));
		await connection.deliver('remember this line');
		await waitFor(() => connection.mirror.rows().some((row) => textOf(row) === 'echo: remember this line'), 'the first reply');
		assert.equal((await connection.setModel('fake-haiku')).ok, true);
		assert.match(failed(await connection.setMode('auto')).error, /auto mode is not available/);
		assert.match(failed(await connection.setModel('opus-of-my-dreams')).error, /not one of the models/);
		assert.equal((await connection.setModel('fake-sonnet')).ok, true);
		assert.equal((await connection.setMode('auto')).ok, true);
		assert.deepEqual(fakeLog(w).filter((entry) => entry.control === 'set_model' || entry.control === 'set_permission_mode').map((entry) => entry.control), ['set_model', 'set_model', 'set_permission_mode']);
		await connection.stop();
		assert.deepEqual([readChatHostRecord(w.state, { kind: 'plan', id: 'alpha' })?.mode, readChatHostRecord(w.state, { kind: 'plan', id: 'alpha' })?.model], ['auto', 'fake-sonnet']);

		const resumed = succeeded(await start(w, { sessionId, mode: 'resume' }));
		assert.deepEqual([resumed.status.mode, resumed.status.model], ['auto', 'fake-sonnet']);
		const launched = fakeLog(w).flatMap((entry) => (entry.start ? [entry.start.argv] : [])).at(-1) ?? [];
		assert.ok(launched.includes(`--resume=${sessionId}`) && launched.includes('--permission-mode=auto') && launched.includes('--model=fake-sonnet'), launched.join(' '));
		assert.ok(!launched.some((arg) => arg.startsWith('--session-id')));
		await waitFor(() => resumed.connection.mirror.rows().some((row) => textOf(row) === 'echo: remember this line'), 'the history read from the transcript');
		await resumed.connection.stop();
	});
});

describe('projects in the registry', () => {
	test('a host for a plan in a project records the project on its entry, and registering and parking keep the projects map', async () => {
		const w = await world('project');
		const projectMain = crypto.randomUUID();
		mkdirSync(path.join(w.data, 'projects', 'apd'), { recursive: true });
		writeFileSync(path.join(w.data, 'projects', 'apd', 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent planner', status: 'active', created: '', session: 's', trace: 'tr_abcdefgh1' }));
		writeFileSync(path.join(w.data, 'plans', 'beta', 'plan-meta.json'), JSON.stringify({ title: 'beta', status: 'active', project: 'apd' }));
		writeTestRegistry(w.state, { plans: {}, projects: { apd: { sessionId: projectMain, terminal: null } }, workers: [] });
		const { connection } = succeeded(await start(w, { plan: 'beta' }));
		assert.equal(hostEntry(w, 'beta')?.project, 'apd');
		assert.equal(readRegistry(w.state).projects.apd?.sessionId, projectMain, 'kept by the registration');
		assert.ok(await connection.stop());
		await waitFor(() => hostEntry(w, 'beta')?.hostPid === undefined, 'the session parked');
		assert.equal(readRegistry(w.state).projects.apd?.sessionId, projectMain, 'kept by the parking');
	});

	test('a project\'s chat session: its host is keyed project:<id>, registers as the project\'s main session, counts toward the cap, and parks there', async () => {
		const w = await world('project-host');
		mkdirSync(path.join(w.data, 'projects', 'apd'), { recursive: true });
		writeFileSync(path.join(w.data, 'projects', 'apd', 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent planner', status: 'active', created: '', session: 's', trace: 'tr_abcdefgh1' }));
		const sessionId = crypto.randomUUID();
		const { connection, status } = succeeded(await start(w, { project: 'apd', sessionId }));
		assert.equal(status.owner, 'project:apd');
		const entry = defined(readRegistry(w.state).projects.apd, 'the project entry');
		assert.deepEqual([entry.sessionId, entry.engine, entry.hostPid], [sessionId, 'chat', status.pid]);
		assert.deepEqual(readRegistry(w.state).plans, {}, 'not a plan session');
		const paths = chatHostPaths(w.state, 'project:apd');
		assert.ok(existsSync(paths.socket) && existsSync(paths.record));
		assert.equal(readChatHostRecord(w.state, { kind: 'project', id: 'apd' })?.sessionId, sessionId);
		assert.equal(readChatHostRecord(w.state, { kind: 'plan', id: 'apd' }), null, 'never under a plan key');
		const running = [];
		for (const plan of ['beta', 'gamma']) running.push(succeeded(await start(w, { plan })).connection);
		assert.match(failed(await start(w, { plan: 'delta' })).error, /3 chat sessions already run \(plan beta, plan gamma, project apd\): stop one first/);
		assert.match(failed(await start(w, { project: 'apd' })).error, /already runs for this project/);
		for (const other of running) await other.stop();
		assert.ok(await connection.stop());
		await waitFor(() => readRegistry(w.state).projects.apd?.hostPid === undefined, 'the project session parked');
		assert.deepEqual([readRegistry(w.state).projects.apd?.sessionId, readRegistry(w.state).projects.apd?.engine], [sessionId, 'chat']);
		assert.equal(readChatHostRecord(w.state, { kind: 'project', id: 'apd' })?.state, 'stopped');
	});

	test('a project\'s host stops when the project leaves the disk, and an unknown project is refused before claude starts', async () => {
		const w = await world('project-removed');
		assert.equal(failed(await start(w, { project: 'apd' })).error, 'there is no project "apd"');
		mkdirSync(path.join(w.data, 'projects', 'apd'), { recursive: true });
		writeFileSync(path.join(w.data, 'projects', 'apd', 'project.json'), JSON.stringify({ id: 'apd', title: 'Agent planner', status: 'active', created: '', session: 's', trace: 'tr_abcdefgh1' }));
		const { connection } = succeeded(await start(w, { project: 'apd' }));
		renameSync(path.join(w.data, 'projects', 'apd'), path.join(w.dir, 'apd-moved'));
		const ended = await endedStatus(connection);
		assert.deepEqual([ended.state, ended.reason], ['stopped', 'the project was removed from disk']);
	});
});

describe('stops the host makes', () => {
	test('SIGTERM stops claude\'s whole process group and parks the session', async () => {
		const w = await world('sigterm');
		const { connection, status } = succeeded(await start(w));
		const childPid = defined(childPids(w)[0], 'the child pid');
		process.kill(status.pid, 'SIGTERM');
		const ended = await endedStatus(connection);
		assert.deepEqual([ended.state, ended.reason], ['stopped', 'the host was stopped (SIGTERM)']);
		await waitFor(() => !processRunning(childPid), 'the child gone');
		assert.equal(hostEntry(w)?.hostPid, undefined);
	});

	test('SIGTERM still ends an idle host whose runtime folder was removed under it', async () => {
		const w = await world('sigterm-orphan');
		const { status } = succeeded(await start(w));
		const childPid = defined(childPids(w)[0], 'the child pid');
		// Its registry, record and socket go with the folder, so every cleanup step that writes there fails; the host must exit all the same.
		rmSync(w.state, { recursive: true, force: true });
		process.kill(status.pid, 'SIGTERM');
		await waitFor(() => !processRunning(childPid), 'the child gone');
		await waitFor(() => !processRunning(status.pid), 'the host gone after SIGTERM');
	});

	test('claude crashing mid-turn ends the host as crashed, with the exit code', async () => {
		const w = await world('crash');
		const { connection } = succeeded(await start(w));
		await connection.deliver('crash', 200);
		const ended = await endedStatus(connection);
		assert.equal(ended.state, 'crashed');
		assert.match(ended.reason ?? '', /claude exited with code 3/);
		assert.equal(readChatHostRecord(w.state, { kind: 'plan', id: 'alpha' })?.state, 'crashed');
		assert.equal(hostEntry(w)?.hostPid, undefined);
	});

	test('another process taking the session (a terminal `claude --resume`) is detected: the host stops as taken over', async () => {
		const w = await world('takeover');
		const sessionId = crypto.randomUUID();
		const { connection } = succeeded(await start(w, { sessionId }));
		const terminal = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
		helpers.push(terminal);
		const terminalPid = defined(terminal.pid, 'the stand-in terminal pid');
		writeFileSync(path.join(w.config, 'sessions', `${terminalPid}.json`), JSON.stringify({ pid: terminalPid, sessionId, entrypoint: 'cli' }));
		const ended = await endedStatus(connection);
		assert.deepEqual([ended.state, ended.reason], ['taken-over', `taken over by a terminal (pid ${terminalPid})`]);
		terminal.kill('SIGKILL');
	});

	test('a plan that disappears from disk stops its host', async () => {
		const w = await world('removed');
		const { connection } = succeeded(await start(w));
		renameSync(path.join(w.data, 'plans', 'alpha'), path.join(w.dir, 'alpha-moved'));
		const ended = await endedStatus(connection);
		assert.deepEqual([ended.state, ended.reason], ['stopped', 'the plan was removed from disk']);
	});
});

describe('a host that died', () => {
	test('a killed host leaves a stale pid that is cleared once its socket refuses; the next start stops its orphaned child and resumes', async () => {
		const w = await world('orphan');
		const sessionId = crypto.randomUUID();
		const { connection, status } = succeeded(await start(w, { sessionId }));
		const childPid = defined(childPids(w)[0], 'the child pid');
		process.kill(status.pid, 'SIGKILL');
		await connection.closed;
		assert.ok(processRunning(childPid), 'the child outlived its host (its own process group)');
		assert.equal(hostEntry(w)?.hostPid, status.pid, 'the dead host\'s pid is still registered');
		assert.deepEqual(await clearStaleChatHosts(w.state), ['alpha']);
		assert.equal(hostEntry(w)?.hostPid, undefined);
		const resumed = succeeded(await start(w, { sessionId, mode: 'resume' }));
		assert.ok(!processRunning(childPid), 'the orphaned child was stopped before the new one started');
		assert.equal(hostEntry(w)?.hostPid, resumed.status.pid);
		await resumed.connection.stop();
	});

	test('a server restart reconnects to a live host and catches up on its rows; the pool skips stopped hosts', async () => {
		const w = await world('reconnect');
		const { connection, status } = succeeded(await start(w));
		await connection.deliver('before the restart');
		await waitFor(() => connection.mirror.rows().some((row) => textOf(row) === 'echo: before the restart'), 'the reply');
		connection.close();
		const statuses: ChatHostStatus[] = [];
		const pool = new ChatHostPool(w.state, (_plan, update) => {
			if (update.type === 'status') statuses.push(update.status);
		});
		assert.deepEqual(await pool.reconnect(), [{ kind: 'plan', id: 'alpha' }]);
		const reconnected = defined(pool.get({ kind: 'plan', id: 'alpha' }), 'the pooled connection');
		await waitFor(() => reconnected.mirror.rows().some((row) => textOf(row) === 'echo: before the restart'), 'the rows after reconnecting');
		assert.equal(reconnected.mirror.epoch, status.epoch, 'the same host run');
		assert.ok(statuses.length > 0);
		await reconnected.stop();
		assert.deepEqual(await new ChatHostPool(w.state, () => undefined).reconnect(), []);
		pool.closeAll();
	});
});

describe('refusals before claude starts', () => {
	test('a claude older than the minimum the SDK pairs with is refused with the reason, and nothing is registered', async () => {
		const w = await world('old-claude');
		writeFileSync(path.join(w.config, 'fake-claude.json'), JSON.stringify({ version: '2.1.300' }));
		assert.match(failed(await start(w)).error, /claude 2\.1\.300 is older than 2\.1\.328/);
		assert.deepEqual(readRegistry(w.state).plans, {});
		assert.ok(!fakeLog(w).some((entry) => entry.start), 'claude never started');
	});

	test('a live terminal main session, a terminal holding the session, a second host for one plan and a fourth chat session are refused', async () => {
		const w = await world('busy');
		const terminalSession = crypto.randomUUID();
		const transcript = path.join(w.config, 'projects', 'p', `${terminalSession}.jsonl`);
		mkdirSync(path.dirname(transcript), { recursive: true });
		writeFileSync(transcript, '{}\n');
		writeTestRegistry(w.state, { plans: { alpha: { sessionId: terminalSession, terminal: null } }, workers: [] });
		assert.match(failed(await start(w)).error, /plan "alpha" has a live main session/);

		const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', terminalSession], { stdio: 'ignore' });
		helpers.push(holder);
		const holderPid = defined(holder.pid, 'the holder pid');
		mkdirSync(path.join(w.config, 'sessions'), { recursive: true });
		writeFileSync(path.join(w.config, 'sessions', `${holderPid}.json`), JSON.stringify({ pid: holderPid, sessionId: terminalSession, entrypoint: 'cli' }));
		assert.match(failed(await start(w, { sessionId: terminalSession, mode: 'resume' })).error, new RegExp(`a terminal session holds this session \\(pid ${holderPid}\\)`));
		holder.kill('SIGKILL');

		const running = [];
		for (const plan of ['beta', 'gamma', 'delta']) running.push(succeeded(await start(w, { plan })).connection);
		assert.match(failed(await start(w, { plan: 'beta' })).error, /already runs for this plan/);
		writeTestRegistry(w.state, { plans: { ...readRegistry(w.state).plans, alpha: { sessionId: terminalSession, terminal: null } }, workers: [] });
		rmSync(transcript);
		assert.match(failed(await start(w)).error, /3 chat sessions already run \(plan beta, plan gamma, plan delta\): stop one first/);
		for (const connection of running) await connection.stop();
	});
});
