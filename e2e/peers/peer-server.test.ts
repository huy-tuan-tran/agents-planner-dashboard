// Peer sessions through a real dashboard and the fake Orca: the server polls Orca once per owner while pages are open, without the caller's Orca
// identity; the payload and the plan list carry each peer's window; a peer's transcript is read only (a child worktree's own transcript folder
// too), and send, key and screen refuse it; Show in Orca switches only to a registered peer's terminal; the poll adopts a follow-up dispatch
// (joining the early link of its new session, in a new terminal) and finds an unknown reservation's receipt by its task title; and "Continue in chat" waits while the owner's peers have unfinished tasks.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { PeerEntry, PeerLink } from '@agent-planner/core/types/sessions.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { type FakeDispatch, writeFakeOrcaState } from '@agent-planner/test-support/fake-orca.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody, parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { ErrorReply, FakeCall } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { afterGap, sleep } from '@agent-planner/test-support/timing.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { PeerChatReply, PlansResponse, StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-peer-server-'));
const servers: ChildProcess[] = [];
const closers: (() => void)[] = [];
afterAll(() => {
	for (const close of closers) close();
	for (const server of servers) server.kill();
	rmSync(tmp, { recursive: true, force: true });
});

const MAIN = 'abcdef12-1111-2222-3333-444444444444';
const PEER_SESSION = '99999999-aaaa-bbbb-cccc-dddddddddddd';
const RUN = 'run_0123456789ab';
const HANDLE = 'term_11111111-2222-3333-4444-555555555555';
const PANE = 'aaaaaaaa-0000-0000-0000-000000000001:bbbbbbbb-0000-0000-0000-000000000009';
const MAIN_HANDLE = 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';

/** One line of the fake's FAKE_ENV_LOG: the argv and the Orca identity the call carried. */
type OrcaEnvLine = { argv: string[]; ORCA_TERMINAL_HANDLE: string | null; ORCA_PANE_KEY: string | null; ORCA_AGENT_SESSION_ID: string | null };
type CodedError = ErrorReply & { code?: string };

function peer(key: string, fields: Partial<PeerEntry>): PeerEntry {
	return { key, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['1'], dispatchIds: [], worktree: 'current', mode: 'terminal', openedBy: MAIN, openedAt: new Date().toISOString(), trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [], ...fields };
}

function dispatch(dispatchId: string, fields: Partial<FakeDispatch>): FakeDispatch {
	return { dispatchId, taskId: `task_${dispatchId.slice(4)}`, runId: RUN, title: 'alpha: 1', spec: '', worktree: 'current', worktreePath: '/tmp/fake', terminal: HANDLE, mode: 'terminal', state: 'ready', liveness: 'live', terminalState: 'active', followUpOf: null, retryOf: null, requestId: '00000000-0000-0000-0000-000000000000', coordinator: MAIN_HANDLE, ...fields };
}

/** Plans alpha (tasks 1 running, 2 done, 3 pending) and beta; alpha's main session alive in its transcript. */
function world(name: string, peers: PeerEntry[], dispatches: FakeDispatch[], peerLinks: Record<string, PeerLink> = {}) {
	const base = mkdtempSync(path.join(tmp, `${name}-`));
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createPlan(base, { id: 'beta', title: 'Beta' });
	writeTasks(base, 'running');
	const state = path.join(base, '.runtime');
	const transcripts = path.join(base, 'transcripts');
	mkdirSync(path.join(transcripts, 'main'), { recursive: true });
	mkdirSync(state, { recursive: true });
	writeFileSync(path.join(transcripts, 'main', `${MAIN}.jsonl`), '{}\n');
	writeTestRegistry(state, { plans: { alpha: { sessionId: MAIN, terminal: MAIN_HANDLE, orcaRun: RUN, peers: Object.fromEntries(peers.map((entry) => [entry.key, entry])), ...(Object.keys(peerLinks).length ? { peerLinks } : {}) } }, workers: [] });
	const orcaState = path.join(base, 'orca-state.json');
	writeFakeOrcaState(orcaState, { runs: [{ runId: RUN, objective: 'alpha', boundTo: MAIN_HANDLE }], dispatches });
	return { base, state, transcripts, orcaState, envLog: path.join(base, 'orca-env.log'), callLog: path.join(base, 'orca.log') };
}

/** plan.json as plan.ts keeps it: what `plan.ts start --peer` (run for a joined early link) marks running. */
const manifestTask = (id: string, status: string) => ({ id, wave: null, phase: 'Phase 1', title: `Task ${id}`, owner: 'main', depends_on: [], owned_paths: [], acceptance_gates: [], status, outcome: '', evidence: '', verified_by_coordinator: false, updatedAt: '2026-11-23T00:00:00.000Z' });

function writeTasks(base: string, firstStatus: string, thirdStatus = 'pending'): void {
	writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'plan.json'), JSON.stringify({ tasks: [manifestTask('1', firstStatus === 'running' ? 'pending' : firstStatus), manifestTask('2', 'done'), manifestTask('3', thirdStatus)] }, null, 2));
	writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'state.json'), JSON.stringify({ meta: {}, tasks: [{ id: '1', title: 'One', status: firstStatus }, { id: '2', title: 'Two', status: 'done' }, { id: '3', title: 'Three', status: thirdStatus }], findings: [], log: [] }));
}

async function serve(data: ReturnType<typeof world>, env: Record<string, string>): Promise<string> {
	const port = await freePort();
	const terminals = [{ handle: HANDLE, tabId: PANE.split(':')[0], leafId: PANE.split(':')[1], writable: true, preview: '' }];
	const server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: data.base, DASHBOARD_HOOK_STATE_DIR: data.state, CLAUDE_PROJECTS_DIR: data.transcripts, CLAUDE_CONFIG_DIR: path.join(data.base, 'claude'), AGENT_PLANNER_PROJECT: data.base, DASHBOARD_ORCA_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts'), DASHBOARD_TMUX_BIN: path.join(data.base, 'no-tmux'), DASHBOARD_HERDR_BIN: path.join(data.base, 'no-herdr'), DASHBOARD_DAEMON_TICK_MS: '100', FAKE_ORCA_STATE: data.orcaState, FAKE_ENV_LOG: data.envLog, FAKE_LOG: data.callLog, FAKE_TERMINALS: JSON.stringify(terminals), ORCA_TERMINAL_HANDLE: MAIN_HANDLE, ORCA_PANE_KEY: 'pane-key', ORCA_AGENT_SESSION_ID: 'orca-session', ...env },
		stdio: 'ignore',
	});
	servers.push(server);
	const origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin, { path: '/api/state?plan=alpha' });
	return origin;
}

/** Keeps an event stream open (a page of the plan) until the file's end. */
function openPage(url: string): void {
	const controller = new AbortController();
	void fetch(url, { signal: controller.signal })
		.then(async (res) => {
			const reader = defined(res.body, 'the stream body').getReader();
			while (!(await reader.read()).done);
		})
		.catch(() => undefined);
	closers.push(() => controller.abort());
}

const post = (origin: string, route: string, body: unknown) => fetch(`${origin}${route}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });
const stateOf = async (origin: string, plan = 'alpha') => jsonBody<StatePayload>(await fetch(`${origin}/api/state?plan=${plan}`));
const orcaReads = (file: string) => (existsSync(file) ? parseJsonLines<OrcaEnvLine>(readFileSync(file, 'utf8')) : []).filter((line) => line.argv[0] === 'orchestration');

describe('watching: the poll, the payload, a peer\'s transcript, watch-only, Show in Orca', async () => {
	const key = 'a'.repeat(32);
	const childTranscript = path.join(tmp, 'child-claude', 'projects', 'child-slug', `${PEER_SESSION}.jsonl`);
	mkdirSync(path.dirname(childTranscript), { recursive: true });
	writeFileSync(childTranscript, `${JSON.stringify({ type: 'assistant', uuid: 'a-1', timestamp: '2026-11-23T10:00:00.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'the peer says hi' }] } })}\n`);
	const data = world('watch', [peer(key, { dispatchIds: ['ctx_0000000000d1'], terminal: HANDLE, pane: PANE, sessionIds: [PEER_SESSION], transcriptPaths: [childTranscript], worktree: 'alpha-1-ab12' })], [dispatch('ctx_0000000000d1', { agentWait: { evidence: 'permission prompt' } })]);
	const origin = await serve(data, { DASHBOARD_PEER_POLL_MS: '60000' });
	openPage(`${origin}/events?plan=alpha`);
	openPage(`${origin}/events?plan=alpha`);

	test('one poll for the owner with two pages open, carrying no Orca identity; the window waits on a prompt', async () => {
		const shown = await waitFor(async () => (await stateOf(origin)).peers.find((entry) => entry.state === 'waiting'), 'the peer waiting on a prompt');
		assert.deepEqual([shown.short, shown.tasks, shown.worktree, shown.sessions, shown.unfinished, shown.canShow, shown.reachable], [key.slice(0, 8), ['1'], 'alpha-1-ab12', [PEER_SESSION], true, true, true]);
		await sleep(600);
		const reads = orcaReads(data.envLog);
		assert.equal(reads.filter((line) => line.argv[1] === 'worker-list').length, 1, 'polled once for the owner');
		assert.ok(reads.some((line) => line.argv[1] === 'worker-show'), 'the active worker shown in full');
		assert.ok(reads.every((line) => line.ORCA_TERMINAL_HANDLE === null && line.ORCA_PANE_KEY === null && line.ORCA_AGENT_SESSION_ID === null), 'no caller identity');
		assert.ok(reads.every((line) => ['worker-list', 'worker-show', 'task-list'].includes(line.argv[1] ?? '')), 'only the reader\'s commands');
		assert.deepEqual((await stateOf(origin, 'beta')).peers, []);
		const listed = await jsonBody<PlansResponse>(await fetch(`${origin}/api/plans`));
		assert.deepEqual(listed.plans.find((plan) => plan.id === 'alpha')?.peers, { open: 1, waiting: 1 });
		assert.equal(listed.plans.find((plan) => plan.id === 'beta')?.peers, undefined);
	});

	test('a peer\'s transcript is read from the path its hook named; another plan\'s page and unknown ids get nothing', async () => {
		const chat = await jsonBody<PeerChatReply>(await fetch(`${origin}/api/chat?plan=alpha&session=${PEER_SESSION}`));
		assert.equal(chat.session, PEER_SESSION);
		assert.match(JSON.stringify(chat.rows), /the peer says hi/);
		assert.equal((await fetch(`${origin}/api/chat?plan=beta&session=${PEER_SESSION}`)).status, 404);
		assert.equal((await fetch(`${origin}/api/chat?plan=alpha&session=12345678-1234-1234-1234-123456789012`)).status, 404);
		assert.equal((await fetch(`${origin}/api/chat?plan=alpha&session=..%2Fetc`)).status, 404);
	});

	test('send, key and screen refuse a peer session', async () => {
		for (const [route, body] of [['/api/chat/send', { plan: 'alpha', session: PEER_SESSION, text: 'hi' }], ['/api/chat/key', { plan: 'alpha', session: PEER_SESSION, key: 'enter' }]] as const) {
			const res = await post(origin, route, body);
			assert.equal(res.status, 403, route);
			assert.match((await jsonBody<ErrorReply>(res)).error ?? '', /watch-only/);
		}
		assert.equal((await fetch(`${origin}/api/chat/screen?plan=alpha&session=${PEER_SESSION}`)).status, 403);
		assert.ok(!(existsSync(data.callLog) ? parseJsonLines<FakeCall>(readFileSync(data.callLog, 'utf8')) : []).some((call) => call[1] === 'send'), 'nothing typed');
	});

	test('Show in Orca switches to the registered peer\'s terminal only', async () => {
		assert.equal((await post(origin, '/api/peers/show', { plan: 'alpha', session: PEER_SESSION })).status, 200);
		const calls = parseJsonLines<FakeCall>(readFileSync(data.callLog, 'utf8'));
		assert.deepEqual(calls.filter((call) => call[1] === 'switch'), [['terminal', 'switch', '--terminal', HANDLE, '--json']]);
		const terminalCalls = parseJsonLines<OrcaEnvLine>(readFileSync(data.envLog, 'utf8')).filter((line) => line.argv[0] === 'terminal');
		assert.deepEqual(terminalCalls.map((line) => line.argv[1]), ['list', 'switch']);
		assert.ok(terminalCalls.every((line) => line.ORCA_TERMINAL_HANDLE === null && line.ORCA_PANE_KEY === null && line.ORCA_AGENT_SESSION_ID === null), 'Show in Orca carries no caller identity');
		assert.equal((await post(origin, '/api/peers/show', { plan: 'beta', session: PEER_SESSION })).status, 404);
		assert.equal((await post(origin, '/api/peers/show', { plan: 'alpha', session: MAIN })).status, 404);
	});
});

describe('a peer Orca closed is no longer tracked', async () => {
	const closed = 'd'.repeat(32);
	const working = 'e'.repeat(32);
	const data = world('closed', [peer(closed, { dispatchIds: ['ctx_0000000000f1'], terminal: HANDLE, trace: 'tr_closedpeer1' }), peer(working, { tasks: ['3'], dispatchIds: ['ctx_0000000000f2'], terminal: 'term_44444444-2222-3333-4444-555555555555' })], [
		dispatch('ctx_0000000000f1', { state: 'succeeded', terminalState: 'released' }),
		dispatch('ctx_0000000000f2', { title: 'alpha: 3', terminal: 'term_44444444-2222-3333-4444-555555555555' }),
	]);
	const origin = await serve(data, { DASHBOARD_PEER_POLL_MS: '200' });
	openPage(`${origin}/events?plan=alpha`);

	test('the poll drops it from the registry and the page, and records peer.drop in its trace; a working peer stays', async () => {
		const peers = () => readRegistry(data.state).plans.alpha?.peers ?? {};
		await waitFor(() => !peers()[closed], 'the closed peer dropped by the poll');
		assert.ok(peers()[working], 'the working peer is still tracked');
		const shown = await waitFor(async () => {
			const listed = (await stateOf(origin)).peers;
			return listed.length === 1 ? listed : null;
		}, 'one window left');
		assert.deepEqual(shown.map((entry) => [entry.short, entry.state]), [[working.slice(0, 8), 'working']]);
		const events = parseJsonLines<{ action: string; target: string; trace: string; session: string }>(readFileSync(path.join(extraPlanDir(data.base, 'alpha'), 'trace.jsonl'), 'utf8'));
		const drop = defined(events.find((event) => event.action === 'peer.drop'), 'the peer.drop event');
		assert.deepEqual([drop.target, drop.trace, drop.session], [`peer:${closed}`, 'tr_closedpeer1', MAIN]);
	});
});

describe('the poll records what Orca decided, and Continue in chat waits for the peers', async () => {
	const followed = 'b'.repeat(32);
	const unknown = 'c'.repeat(32);
	const longAgo = new Date(Date.now() - 11 * 60 * 1000).toISOString();
	// The follow-up runs in a new terminal, and its new session prompted before the poll adopted the dispatch: it waits as an early link.
	const FOLLOW_UP_TERMINAL = 'term_22222222-2222-3333-4444-555555555555';
	const EARLY = '77777777-aaaa-bbbb-cccc-dddddddddddd';
	const early: PeerLink = { sessionId: EARLY, terminal: FOLLOW_UP_TERMINAL, transcriptPath: path.join(tmp, `${EARLY}.jsonl`), at: new Date().toISOString() };
	const data = world('record', [peer(followed, { dispatchIds: ['ctx_0000000000e1'], terminal: HANDLE }), peer(unknown, { tasks: ['3'], state: 'launching', openedAt: longAgo })], [
		dispatch('ctx_0000000000e1', { state: 'succeeded', terminalState: 'released' }),
		dispatch('ctx_0000000000e2', { followUpOf: 'ctx_0000000000e1', terminal: 'term_22222222-2222-3333-4444-555555555555' }),
		dispatch('ctx_0000000000e3', { title: 'alpha: 3', terminal: 'term_33333333-2222-3333-4444-555555555555' }),
	], { [EARLY]: early });
	const origin = await serve(data, { DASHBOARD_PEER_POLL_MS: '200', DASHBOARD_HEADLESS: 'on', DASHBOARD_CLAUDE_BIN: path.join(dashboardDir, 'packages', 'test-support', 'fake-claude-cli.mjs') });
	openPage(`${origin}/events?plan=alpha`);

	test('a follow-up dispatch joins its peer with its terminal; an unknown reservation is opened from its task', async () => {
		const peers = () => readRegistry(data.state).plans.alpha?.peers ?? {};
		await waitFor(() => peers()[followed]?.dispatchIds.length === 2 && peers()[followed]?.terminal === FOLLOW_UP_TERMINAL && peers()[unknown]?.state === 'opened' && peers()[unknown]?.terminal, 'the registry updated by the poll', { attempts: 300 });
		assert.deepEqual([peers()[followed]?.dispatchIds, peers()[followed]?.terminal], [['ctx_0000000000e1', 'ctx_0000000000e2'], FOLLOW_UP_TERMINAL]);
		await waitFor(() => peers()[followed]?.sessionIds.includes(EARLY) && readRegistry(data.state).plans.alpha?.peerLinks === undefined, 'the early link joined to the follow-up and used up', { attempts: 300 });
		assert.equal(readRegistry(data.state).plans.alpha?.peerLinks, undefined, 'the early link is used up');
		const manifestOf = () => parseJson<PlanManifest>(readFileSync(path.join(extraPlanDir(data.base, 'alpha'), 'plan.json'), 'utf8'));
		await waitFor(() => manifestOf().tasks.find((entry) => entry.id === '1')?.agent === EARLY, 'task 1 marked for the joined session', { attempts: 300 });
		const manifest = manifestOf();
		const first = defined(manifest.tasks.find((entry) => entry.id === '1'), 'task 1');
		assert.deepEqual([first.status, first.agent, first.agent_kind], ['running', EARLY, 'peer'], 'its task marked running for the joined session');
		const tracesOf = () => readdirSync(extraPlanDir(data.base, 'alpha'), { recursive: true }).map(String).filter((file) => file.endsWith('.jsonl')).map((file) => readFileSync(path.join(extraPlanDir(data.base, 'alpha'), file), 'utf8')).join('');
		const linkLine = new RegExp(`"action":"peer.link".*session ${EARLY} linked \\(by receipt\\)`);
		await waitFor(() => linkLine.test(tracesOf()), 'the peer.link trace line', { attempts: 300 });
		assert.match(tracesOf(), linkLine);
		assert.deepEqual([peers()[unknown]?.dispatchIds, peers()[unknown]?.orcaTask, peers()[unknown]?.terminal], [['ctx_0000000000e3'], 'task_0000000000e3', 'term_33333333-2222-3333-4444-555555555555']);
		const windows = await waitFor(async () => {
			const shown = (await stateOf(origin)).peers;
			return shown.length === 2 && shown.every((entry) => entry.state === 'working') ? shown : null;
		}, 'both windows working');
		assert.equal(windows.length, 2);
	});

	test('Continue in chat is refused while the peers have unfinished tasks, and passes that check once they are done', async () => {
		const refused = await post(origin, '/api/chat/start', { plan: 'alpha', mode: 'resume' });
		assert.equal(refused.status, 409);
		const body = await jsonBody<CodedError>(refused);
		assert.equal(body.code, 'peers');
		assert.match(body.error ?? '', /has 2 peers with unfinished tasks \(peer bbbbbbbb, peer cccccccc\)/);
		writeTasks(data.base, 'done', 'done');
		await waitFor(async () => (await stateOf(origin)).tasks.every((task) => task.status === 'done'), 'the tasks done on the board');
		await afterGap(3000);
		const next = await jsonBody<CodedError>(await post(origin, '/api/chat/start', { plan: 'alpha', mode: 'resume' }));
		assert.equal(next.code, 'alive', 'the next check (the terminal session is still alive) decides now');
	});
});
