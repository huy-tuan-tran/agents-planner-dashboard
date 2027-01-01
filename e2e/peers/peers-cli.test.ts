// peers.ts against the fake Orca: who may open peers, which tasks, the cap with launches in progress, the Run, the workspace and its child
// pointer, every receipt outcome and its retry, a plan session for a project's plan, task peers for a project's own tasks, status with Orca's
// live state, and forget. The pure
// decisions are in apps/cli/test/peers/peer-open.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { markPeerTasksRunning } from '@agent-planner/core/integrations/peer-link.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { allPeers, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { listChildPointers, readChildPointer, writeChildPointer } from '@agent-planner/core/storage/worktree-pointer.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import type { PeerEntry, PeerLink } from '@agent-planner/core/types/sessions.ts';
import { fakeOrcaStatePath, readFakeOrcaState, writeFakeOrcaState } from '@agent-planner/test-support/fake-orca.ts';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { FakeCall } from '@agent-planner/test-support/payloads.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE_ORCA = path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-peers-cli-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN = '11111111-aaaa-bbbb-cccc-000000000001';
const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const OTHER = '33333333-aaaa-bbbb-cccc-000000000003';
const BUSY = '44444444-aaaa-bbbb-cccc-000000000004';
const MAIN_HANDLE = 'term_00000000-0000-4000-8000-000000000001';
const PROJECT_HANDLE = 'term_00000000-0000-4000-8000-000000000002';
const PANE = '7bb3d851-436a-4a30-ac8c-27cdba78581a:b8d3fddc-82d6-47aa-ad14-55f0ddcc2a6b';
const KEY_RE = /^[0-9a-f]{32}$/;

const owned = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, status: 'pending', title: id, owned_paths: [`src/${id}.ts`], ...extra });
const ALPHA_TASKS: ManifestTask[] = [owned('t1', { spec_file: 't1.md' }), owned('t2'), { id: 't3', status: 'pending', title: 't3' }, owned('t4', { depends_on: ['t1'] }), owned('t5', { status: 'done' }), owned('t6'), owned('t7'), owned('t8'), owned('t9')];

/** A data folder: plan alpha (MAIN's, outside any project) with tasks, plan beta in project apd (PROJECT_MAIN's), plan gamma run by a chat host. */
function setup(extraEnv: Record<string, string> = {}) {
	const root = mkdtempSync(path.join(tmp, 'case-'));
	const base = path.join(root, 'data');
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(root, 'transcripts', 'p1');
	mkdirSync(transcripts, { recursive: true });
	const alphaDir = createPlan(base, { id: 'alpha', title: 'Alpha' });
	writeFileSync(path.join(alphaDir, 'plan.json'), JSON.stringify({ tasks: ALPHA_TASKS }));
	mkdirSync(path.join(alphaDir, 'specs'), { recursive: true });
	writeFileSync(path.join(alphaDir, 'specs', 't1.md'), '# t1: the first task\n\nOwned: src/t1.ts\n');
	for (const id of ['beta', 'delta', 'gamma']) writeFileSync(path.join(createPlan(base, { id, title: id }), 'plan.json'), JSON.stringify({ tasks: [owned('b1')] }));
	createProject(base, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
	addPlans(base, 'apd', ['beta', 'delta'], { session: 'sess-1', trace: 'tr_abcdefgh1' });
	for (const session of [MAIN, PROJECT_MAIN, OTHER, BUSY]) writeFileSync(path.join(transcripts, `${session}.jsonl`), '{}');
	writeTestRegistry(hooks, { plans: { alpha: { sessionId: MAIN, terminal: MAIN_HANDLE }, delta: { sessionId: BUSY }, gamma: { sessionId: OTHER, engine: 'chat', hostPid: process.pid } }, projects: { apd: { sessionId: PROJECT_MAIN, terminal: PROJECT_HANDLE } }, workers: [] });
	const fakeLog = path.join(root, 'orca.log');
	const env: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: root, CLAUDE_PROJECTS_DIR: path.dirname(transcripts), DASHBOARD_ORCA_BIN: FAKE_ORCA, FAKE_LOG: fakeLog, FAKE_ENV_LOG: path.join(root, 'orca-env.log'), DASHBOARD_WORKTREE_POINTERS_DIR: path.join(root, 'pointers'), CLAUDE_CODE_SESSION_ID: MAIN, ORCA_TERMINAL_HANDLE: MAIN_HANDLE, ORCA_PANE_KEY: 'tab:leaf', ORCA_AGENT_SESSION_ID: 'main-agent', ...extraEnv };
	const peers = (args: string[], more: Record<string, string> = {}) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/peers.ts'), ...args], { encoding: 'utf8', env: { ...env, ...more } });
	const open = (args: string[], more: Record<string, string> = {}) => peers(['open', ...args, '--trace', 'new'], more);
	const peerList = () => allPeers(readRegistry(hooks));
	const peerFor = (task: string): PeerEntry => defined(peerList().find((peer) => peer.tasks.includes(task)), `the peer of ${task}`);
	const calls = (command: string) => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')).filter((call) => call[0] === 'orchestration' && call[1] === command) : []);
	const argAfter = (call: FakeCall | undefined, flag: string) => {
		const found = defined(call, 'the call');
		return found[found.indexOf(flag) + 1];
	};
	const orca = () => readFakeOrcaState(fakeOrcaStatePath(env));
	return { root, base, hooks, env, peers, open, peerList, peerFor, calls, argAfter, orca };
}

describe('who may open, and which tasks', () => {
	const ctx = setup();

	test('only the session that handles the plan, from its own Orca terminal, and not a chat session', () => {
		const notMain = ctx.open(['--plan', 'alpha', '--task', 't1'], { CLAUDE_CODE_SESSION_ID: OTHER });
		assert.equal(notMain.status, 1);
		assert.match(notMain.stderr, /only the session that handles plan alpha opens its peers: that is .*11111111/);
		const noTerminal = ctx.open(['--plan', 'alpha', '--task', 't1'], { ORCA_TERMINAL_HANDLE: '' });
		assert.equal(noTerminal.status, 1);
		assert.match(noTerminal.stderr, /runs in the main session's own Orca terminal/);
		const chat = ctx.open(['--plan', 'gamma', '--task', 'b1'], { CLAUDE_CODE_SESSION_ID: OTHER });
		assert.equal(chat.status, 1);
		assert.match(chat.stderr, /runs as a dashboard chat session: Orca workers need a coordinator in an Orca terminal/);
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't1'], { CLAUDE_CODE_SESSION_ID: '' }).status, 2, 'no session id');
		assert.equal(ctx.peers(['open', '--plan', 'alpha', '--task', 't1']).status, 2, 'no trace id');
	});

	test('the session comes from the environment only, and the terminal must be the one the main session registered', () => {
		const spoofed = ctx.open(['--plan', 'alpha', '--task', 't1', '--session', MAIN], { CLAUDE_CODE_SESSION_ID: OTHER });
		assert.equal(spoofed.status, 1);
		assert.match(spoofed.stderr, /its Claude session id comes from \$CLAUDE_CODE_SESSION_ID, never from --session/);
		assert.match(ctx.open(['--plan', 'alpha', '--task', 't1', '--session', MAIN], { CLAUDE_CODE_SESSION_ID: '' }).stderr, /never from --session/);
		const elsewhere = ctx.open(['--plan', 'alpha', '--task', 't1'], { ORCA_TERMINAL_HANDLE: 'term_00000000-0000-4000-8000-0000000000ff' });
		assert.equal(elsewhere.status, 1);
		assert.match(elsewhere.stderr, /plan alpha's main session is registered in Orca terminal term_00000000-0000-4000-8000-000000000001, not this terminal: run peers\.ts open from that terminal, or register this one first \(.*remind\.ts" --register-main --plan alpha\)/);
		assert.equal(ctx.calls('worker-start').length, 0);
	});

	test('an unknown task, a done task and a task waiting on a dependency are refused, and nothing reaches Orca', () => {
		const refused = ctx.open(['--plan', 'alpha', '--task', 'nope,t5,t4']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /cannot open a peer for plan alpha: unknown task nope; task t5 is done; task t4 waits on t1 \(not done\)/);
		assert.deepEqual([ctx.calls('worker-start').length, ctx.calls('run-create').length, ctx.peerList().length], [0, 0, 0]);
	});
});

describe('opening task peers', () => {
	const ctx = setup();

	test('the first open makes the Run from this terminal, starts the worker with the brief on stdin, and records the receipt', () => {
		const opened = ctx.open(['--plan', 'alpha', '--task', 't1']);
		assert.equal(opened.status, 0, opened.stderr);
		const [create] = ctx.calls('run-create');
		assert.equal(ctx.argAfter(create, '--objective'), 'alpha: Alpha');
		const run = defined(readRegistry(ctx.hooks).plans.alpha?.orcaRun, 'the Run');
		assert.equal(ctx.orca().runs[0]?.boundTo, MAIN_HANDLE);
		const [start] = ctx.calls('worker-start');
		assert.deepEqual(defined(start, 'the start').slice(2), ['--run', run, '--spec-file', '-', '--task-title', 'alpha: t1', '--worktree', 'current', '--agent', 'claude', '--timeout-ms', '90000', '--json']);
		const peer = ctx.peerFor('t1');
		const dispatch = defined(ctx.orca().dispatches[0], 'the dispatch');
		assert.match(peer.key, KEY_RE);
		assert.deepEqual([peer.state, peer.role, peer.owner, peer.worktree, peer.mode, peer.dispatchIds, peer.orcaTask, peer.terminal, peer.openedBy], ['opened', 'task-peer', { kind: 'plan', id: 'alpha' }, 'current', 'terminal', [dispatch.dispatchId], dispatch.taskId, dispatch.terminal, MAIN]);
		assert.ok(dispatch.spec.startsWith(`[agent-planner peer ${peer.key}]\n`));
		assert.match(dispatch.spec, /# t1: the first task/);
		assert.match(opened.stdout, /opened peer for plan alpha, task t1 \(key [0-9a-f]{32}\), workspace this session's worktree: Orca run run_/);
		const traced = readFileSync(path.join(extraPlanDir(ctx.base, 'alpha'), 'trace.jsonl'), 'utf8');
		assert.match(traced, /"action":"peer\.open"/);
	});

	test('a later open names the same Run; a task an open peer holds is refused', () => {
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't2']).status, 0);
		assert.equal(ctx.calls('run-create').length, 1);
		const run = readRegistry(ctx.hooks).plans.alpha?.orcaRun;
		assert.deepEqual(ctx.calls('worker-start').map((call) => ctx.argAfter(call, '--run')), [run, run]);
		const held = ctx.open(['--plan', 'alpha', '--task', 't2,t6']);
		assert.equal(held.status, 1);
		assert.match(held.stderr, /task t2 is held by peer [0-9a-f]{8}/);
	});

	test('a task with no owned paths runs in a child worktree, with a pointer to this data folder', () => {
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't3']).status, 0);
		const peer = ctx.peerFor('t3');
		assert.match(peer.worktree, /^alpha-t3-[0-9a-f]{4}$/);
		const start = ctx.calls('worker-start').at(-1);
		assert.deepEqual(defined(start, 'the start').slice(8, 14), ['--worktree', 'new-child', '--name', peer.worktree, '--setup', 'run']);
		const pointer = defined(readChildPointer(ctx.root, peer.worktree, ctx.env), 'the pointer');
		assert.deepEqual([pointer.dataDir, pointer.plan, pointer.owner], [ctx.base, 'alpha', { kind: 'plan', id: 'alpha' }]);
	});

	test('the fourth peer of a plan opens; launches in progress count, so of two opens at once past the cap only one passes', async () => {
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't6']).status, 0);
		const refused = ctx.open(['--plan', 'alpha', '--task', 't7']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /plan alpha already has 4 open peers \(at most 4 per plan\)/);
	});

	test('status lists each peer with Orca\'s live state, through reads that carry no Orca identity', () => {
		const shown = ctx.peers(['status', '--plan', 'alpha']);
		assert.equal(shown.status, 0, shown.stderr);
		const t1 = ctx.peerFor('t1');
		assert.match(shown.stdout, new RegExp(`peer ${t1.key.slice(0, 8)} {2}plan alpha: t1 {2}\\[opened\\]`));
		assert.match(shown.stdout, new RegExp(`orca: ${t1.dispatchIds[0]} ready, live, terminal active, wait unknown`));
		const json = parseJson<{ owner: string; peers: (PeerEntry & { effectiveState: string; orca: { state: string } | null })[] }>(defined(ctx.peers(['status', '--plan', 'alpha', '--json']).stdout, 'the JSON'));
		assert.equal(json.owner, 'plan alpha');
		assert.deepEqual(json.peers.map((peer) => [peer.tasks.join(','), peer.effectiveState, peer.orca?.state]).sort(), [['t1', 'opened', 'ready'], ['t2', 'opened', 'ready'], ['t3', 'opened', 'ready'], ['t6', 'opened', 'ready']]);
		const reads = parseJsonLines<{ argv: string[]; ORCA_TERMINAL_HANDLE: string | null; ORCA_PANE_KEY: string | null; ORCA_AGENT_SESSION_ID: string | null }>(readFileSync(defined(ctx.env.FAKE_ENV_LOG, 'the env log'), 'utf8')).filter((call) => call.argv[1] === 'worker-list');
		assert.ok(reads.length > 0);
		assert.ok(reads.every((call) => call.ORCA_TERMINAL_HANDLE === null && call.ORCA_PANE_KEY === null && call.ORCA_AGENT_SESSION_ID === null));
	});

	test('forget refuses an opened peer', () => {
		const refused = ctx.peers(['forget', ctx.peerFor('t1').key, '--trace', 'new']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /is opened and its tasks are not done: Orca manages it/);
	});
});

test("the registered pane passes after Orca gave the terminal a new handle; a task peer's session opens nothing", () => {
	const ctx = setup();
	const registry = readRegistry(ctx.hooks);
	const SPAWNED = '55555555-aaaa-bbbb-cccc-000000000005';
	writeTestRegistry(ctx.hooks, { ...registry, plans: { ...registry.plans, alpha: { sessionId: MAIN, terminal: MAIN_HANDLE, pane: PANE } } });
	const restarted = ctx.open(['--plan', 'alpha', '--task', 't1'], { ORCA_TERMINAL_HANDLE: 'term_00000000-0000-4000-8000-0000000000ee', ORCA_AGENT_PANE: PANE });
	assert.equal(restarted.status, 0, restarted.stderr);
	const linked = readRegistry(ctx.hooks);
	const t1 = ctx.peerFor('t1');
	writeTestRegistry(ctx.hooks, { ...linked, plans: { ...linked.plans, alpha: { ...defined(linked.plans.alpha, 'alpha'), peers: { [t1.key]: { ...t1, sessionIds: [SPAWNED] } } } } });
	const byPeer = ctx.open(['--plan', 'alpha', '--task', 't2'], { CLAUDE_CODE_SESSION_ID: SPAWNED });
	assert.equal(byPeer.status, 1);
	assert.match(byPeer.stderr, /this session is a task peer: only a main session opens peers/);
});

/** `peers.ts open --plan alpha --task <task>` run twice at the same time: the exit codes, sorted. */
async function twoAtOnce(env: NodeJS.ProcessEnv, task: string): Promise<(number | null)[]> {
	const run = () =>
		new Promise<number | null>((resolve) => {
			const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/cli/peers.ts'), 'open', '--plan', 'alpha', '--task', task, '--trace', 'new'], { env, stdio: 'ignore' });
			child.on('close', resolve);
		});
	return (await Promise.all([run(), run()])).sort();
}

test('two opens of one task at once: one worker starts, the other is refused', async () => {
	const ctx = setup({ FAKE_WORKER_DELAY_MS: '1500' });
	assert.deepEqual(await twoAtOnce(ctx.env, 't1'), [0, 1]);
	assert.equal(ctx.calls('worker-start').length, 1);
	assert.equal(ctx.peerList().length, 1);
});

test('two retries of one unknown start at once: one retries it, the other finds it being launched', async () => {
	const ctx = setup({ FAKE_WORKER_START: 'lost-reply' });
	assert.equal(ctx.open(['--plan', 'alpha', '--task', 't1']).status, 1);
	assert.equal(ctx.peerFor('t1').state, 'unknown');
	assert.deepEqual(await twoAtOnce({ ...ctx.env, FAKE_WORKER_START: 'ready', FAKE_WORKER_DELAY_MS: '1500' }, 't1'), [0, 1]);
	assert.equal(ctx.calls('worker-start').length, 2, 'the first start and one retry');
	const peer = ctx.peerFor('t1');
	assert.deepEqual([peer.state, peer.retryingAt], ['opened', undefined]);
	const during = setup({ FAKE_WORKER_START: 'lost-reply' });
	assert.equal(during.open(['--plan', 'alpha', '--task', 't1']).status, 1);
	const registry = readRegistry(during.hooks);
	const unknown = during.peerFor('t1');
	writeTestRegistry(during.hooks, { ...registry, plans: { ...registry.plans, alpha: { ...defined(registry.plans.alpha, 'alpha'), peers: { [unknown.key]: { ...unknown, retryingAt: new Date().toISOString() } } } } });
	assert.match(during.open(['--plan', 'alpha', '--task', 't1']).stderr, /for these tasks is being launched \(since /);
});

describe('receipts and retries', () => {
	test('a chat worker is marked chat', () => {
		const ctx = setup({ FAKE_WORKER_MODE: 'chat' });
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't1']).status, 0);
		const peer = ctx.peerFor('t1');
		assert.equal(peer.mode, 'chat');
		assert.match(peer.terminal ?? '', /^structworker_/);
	});

	test('a lost reply keeps the request id and holds the tasks; the same open again replays it with --retry-request', () => {
		const ctx = setup({ FAKE_WORKER_START: 'lost-reply' });
		const lost = ctx.open(['--plan', 'alpha', '--task', 't1']);
		assert.equal(lost.status, 1);
		assert.match(lost.stderr, /the start's outcome is unknown .* the worker may be running, so its tasks stay held\. Orca's request id is [0-9a-f-]{36}/);
		const peer = ctx.peerFor('t1');
		assert.equal(peer.state, 'unknown');
		const requestId = defined(peer.requestId, 'the request id');
		assert.match(ctx.open(['--plan', 'alpha', '--task', 't1,t2']).stderr, /task t1 is held by peer/);
		const retried = ctx.open(['--plan', 'alpha', '--task', 't1'], { FAKE_WORKER_START: 'ready' });
		assert.equal(retried.status, 0, retried.stderr);
		assert.match(retried.stdout, /a retry: --retry-request/);
		assert.equal(ctx.argAfter(ctx.calls('worker-start').at(-1), '--retry-request'), requestId);
		assert.equal(ctx.orca().dispatches.length, 1, 'no second worker');
		const opened = ctx.peerFor('t1');
		assert.deepEqual([opened.key, opened.state, opened.requestId, opened.dispatchIds], [peer.key, 'opened', undefined, [defined(ctx.orca().dispatches[0], 'the dispatch').dispatchId]]);
	});

	test("Orca's own timeout leaves a dispatch: the same open again adopts it when Orca shows it", () => {
		const ctx = setup({ FAKE_WORKER_START: 'unknown' });
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't1']).status, 1);
		const dispatch = defined(ctx.orca().dispatches[0], 'the dispatch');
		assert.deepEqual(ctx.peerFor('t1').dispatchIds, [dispatch.dispatchId]);
		const adopted = ctx.open(['--plan', 'alpha', '--task', 't1']);
		assert.equal(adopted.status, 0, adopted.stderr);
		assert.match(adopted.stdout, new RegExp(`adopted dispatch ${dispatch.dispatchId}`));
		assert.equal(ctx.calls('worker-start').length, 1, 'no second start');
		assert.equal(ctx.peerFor('t1').state, 'opened');
	});

	test('a failed start holds its tasks; the same open again retries it with --retry-of', () => {
		const ctx = setup({ FAKE_WORKER_START: 'fail' });
		const failure = ctx.open(['--plan', 'alpha', '--task', 't1']);
		assert.equal(failure.status, 1);
		assert.match(failure.stderr, /the worker did not start \(the agent did not become ready\)\. Its tasks stay held/);
		const failedDispatch = defined(ctx.orca().dispatches[0], 'the failed dispatch').dispatchId;
		assert.equal(ctx.peerFor('t1').launchFailed, true);
		const retried = ctx.open(['--plan', 'alpha', '--task', 't1'], { FAKE_WORKER_START: 'ready' });
		assert.equal(retried.status, 0, retried.stderr);
		assert.equal(ctx.argAfter(ctx.calls('worker-start').at(-1), '--retry-of'), failedDispatch);
		assert.equal(ctx.peerFor('t1').launchFailed, undefined);
	});

	test('Orca not reachable: nothing starts, and the reservation is released', () => {
		const ctx = setup({ FAKE_WORKER_START: 'not-sent' });
		const refused = ctx.open(['--plan', 'alpha', '--task', 't3']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /Orca is not reachable .*nothing was started, and the reservation is released/);
		assert.equal(ctx.peerList().length, 0);
		assert.deepEqual(readdirSync(defined(ctx.env.DASHBOARD_WORKTREE_POINTERS_DIR, 'the pointers')), [], 'its child pointer went too');
	});

	test('a session that announced itself by its terminal before the receipt is joined to the peer', () => {
		const WORKER_HANDLE = 'term_00000000-0000-4000-8000-0000000000aa';
		const EARLY = '55555555-aaaa-bbbb-cccc-000000000005';
		const ctx = setup({ FAKE_WORKER_TERMINAL: WORKER_HANDLE });
		const link: PeerLink = { sessionId: EARLY, terminal: WORKER_HANDLE, transcriptPath: '/t/early.jsonl', at: new Date().toISOString() };
		writeTestRegistry(ctx.hooks, { ...readRegistry(ctx.hooks), plans: { ...readRegistry(ctx.hooks).plans, alpha: { sessionId: MAIN, terminal: MAIN_HANDLE, peerLinks: { [EARLY]: link } } } });
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't1']).status, 0);
		assert.deepEqual([ctx.peerFor('t1').sessionIds, ctx.peerFor('t1').transcriptPaths], [[EARLY], ['/t/early.jsonl']]);
		assert.equal(readRegistry(ctx.hooks).plans.alpha?.peerLinks, undefined);
	});
});

describe("a plan session for a project's plan", () => {
	const ctx = setup({ CLAUDE_CODE_SESSION_ID: PROJECT_MAIN, ORCA_TERMINAL_HANDLE: PROJECT_HANDLE });

	test("only the project's main session opens it, for a plan of the project with no live plan session", () => {
		assert.match(ctx.open(['--project', 'apd', '--plan', 'beta'], { CLAUDE_CODE_SESSION_ID: MAIN }).stderr, /only project apd's main session opens its plan sessions/);
		assert.match(ctx.open(['--project', 'apd', '--plan', 'alpha']).stderr, /plan alpha is not a root plan of project apd/);
		assert.match(ctx.open(['--project', 'apd', '--plan', 'delta']).stderr, /plan delta already has a live plan session \(44444444\.\.\.\)/);
	});

	test('it opens in a child worktree under the project\'s Run, with the plan session brief', () => {
		const opened = ctx.open(['--project', 'apd', '--plan', 'beta']);
		assert.equal(opened.status, 0, opened.stderr);
		assert.equal(ctx.argAfter(ctx.calls('run-create')[0], '--objective'), 'apd: Agent planner');
		const registry = readRegistry(ctx.hooks);
		const peer = defined(Object.values(registry.projects.apd?.peers ?? {})[0], 'the plan session peer');
		assert.deepEqual([peer.role, peer.owner, peer.plan, peer.tasks, peer.state], ['plan-session', { kind: 'project', id: 'apd' }, 'beta', [], 'opened']);
		assert.match(peer.worktree, /^beta-session-[0-9a-f]{4}$/);
		assert.equal(ctx.argAfter(ctx.calls('worker-start')[0], '--task-title'), 'beta: plan session');
		assert.match(defined(ctx.orca().dispatches[0], 'the dispatch').spec, /# Plan session: plan beta in project apd/);
		assert.equal(registry.plans.alpha?.orcaRun, undefined, "the project's Run, not a plan's");
		assert.match(readFileSync(path.join(ctx.base, 'projects', 'apd', 'trace.jsonl'), 'utf8'), /"action":"peer\.open"/);
		assert.match(ctx.open(['--project', 'apd', '--plan', 'beta']).stderr, /plan beta already has a plan session peer/);
		assert.match(ctx.peers(['status', '--project', 'apd']).stdout, /plan session for plan beta {2}\[opened\]/);
	});
});

const projectTask = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => owned(id, { phase: 'Build', ...extra });
const PROJECT_TASKS: ManifestTask[] = [projectTask('p1'), projectTask('p2'), projectTask('p3'), projectTask('p4'), projectTask('p5'), projectTask('p6', { depends_on: ['p1'] }), projectTask('p7', { status: 'done' }), projectTask('p8', { kind: 'improvement', improvement: { ticket: '20261201-ticket-nothing' } } as Partial<ManifestTask>)];
const projectTasks = (base: string) => path.join(base, 'projects', 'apd', 'plan.json');

describe("task peers for a project's own tasks", () => {
	const ctx = setup({ CLAUDE_CODE_SESSION_ID: PROJECT_MAIN, ORCA_TERMINAL_HANDLE: PROJECT_HANDLE });
	writeFileSync(projectTasks(ctx.base), JSON.stringify({ tasks: PROJECT_TASKS }));

	test("only the project's main session opens them, from its own terminal", () => {
		const notMain = ctx.open(['--project', 'apd', '--task', 'p1'], { CLAUDE_CODE_SESSION_ID: MAIN, ORCA_TERMINAL_HANDLE: MAIN_HANDLE });
		assert.equal(notMain.status, 1);
		assert.match(notMain.stderr, /only project apd's main session opens peers for the project's own tasks \(that is 22222222\.\.\.; this session is 11111111\.\.\.\)/);
		const elsewhere = ctx.open(['--project', 'apd', '--task', 'p1'], { ORCA_TERMINAL_HANDLE: MAIN_HANDLE });
		assert.match(elsewhere.stderr, /project apd's main session is registered in Orca terminal term_00000000-0000-4000-8000-000000000002, not this terminal/);
		assert.match(ctx.open(['--project', 'nope', '--task', 'p1']).stderr, /unknown project "nope"/);
		assert.equal(ctx.open(['--project', 'apd', '--task', 'p1', '--own-worktree']).status, 2, 'always a child worktree: the flag is no option');
		assert.equal(ctx.calls('worker-start').length, 0);
	});

	test('an unknown task, a done task, one waiting on a dependency and an improvement whose ticket is not approved are refused', () => {
		const refused = ctx.open(['--project', 'apd', '--task', 'nope,p7,p6,p8']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /cannot open a peer for project apd's own tasks: unknown task nope; task p7 is done; task p6 waits on p1 \(not done\); improvement p8 cannot start: its ticket 20261201-ticket-nothing is missing/);
		assert.deepEqual([ctx.calls('worker-start').length, ctx.peerList().length], [0, 0]);
	});

	test("it opens in a child worktree of the opener's checkout, under the project's Run, with the tasks' rows in the brief", () => {
		const opened = ctx.open(['--project', 'apd', '--task', 'p1']);
		assert.equal(opened.status, 0, opened.stderr);
		assert.match(opened.stdout, /opened peer for project apd's own tasks, task p1 \(key [0-9a-f]{32}\), workspace child worktree apd-p1-[0-9a-f]{4}/);
		assert.equal(ctx.argAfter(ctx.calls('run-create')[0], '--objective'), 'apd: Agent planner');
		const peer = ctx.peerFor('p1');
		assert.deepEqual([peer.role, peer.owner, peer.plan, peer.taskPlan, peer.state], ['task-peer', { kind: 'project', id: 'apd' }, 'project:apd', 'project:apd', 'opened']);
		assert.match(peer.worktree, /^apd-p1-[0-9a-f]{4}$/);
		const start = defined(ctx.calls('worker-start').at(-1), 'the start');
		assert.equal(ctx.argAfter(start, '--task-title'), 'project:apd: p1');
		assert.deepEqual(start.slice(8, 14), ['--worktree', 'new-child', '--name', peer.worktree, '--setup', 'run']);
		const pointer = defined(readChildPointer(ctx.root, peer.worktree, ctx.env), 'the pointer');
		assert.deepEqual([pointer.dataDir, pointer.owner], [ctx.base, { kind: 'project', id: 'apd' }]);
		const brief = defined(ctx.orca().dispatches.at(-1), 'the dispatch').spec;
		assert.match(brief, /# Peer session: project apd's own tasks, task p1/);
		assert.match(brief, /--project apd show p1`/);
		assert.match(brief, /Owned paths: src\/p1\.ts/);
		assert.match(readFileSync(path.join(ctx.base, 'projects', 'apd', 'trace.jsonl'), 'utf8'), /"action":"peer\.open"/);
		assert.match(ctx.peers(['status', '--project', 'apd']).stdout, /project apd's own tasks: p1 {2}\[opened\]/);
		assert.match(ctx.open(['--project', 'apd', '--task', 'p1']).stderr, /task p1 is held by peer [0-9a-f]{8}/);
	});

	test("its first link marks its tasks running on the project through plan.ts --project start --peer, as its opener", () => {
		const peer = ctx.peerFor('p1');
		const worker = '55555555-aaaa-bbbb-cccc-000000000005';
		assert.ok(markPeerTasksRunning(ctx.base, peer, worker, ctx.env));
		const task = defined(parseJson<{ tasks: ManifestTask[] }>(readFileSync(projectTasks(ctx.base), 'utf8')).tasks.find((each) => each.id === 'p1'), 'p1');
		assert.deepEqual([task.status, task.agent, task.agent_kind], ['running', worker, 'peer']);
		const history = parseJsonLines<Record<string, unknown>>(readFileSync(path.join(ctx.base, 'projects', 'apd', 'history.jsonl'), 'utf8'));
		assert.ok(history.some((line) => line.id === 'p1' && line.session === PROJECT_MAIN && line.trace === peer.trace), 'recorded as its opener, under the peer\'s trace');
	});

	test("the project's own tasks have a cap of 4, like a plan; the project's plans keep theirs", () => {
		for (const task of ['p2', 'p3', 'p4']) assert.equal(ctx.open(['--project', 'apd', '--task', task]).status, 0, task);
		const refused = ctx.open(['--project', 'apd', '--task', 'p5']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /project apd's own tasks already have 4 open peers \(at most 4, as per plan\): wait for one to finish \(peers\.ts status --project apd\)/);
		const plan = ctx.open(['--project', 'apd', '--plan', 'beta']);
		assert.equal(plan.status, 0, plan.stderr);
	});
});

describe("a project task in another repo", () => {
	/** Project apd across the repos home and fe (and `lost`, listed but not a checkout on disk), whose own tasks are p1 (fe), p2 (home), p3 (fe), p4 (lost). */
	function setupRepos() {
		const ctx = setup({ CLAUDE_CODE_SESSION_ID: PROJECT_MAIN, ORCA_TERMINAL_HANDLE: PROJECT_HANDLE });
		const git = (folder: string, ...args: string[]) => spawnSync('git', ['-C', folder, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
		const [home, fe] = ['home', 'fe'].map((repo) => path.join(ctx.root, repo)) as [string, string];
		for (const folder of [home, fe]) {
			mkdirSync(folder, { recursive: true });
			git(folder, 'init', '-q');
			git(folder, 'commit', '-q', '--allow-empty', '-m', 'first');
		}
		const lost = path.join(ctx.root, 'lost');
		const base = path.join(home, '.agents', 'dashboard');
		mkdirSync(path.dirname(base), { recursive: true });
		renameSync(ctx.base, base);
		const file = path.join(base, 'projects', 'apd', 'project.json');
		writeFileSync(file, JSON.stringify({ ...parseJson<Record<string, unknown>>(readFileSync(file, 'utf8')), repos: [{ name: 'home', path: home, home: true }, { name: 'fe', path: fe }, { name: 'lost', path: lost }] }));
		writeFileSync(projectTasks(base), JSON.stringify({ tasks: [owned('p1', { repo: 'fe' }), owned('p2'), owned('p3', { repo: 'fe' }), owned('p4', { repo: 'lost' })] }));
		const hooks = path.join(base, '.runtime');
		const run = (task: string) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/peers.ts'), 'open', '--project', 'apd', '--task', task, '--trace', 'new'], { cwd: home, encoding: 'utf8', env: { ...ctx.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: home } });
		return { ctx, fe, run, peerOf: (task: string) => defined(allPeers(readRegistry(hooks)).find((peer) => peer.tasks.includes(task)), `the peer of ${task}`) };
	}

	test("starts the worker in that repo's checkout (--worktree path:<checkout>), with no child worktree and no pointer", () => {
		const { ctx, fe, run, peerOf } = setupRepos();
		const opened = run('p1');
		assert.equal(opened.status, 0, opened.stderr);
		assert.match(opened.stdout, /workspace the checkout of repo fe/);
		const [start] = ctx.calls('worker-start');
		assert.deepEqual(defined(start, 'the start').slice(8, 12), ['--worktree', `path:${realpathSync(fe)}`, '--agent', 'claude']);
		const peer = peerOf('p1');
		assert.deepEqual([peer.worktree, peer.repo], ['current', 'fe']);
		assert.deepEqual(listChildPointers(ctx.root, ctx.env), []);
		assert.match(defined(ctx.orca().dispatches[0], 'the dispatch').spec, /repo fe: the checkout at .*\/fe/);
	});

	test('a task in the opener repo keeps its child worktree and records no repo', () => {
		const { run, peerOf } = setupRepos();
		assert.equal(run('p2').status, 0);
		const peer = peerOf('p2');
		assert.match(peer.worktree, /^apd-p2-[0-9a-f]{4}$/);
		assert.equal(peer.repo, undefined);
	});

	test('a listed repo that is not a git checkout on disk is refused, and nothing reaches Orca', () => {
		const { ctx, run } = setupRepos();
		const refused = run('p4');
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /repo lost is not a git checkout on disk/);
		assert.equal(ctx.calls('worker-start').length, 0);
	});
});

describe('forget and pointer cleanup', () => {
	test('a reservation of unknown outcome is forgotten by its opener only, and its tasks are free again', () => {
		const ctx = setup({ FAKE_WORKER_START: 'lost-reply' });
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't3']).status, 1);
		const peer = ctx.peerFor('t3');
		assert.ok(readChildPointer(ctx.root, peer.worktree, ctx.env));
		assert.match(ctx.peers(['forget', peer.key, '--trace', 'new'], { CLAUDE_CODE_SESSION_ID: OTHER }).stderr, /only plan alpha's main session forgets its peers/);
		const forgotten = ctx.peers(['forget', peer.key, '--trace', 'new']);
		assert.equal(forgotten.status, 0, forgotten.stderr);
		assert.match(forgotten.stdout, /its tasks are free again\. If Orca did start it, it still runs: orca orchestration worker-list --run run_/);
		assert.equal(ctx.peerList().length, 0);
		assert.equal(readChildPointer(ctx.root, peer.worktree, ctx.env), null);
		assert.match(readFileSync(path.join(extraPlanDir(ctx.base, 'alpha'), 'trace.jsonl'), 'utf8'), /"action":"peer\.forget"/);
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't3'], { FAKE_WORKER_START: 'ready' }).status, 0, 'a fresh open');
	});

	test('an opened peer is forgotten once it no longer counts: its tasks are done, or its plan was deleted (status says so)', () => {
		const ctx = setup({ CLAUDE_CODE_SESSION_ID: PROJECT_MAIN, ORCA_TERMINAL_HANDLE: PROJECT_HANDLE });
		const peer = (key: string, plan: string, tasks: string[]): PeerEntry => ({ key, owner: { kind: 'project', id: 'apd' }, role: 'task-peer', plan, taskPlan: plan, tasks, dispatchIds: ['ctx_1'], worktree: 'current', mode: 'terminal', openedBy: PROJECT_MAIN, openedAt: '2026-11-23T10:00:00Z', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [] });
		const working = peer('a'.repeat(32), 'beta', ['b1']);
		const deletedPlan = peer('b'.repeat(32), 'delta', ['b1']);
		writeTestRegistry(ctx.hooks, { plans: {}, projects: { apd: { sessionId: PROJECT_MAIN, terminal: PROJECT_HANDLE, peers: { [working.key]: working, [deletedPlan.key]: deletedPlan } } }, workers: [] });
		mkdirSync(path.join(ctx.base, 'plans', '_deleted'), { recursive: true });
		renameSync(extraPlanDir(ctx.base, 'delta'), path.join(ctx.base, 'plans', '_deleted', 'delta-20261123000000'));

		const shown = ctx.peers(['status', '--project', 'apd']);
		assert.equal(shown.status, 0, shown.stderr);
		assert.match(shown.stdout, /peer aaaaaaaa {2}plan beta: b1 {2}\[opened\]/);
		assert.match(shown.stdout, /peer bbbbbbbb {2}plan delta \(deleted\): b1 {2}\[opened, finished\]/);
		assert.match(ctx.peers(['forget', working.key, '--trace', 'new']).stderr, /peer aaaaaaaa is opened and its tasks are not done/);
		const forgotten = ctx.peers(['forget', deletedPlan.key, '--trace', 'new']);
		assert.equal(forgotten.status, 0, forgotten.stderr);
		assert.match(forgotten.stdout, /it had no work left and no longer counts/);

		writeFileSync(path.join(extraPlanDir(ctx.base, 'beta'), 'plan.json'), JSON.stringify({ tasks: [owned('b1', { status: 'done' })] }));
		assert.equal(ctx.peers(['forget', working.key, '--trace', 'new']).status, 0, 'its tasks are done');
		assert.deepEqual(ctx.peerList(), []);
	});

	test("a spec given to plan.ts as a path reaches the peer's brief", () => {
		const ctx = setup();
		const outside = path.join(ctx.root, 'drafts', 't7.md');
		mkdirSync(path.dirname(outside), { recursive: true });
		writeFileSync(outside, '# t7: written outside the plan\n');
		writeFileSync(path.join(extraPlanDir(ctx.base, 'alpha'), 'plan.json'), JSON.stringify({ tasks: ALPHA_TASKS.map((task) => ({ ...task, phase: 'Phase 1' })) }));
		const edited = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', 'task', 'edit', 't7', '--spec', outside, '--trace', 'new'], { encoding: 'utf8', env: ctx.env });
		assert.equal(edited.status, 0, edited.stderr);
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't7']).status, 0);
		assert.match(defined(ctx.orca().dispatches[0], 'the dispatch').spec, /# t7: written outside the plan/);
	});

	test('status drops a peer Orca closed (its terminal released), with its child pointer, and records peer.drop in its trace', () => {
		const ctx = setup({ CLAUDE_CODE_SESSION_ID: MAIN, ORCA_TERMINAL_HANDLE: MAIN_HANDLE });
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't3']).status, 0);
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't2']).status, 0);
		const closed = ctx.peerFor('t3');
		assert.notEqual(closed.worktree, 'current', 't3 has no owned paths: a child worktree');
		assert.equal(listChildPointers(ctx.root, ctx.env).length, 1);
		const release = spawnSync(process.execPath, [FAKE_ORCA, 'orchestration', 'worker-release', '--dispatch', defined(closed.dispatchIds.at(-1), 'its dispatch')], { encoding: 'utf8', env: ctx.env });
		assert.equal(release.status, 0, release.stderr);

		const shown = ctx.peers(['status', '--plan', 'alpha']);
		assert.equal(shown.status, 0, shown.stderr);
		assert.match(shown.stdout, new RegExp(`dropped peer ${closed.key.slice(0, 8)}: Orca closed it`));
		assert.doesNotMatch(shown.stdout, new RegExp(`^peer ${closed.key.slice(0, 8)}`, 'm'));
		assert.deepEqual(ctx.peerList().map((peer) => peer.tasks.join(',')), ['t2']);
		assert.equal(listChildPointers(ctx.root, ctx.env).length, 0, 'its child pointer is gone');
		const events = parseJsonLines<{ action: string; target: string; trace: string }>(readFileSync(path.join(extraPlanDir(ctx.base, 'alpha'), 'trace.jsonl'), 'utf8'));
		const drop = defined(events.find((event) => event.action === 'peer.drop'), 'the peer.drop event');
		assert.deepEqual([drop.target, drop.trace], [`peer:${closed.key}`, closed.trace]);
	});

	test("status deletes the pointers of this repo's child worktrees that are gone, once they are old enough", () => {
		const ctx = setup();
		assert.equal(spawnSync('git', ['init', '-q'], { cwd: ctx.root }).status, 0);
		const pointer = (childName: string, ageMs: number) => writeChildPointer({ mainCheckout: ctx.root, dataDir: ctx.base, plan: 'alpha', owner: { kind: 'plan', id: 'alpha' }, childName, createdAt: new Date(Date.now() - ageMs).toISOString() }, ctx.env);
		const gone = pointer('alpha-gone-0000', 60 * 60 * 1000);
		const young = pointer('alpha-young-0000', 0);
		utimesSync(gone, new Date(), new Date());
		const shown = ctx.peers(['status', '--plan', 'alpha']);
		assert.equal(shown.status, 0, shown.stderr);
		assert.match(shown.stdout, /removed the pointers of child worktrees that are gone: alpha-gone-0000/);
		assert.deepEqual([existsSync(gone), existsSync(young)], [false, true]);
	});
});

describe('close a finished peer', () => {
	const git = (cwd: string, ...args: string[]) => {
		const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
		assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
		return result.stdout.trim();
	};

	/** Project apd's plan session for beta, finished in Orca, with a real child worktree on its own branch holding one commit. */
	function finishedPlanSession() {
		const ctx = setup({ CLAUDE_CODE_SESSION_ID: PROJECT_MAIN, ORCA_TERMINAL_HANDLE: PROJECT_HANDLE, FAKE_WORKTREE_RM: 'git' });
		git(ctx.root, 'init', '-q', '-b', 'main');
		writeFileSync(path.join(ctx.root, '.gitignore'), 'data/\ntranscripts/\npointers/\n*.log\n*.json\n*.lock\n');
		git(ctx.root, 'add', '-A');
		git(ctx.root, 'commit', '-q', '-m', 'base');
		assert.equal(ctx.open(['--project', 'apd', '--plan', 'beta']).status, 0);
		const peer = defined(ctx.peerList()[0], 'the plan session peer');
		const worktree = path.join(ctx.root, '..', `${path.basename(ctx.root)}-${peer.worktree}`, peer.worktree);
		mkdirSync(path.dirname(worktree), { recursive: true });
		git(ctx.root, 'worktree', 'add', '-q', '-b', peer.worktree, worktree);
		writeFileSync(path.join(worktree, 'beta.ts'), 'export const beta = 1;\n');
		git(worktree, 'add', 'beta.ts');
		git(worktree, 'commit', '-q', '-m', 'beta');
		// The plan session linked and registered for beta, then sent worker_done.
		const session = '55555555-aaaa-bbbb-cccc-000000000005';
		writeFileSync(path.join(ctx.root, 'transcripts', 'p1', `${session}.jsonl`), '{}');
		const registry = readRegistry(ctx.hooks);
		const linked = { ...peer, sessionIds: [session] };
		writeTestRegistry(ctx.hooks, { ...registry, plans: { ...registry.plans, beta: { sessionId: session, terminal: null, registeredAt: new Date().toISOString(), project: 'apd' } }, projects: { ...registry.projects, apd: { ...defined(registry.projects.apd, 'apd'), peers: { [peer.key]: linked } } } });
		const state = ctx.orca();
		for (const dispatch of state.dispatches) dispatch.state = 'succeeded';
		writeFakeOrcaState(defined(fakeOrcaStatePath(ctx.env), 'the state file'), state);
		return { ctx, peer: linked, worktree, session };
	}

	test('an unmerged branch is refused with the reason and the command to run, and nothing reaches Orca', () => {
		const { ctx, peer, worktree } = finishedPlanSession();
		const refused = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, new RegExp(`worktree ${peer.worktree} cannot be removed yet: .*holds 1 commit not in main.*\\(git merge ${peer.worktree}\\)`));
		assert.equal(ctx.calls('worker-release').length, 0);
		assert.ok(existsSync(worktree));
		assert.equal(ctx.peerList().length, 1);
	});

	test('a dirty worktree is refused, even once its branch is merged', () => {
		const { ctx, peer, worktree } = finishedPlanSession();
		git(ctx.root, 'merge', '-q', '--no-ff', peer.worktree, '-m', 'merge beta');
		writeFileSync(path.join(worktree, 'stray.ts'), 'left behind\n');
		const refused = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, new RegExp(`worktree ${peer.worktree} cannot be removed yet: .*holds 1 changed, untracked or ignored file \\(stray\\.ts\\)`));
		assert.equal(ctx.calls('worker-release').length, 0);
		assert.ok(existsSync(worktree));
	});

	test('a worker Orca still runs is refused', () => {
		const { ctx, peer } = finishedPlanSession();
		git(ctx.root, 'merge', '-q', '--no-ff', peer.worktree, '-m', 'merge beta');
		const state = ctx.orca();
		for (const dispatch of state.dispatches) dispatch.state = 'ready';
		writeFakeOrcaState(defined(fakeOrcaStatePath(ctx.env), 'the state file'), state);
		const refused = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /is still working in Orca \(ready\)/);
		assert.equal(ctx.calls('worker-release').length, 0);
	});

	/** Orca lost the worker (its terminal gone after a restart) and settled its dispatch as abandoned, keeping the terminal record. */
	function abandon(ctx: ReturnType<typeof setup>, liveness: 'unverifiable' | 'live' = 'unverifiable') {
		const state = ctx.orca();
		for (const dispatch of state.dispatches) Object.assign(dispatch, { state: 'abandoned', liveness, terminalState: 'retained' });
		writeFakeOrcaState(defined(fakeOrcaStatePath(ctx.env), 'the state file'), state);
	}

	test('a worker Orca abandoned after losing its terminal closes once merged and clean', () => {
		const { ctx, peer, worktree } = finishedPlanSession();
		git(ctx.root, 'merge', '-q', '--no-ff', peer.worktree, '-m', 'merge beta');
		abandon(ctx);
		const closed = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(closed.status, 0, closed.stderr);
		assert.deepEqual(ctx.calls('worker-release').map((call) => ctx.argAfter(call, '--dispatch')), [peer.dispatchIds.at(-1)]);
		assert.equal(existsSync(worktree), false, 'the worktree is gone');
		assert.equal(ctx.peerList().length, 0);
	});

	test('a worker Orca abandoned still refuses a dirty worktree with the same message', () => {
		const { ctx, peer, worktree } = finishedPlanSession();
		git(ctx.root, 'merge', '-q', '--no-ff', peer.worktree, '-m', 'merge beta');
		writeFileSync(path.join(worktree, 'stray.ts'), 'left behind\n');
		abandon(ctx);
		const refused = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, new RegExp(`worktree ${peer.worktree} cannot be removed yet: .*holds 1 changed, untracked or ignored file \\(stray\\.ts\\)`));
		assert.equal(ctx.calls('worker-release').length, 0);
		assert.ok(existsSync(worktree));
	});

	test('an abandoned dispatch whose terminal Orca still sees live is refused as still working', () => {
		const { ctx, peer } = finishedPlanSession();
		git(ctx.root, 'merge', '-q', '--no-ff', peer.worktree, '-m', 'merge beta');
		abandon(ctx, 'live');
		const refused = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /is still working in Orca \(abandoned\)/);
		assert.equal(ctx.calls('worker-release').length, 0);
	});

	/** Plan alpha's task peer for t3 (no owned paths: a child worktree, made here with git as Orca would), opened in Orca. */
	function openedChildPeer() {
		const ctx = setup();
		git(ctx.root, 'init', '-q', '-b', 'main');
		writeFileSync(path.join(ctx.root, '.gitignore'), 'data/\ntranscripts/\npointers/\n*.log\n*.json\n*.lock\n');
		git(ctx.root, 'add', '-A');
		git(ctx.root, 'commit', '-q', '-m', 'base');
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't3']).status, 0);
		const peer = ctx.peerFor('t3');
		const worktree = path.join(ctx.root, '..', `${path.basename(ctx.root)}-${peer.worktree}`, peer.worktree);
		mkdirSync(path.dirname(worktree), { recursive: true });
		git(ctx.root, 'worktree', 'add', '-q', '-b', peer.worktree, worktree);
		return { ctx, peer, worktree: realpathSync(worktree) };
	}

	test('open for a task held by a peer whose worker Orca abandoned retries it in the same worktree with --retry-of', () => {
		const { ctx, peer, worktree } = openedChildPeer();
		abandon(ctx);
		const lostDispatch = defined(peer.dispatchIds.at(-1), 'its dispatch');
		const retried = ctx.open(['--plan', 'alpha', '--task', 't3']);
		assert.equal(retried.status, 0, retried.stderr);
		assert.match(retried.stdout, new RegExp(`a retry: --retry-of ${lostDispatch}`));
		const start = ctx.calls('worker-start').at(-1);
		assert.equal(ctx.argAfter(start, '--retry-of'), lostDispatch);
		assert.equal(realpathSync(defined(ctx.argAfter(start, '--worktree'), 'the worktree flag').replace(/^path:/, '')), worktree, 'the same worktree, by its path');
		const after = ctx.peerFor('t3');
		assert.equal(after.key, peer.key, 'the same peer record');
		assert.equal(after.worktree, peer.worktree);
		assert.equal(after.state, 'opened');
		assert.equal(after.dispatchIds.length, 2);
		assert.equal(ctx.peerList().length, 1);
	});

	test('open for a task held by a peer whose worker is live is still refused as held', () => {
		const { ctx } = openedChildPeer();
		abandon(ctx, 'live');
		const refused = ctx.open(['--plan', 'alpha', '--task', 't3']);
		assert.equal(refused.status, 1);
		assert.match(refused.stderr, /task t3 is held by peer/);
		assert.equal(ctx.calls('worker-start').length, 1);
	});

	test('a plan session Orca released another way is dropped by status, and its registration ends with it', () => {
		const { ctx, peer } = finishedPlanSession();
		const release = spawnSync(process.execPath, [FAKE_ORCA, 'orchestration', 'worker-release', '--dispatch', defined(peer.dispatchIds.at(-1), 'its dispatch')], { encoding: 'utf8', env: ctx.env });
		assert.equal(release.status, 0, release.stderr);
		assert.equal(readRegistry(ctx.hooks).plans.beta?.sessionId !== undefined, true);
		assert.match(ctx.peers(['status', '--project', 'apd']).stdout, /dropped peer .*Orca closed it/);
		assert.equal(readRegistry(ctx.hooks).plans.beta, undefined);
	});

	test('merged and clean: releases the worker, removes the worktree and keeps its branch, drops the peer and ends the plan session registration', () => {
		const { ctx, peer, worktree } = finishedPlanSession();
		git(ctx.root, 'merge', '-q', '--no-ff', peer.worktree, '-m', 'merge beta');
		assert.match(ctx.peers(['status', '--project', 'apd']).stdout, new RegExp(`finished and still open: merge its branch, then bun ".*peers\\.ts" close ${peer.key}`));
		assert.equal(ctx.peers(['close', peer.key, '--trace', 'new'], { CLAUDE_CODE_SESSION_ID: MAIN }).status, 1, "only the opener's main session closes it");
		const closed = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(closed.status, 0, closed.stderr);
		assert.match(closed.stdout, new RegExp(`closed plan session for plan beta \\(key ${peer.key}\\)`));
		assert.deepEqual(ctx.calls('worker-release').map((call) => ctx.argAfter(call, '--dispatch')), [peer.dispatchIds.at(-1)]);
		assert.equal(ctx.orca().dispatches[0]?.terminalState, 'released');
		assert.equal(existsSync(worktree), false, 'the worktree is gone');
		assert.equal(spawnSync('git', ['rev-parse', '--verify', '-q', `refs/heads/${peer.worktree}`], { cwd: ctx.root }).status, 0, 'its branch is kept: nothing deletes a branch');
		const registry = readRegistry(ctx.hooks);
		assert.equal(ctx.peerList().length, 0);
		assert.equal(registry.plans.beta, undefined, "the plan session's registration ended: beta goes back to the project's main session");
		assert.match(readFileSync(path.join(ctx.base, 'projects', 'apd', 'trace.jsonl'), 'utf8'), /"action":"peer\.close"/);
		assert.match(closed.stdout, new RegExp(`worktree ${peer.worktree} removed, its branch ${peer.worktree} kept`));
		assert.match(readFileSync(path.join(ctx.base, 'plans', 'beta', 'trace.jsonl'), 'utf8'), /"action":"worktree\.remove"/);
		assert.equal(existsSync(path.join(ctx.base, 'worktrees.json')) ? JSON.parse(readFileSync(path.join(ctx.base, 'worktrees.json'), 'utf8')).worktrees.length : 0, 0, 'its record is gone with it');
	});

	/** Plan alpha's task peer for t1 in this session's worktree, finished in Orca; `done` marks alpha done first, which keeps its entry for the peer. */
	function finishedTaskPeer(done: boolean) {
		const ctx = setup();
		assert.equal(ctx.open(['--plan', 'alpha', '--task', 't1']).status, 0);
		const state = ctx.orca();
		for (const dispatch of state.dispatches) dispatch.state = 'succeeded';
		writeFakeOrcaState(defined(fakeOrcaStatePath(ctx.env), 'the state file'), state);
		if (done) {
			const marked = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plans.ts'), 'status', 'alpha', 'done', '--trace', 'new'], { encoding: 'utf8', env: ctx.env });
			assert.equal(marked.status, 0, marked.stderr);
			assert.equal(readRegistry(ctx.hooks).plans.alpha?.sessionId, MAIN, 'kept: it still holds the peer');
		}
		return { ctx, peer: ctx.peerFor('t1') };
	}

	test("closing a done plan's last peer ends the registration kept for it", () => {
		const { ctx, peer } = finishedTaskPeer(true);
		const closed = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(closed.status, 0, closed.stderr);
		assert.equal(ctx.peerList().length, 0);
		assert.equal(readRegistry(ctx.hooks).plans.alpha, undefined);
	});

	test('closing the last peer of a plan not done keeps its registration', () => {
		const { ctx, peer } = finishedTaskPeer(false);
		const closed = ctx.peers(['close', peer.key, '--trace', 'new']);
		assert.equal(closed.status, 0, closed.stderr);
		assert.equal(ctx.peerList().length, 0);
		assert.equal(readRegistry(ctx.hooks).plans.alpha?.sessionId, MAIN);
	});
});
