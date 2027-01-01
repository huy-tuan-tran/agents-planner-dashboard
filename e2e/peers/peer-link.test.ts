// Linking a peer to its chat through the real prompt hook (remind.ts), peers.ts joining a session that announced itself before the receipt, the
// resume line MAIN gets from SessionStart and its reminder (also after a takeover), and SessionStart starting no server inside a child worktree
// that has a pointer. The rules alone are in packages/core/test/peers/peer-link.test.ts and apps/hooks/test/peers/peer-lines.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { registeringAs } from '@agent-planner/test-support/register-env.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { readDaemonInfo } from '@agent-planner/core/integrations/daemon.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { STALE_AFTER_MS, peerByKey, processRunning, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { writeChildPointer } from '@agent-planner/core/storage/worktree-pointer.ts';
import { fakeOrcaStatePath, writeFakeOrcaState } from '@agent-planner/test-support/fake-orca.ts';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE_ORCA = path.join(dashboardDir, 'packages', 'test-support', 'fake-orca.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-peer-link-'));
const serversToStop: number[] = [];
afterAll(() => {
	for (const pid of serversToStop) if (processRunning(pid)) process.kill(pid, 'SIGTERM');
	rmSync(tmp, { recursive: true, force: true });
});

const MAIN = '11111111-aaaa-bbbb-cccc-000000000001';
const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const NEWCOMER = '99999999-aaaa-bbbb-cccc-000000000009';
const worker = (index: number) => `3333333${index}-aaaa-bbbb-cccc-00000000000${index}`;
const MAIN_HANDLE = 'term_00000000-0000-4000-8000-000000000001';
const PROJECT_HANDLE = 'term_00000000-0000-4000-8000-000000000002';
const handle = (index: number) => `term_00000000-0000-4000-8000-0000000000a${index}`;
const PANE = '7bb3d851-436a-4a30-ac8c-27cdba78581a:b8d3fddc-82d6-47aa-ad14-55f0ddcc2a6b';
const T1_KEY = 'a1'.repeat(16);
const T2_KEY = 'a2'.repeat(16);
const PLAN_KEY = 'b1'.repeat(16);
const RUN = 'run_0123456789ab';
const TRACE = 'tr_peerlink01';

const preamble = (body: string, { task = 'task_ffffffffffff', coordinator = MAIN_HANDLE } = {}) =>
	`Please carry out this task from my Orca coordinator by following the brief I pasted below.\n<pasted_content>\nYou are working inside Orca, a multi-agent IDE. You are a dispatched worker.\nYour coordinator's terminal handle is: ${coordinator}\nYour task ID is: ${task}\n\`\`\`sh\norca orchestration send --type worker_done\n\`\`\`\n=== TASK ===\n${body}\n</pasted_content>`;
const peer = (key: string, extra: Partial<PeerEntry> = {}): PeerEntry => ({ key, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: ['ctx_0000000000a1'], orcaTask: 'task_0000000000a1', worktree: 'current', mode: 'terminal', openedBy: MAIN, openedAt: new Date().toISOString(), trace: TRACE, state: 'opened', sessionIds: [], terminal: handle(1), transcriptPaths: [], ...extra });
const tasks: ManifestTask[] = ['t1', 't2', 't3'].map((id) => ({ id, status: 'pending', title: id, phase: 'p1', owned_paths: [`src/${id}.ts`] }));

/** Plan alpha (MAIN's, with task peers for t1 and t2 in Orca run RUN) and plan beta in project apd (whose main session opened beta's plan session). */
function setup() {
	const root = mkdtempSync(path.join(tmp, 'case-'));
	const base = path.join(root, 'data');
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(root, 'transcripts', 'p1');
	mkdirSync(transcripts, { recursive: true });
	writeFileSync(path.join(createPlan(base, { id: 'alpha', title: 'Alpha' }), 'plan.json'), JSON.stringify({ tasks }));
	writeFileSync(path.join(createPlan(base, { id: 'beta', title: 'Beta' }), 'plan.json'), JSON.stringify({ tasks: [{ id: 'b1', status: 'pending', title: 'b1' }] }));
	createProject(base, { id: 'apd', title: 'Agent planner', session: 'sess-1', trace: 'tr_abcdefgh1' });
	addPlans(base, 'apd', ['beta'], { session: 'sess-1', trace: 'tr_abcdefgh1' });
	const transcript = (sessionId: string, ageMs = 0) => {
		const file = path.join(transcripts, `${sessionId}.jsonl`);
		writeFileSync(file, '{}\n');
		const when = new Date(Date.now() - ageMs);
		utimesSync(file, when, when);
		return file;
	};
	for (const session of [MAIN, PROJECT_MAIN]) transcript(session);
	writeTestRegistry(hooks, {
		plans: { alpha: { sessionId: MAIN, terminal: MAIN_HANDLE, orcaRun: RUN, peers: { [T1_KEY]: peer(T1_KEY), [T2_KEY]: peer(T2_KEY, { tasks: ['t2'], orcaTask: 'task_0000000000a2', terminal: handle(2), dispatchIds: ['ctx_0000000000a2'] }) } } },
		projects: { apd: { sessionId: PROJECT_MAIN, terminal: PROJECT_HANDLE, orcaRun: 'run_aaaaaaaaaaaa', peers: { [PLAN_KEY]: peer(PLAN_KEY, { owner: { kind: 'project', id: 'apd' }, role: 'plan-session', plan: 'beta', taskPlan: 'beta', tasks: [], orcaTask: 'task_0000000000b1', terminal: handle(9) }) } } },
		workers: [],
	});
	const env: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_PROJECTS_DIR: path.dirname(transcripts), DASHBOARD_REPO_ROOT: root, AGENT_PLANNER_PROJECT: root, CLAUDE_CODE_SESSION_ID: '', ORCA_TERMINAL_HANDLE: '', ORCA_AGENT_PANE: '', DASHBOARD_ORCA_BIN: FAKE_ORCA, FAKE_LOG: path.join(root, 'orca.log'), DASHBOARD_WORKTREE_POINTERS_DIR: path.join(root, 'pointers') };
	/** One prompt from `sessionId`, sent from the terminal `terminal` (an Orca worker's, or none). */
	const prompt = (sessionId: string, text: string, terminal = '') => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/hooks/remind.ts')], { input: JSON.stringify({ session_id: sessionId, prompt: text, transcript_path: path.join(transcripts, `${sessionId}.jsonl`) }), encoding: 'utf8', env: { ...env, ORCA_TERMINAL_HANDLE: terminal, ORCA_AGENT_PANE: terminal ? PANE : '' } });
	const cli = (script: string, args: string[], more: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { encoding: 'utf8', env: registeringAs(args, { ...env, ...more }) });
	const task = (id: string) => defined(parseJson<PlanManifest>(readFileSync(path.join(extraPlanDir(base, 'alpha'), 'plan.json'), 'utf8')).tasks.find((row) => row.id === id), `task ${id}`);
	const traces = () => readFileSync(path.join(extraPlanDir(base, 'alpha'), 'trace.jsonl'), 'utf8').trim().split('\n').map((line) => parseJson<{ action: string; session: string; trace: string; detail?: string }>(line));
	const peerOf = (key: string) => defined(peerByKey(readRegistry(hooks), key), `peer ${key}`);
	return { root, base, hooks, env, transcript, prompt, cli, task, traces, peerOf };
}

describe('the prompt hook links a peer to its chat', () => {
	const ctx = setup();

	test('the marker links it, before the known-worker exit, and its first prompt marks its tasks running as its opener', () => {
		const first = worker(1);
		writeTestRegistry(ctx.hooks, { ...readRegistry(ctx.hooks), workers: [first] });
		const linked = ctx.prompt(first, preamble(`[agent-planner peer ${T1_KEY}]\n# Peer session: plan alpha, task t1`, { task: 'task_0000000000a1' }), handle(1));
		assert.equal(linked.status, 0, linked.stderr);
		assert.match(linked.stdout, /^\[agent-planner peer a1a1a1a1\] You are a peer session of plan alpha, task t1, opened by plan alpha's main session/);
		const peerNow = ctx.peerOf(T1_KEY);
		assert.deepEqual([peerNow.sessionIds, peerNow.terminal, peerNow.pane, peerNow.transcriptPaths.length], [[first], handle(1), PANE, 1]);
		const t1 = ctx.task('t1');
		assert.deepEqual([t1.status, t1.agent, t1.agent_kind], ['running', first, 'peer']);
		const events = ctx.traces();
		assert.ok(events.some((event) => event.action === 'peer.link' && event.session === MAIN && event.trace === TRACE && /by marker/.test(event.detail ?? '')));
		assert.ok(events.some((event) => event.action === 'plan.edit' && event.detail === 'start t1' && event.session === MAIN && event.trace === TRACE), 'plan.ts start ran as the opener, in the peer trace');
	});

	test('a later prompt of the linked session gets the same line and links nothing again', () => {
		const before = ctx.traces().length;
		assert.match(ctx.prompt(worker(1), 'go on', handle(1)).stdout, /You are a peer session of plan alpha, task t1/);
		assert.equal(ctx.traces().length, before);
	});

	test("Orca's task id links a worker whose prompt has no marker", () => {
		const linked = ctx.prompt(worker(2), preamble('a brief from an older peers.ts', { task: 'task_0000000000a2' }), handle(5));
		assert.match(linked.stdout, /task t2/);
		assert.deepEqual(ctx.peerOf(T2_KEY).sessionIds, [worker(2)]);
		assert.equal(ctx.task('t2').agent, worker(2));
	});

	test('a follow-up Orca could not resume: a new session in the same terminal is linked by it, and becomes the task\'s agent', () => {
		const followUp = worker(3);
		assert.match(ctx.prompt(followUp, 'Orca follow-up: fix the failing test', handle(1)).stdout, /task t1/);
		assert.deepEqual(ctx.peerOf(T1_KEY).sessionIds, [worker(1), followUp]);
		assert.equal(ctx.task('t1').agent, followUp);
		assert.ok(ctx.traces().some((event) => event.action === 'peer.link' && /by terminal/.test(event.detail ?? '')));
	});

	test('a worker that names no peer stays silent and is marked a worker; the main session is never linked', () => {
		const plain = worker(4);
		const silent = ctx.prompt(plain, preamble('some other brief', { coordinator: 'term_00000000-0000-4000-8000-0000000000ff' }), handle(4));
		assert.deepEqual([silent.stdout, readRegistry(ctx.hooks).workers.includes(plain)], ['', true]);
		assert.equal(readRegistry(ctx.hooks).plans.alpha?.peerLinks, undefined, 'its coordinator is no owner here: nothing parked');
		const main = ctx.prompt(MAIN, `please look at this brief: [agent-planner peer ${T2_KEY}]`, MAIN_HANDLE);
		assert.match(main.stdout, /\[dashboard sync: plan "alpha"\]/);
		assert.ok(!ctx.peerOf(T2_KEY).sessionIds.includes(MAIN));
	});

	test("a plan session peer becomes its plan's session and gets the plan's own reminder", () => {
		const planSession = worker(6);
		const linked = ctx.prompt(planSession, preamble(`[agent-planner peer ${PLAN_KEY}]\n# Plan session: plan beta in project apd`, { task: 'task_0000000000b1', coordinator: PROJECT_HANDLE }), handle(9));
		assert.equal(linked.status, 0, linked.stderr);
		assert.match(linked.stdout, /\[agent-planner peer b1b1b1b1\] This session is now plan beta's plan session in project apd/);
		assert.match(linked.stdout, /\[dashboard sync: plan "beta"\]/);
		const beta = defined(readRegistry(ctx.hooks).plans.beta, 'the plan session');
		assert.deepEqual([beta.sessionId, beta.project, beta.terminal], [planSession, 'apd', handle(9)]);
		assert.deepEqual(ctx.peerOf(PLAN_KEY).sessionIds, [planSession]);
		assert.ok(!readRegistry(ctx.hooks).workers.includes(planSession));
	});
});

test('a session that announced itself before its receipt is joined by peers.ts open, and its tasks are marked running', () => {
	const ctx = setup();
	writeTestRegistry(ctx.hooks, { plans: { alpha: { sessionId: MAIN, terminal: MAIN_HANDLE } }, projects: {}, workers: [] });
	const opener = { CLAUDE_CODE_SESSION_ID: MAIN, ORCA_TERMINAL_HANDLE: MAIN_HANDLE };
	assert.equal(ctx.cli('apps/cli/peers.ts', ['open', '--plan', 'alpha', '--task', 't1', '--trace', 'new'], opener).status, 0, 'the first open makes the Run');
	const early = worker(5);
	const parked = ctx.prompt(early, preamble('a worker whose receipt is not recorded yet', { task: 'task_00000000ee05' }), handle(5));
	assert.equal(parked.stdout, '');
	assert.ok(readRegistry(ctx.hooks).plans.alpha?.peerLinks?.[early], 'parked on the owner whose main session coordinates it');
	const opened = ctx.cli('apps/cli/peers.ts', ['open', '--plan', 'alpha', '--task', 't3', '--trace', 'new'], { ...opener, FAKE_WORKER_TERMINAL: handle(5) });
	assert.equal(opened.status, 0, opened.stderr);
	const joined = defined(Object.values(readRegistry(ctx.hooks).plans.alpha?.peers ?? {}).find((each) => each.tasks.includes('t3')), 'the t3 peer');
	assert.deepEqual(joined.sessionIds, [early]);
	assert.equal(readRegistry(ctx.hooks).plans.alpha?.peerLinks, undefined);
	assert.deepEqual([ctx.task('t3').status, ctx.task('t3').agent], ['running', early]);
	assert.ok(ctx.traces().some((event) => event.action === 'peer.link' && /by receipt/.test(event.detail ?? '')));
});

test("a plan session that announced itself before its receipt is no plain worker once joined: its next prompt gets the plan's reminder", () => {
	const ctx = setup();
	writeTestRegistry(ctx.hooks, { plans: {}, projects: { apd: { sessionId: PROJECT_MAIN, terminal: PROJECT_HANDLE, orcaRun: 'run_aaaaaaaaaaaa' } }, workers: [] });
	writeFakeOrcaState(defined(fakeOrcaStatePath(ctx.env), 'the fake state'), { runs: [{ runId: 'run_aaaaaaaaaaaa', objective: 'apd: Agent planner', boundTo: PROJECT_HANDLE }], dispatches: [] });
	const planSession = worker(7);
	const early = ctx.prompt(planSession, preamble('a plan session whose receipt is not recorded yet', { task: 'task_00000000ee07', coordinator: PROJECT_HANDLE }), handle(7));
	assert.equal(early.stdout, '');
	assert.ok(readRegistry(ctx.hooks).workers.includes(planSession), 'first seen as a plain worker');
	const opened = ctx.cli('apps/cli/peers.ts', ['open', '--project', 'apd', '--plan', 'beta', '--trace', 'new'], { CLAUDE_CODE_SESSION_ID: PROJECT_MAIN, ORCA_TERMINAL_HANDLE: PROJECT_HANDLE, FAKE_WORKER_TERMINAL: handle(7) });
	assert.equal(opened.status, 0, opened.stderr);
	const registry = readRegistry(ctx.hooks);
	assert.deepEqual([registry.plans.beta?.sessionId, registry.plans.beta?.project, registry.workers.includes(planSession)], [planSession, 'apd', false]);
	assert.match(ctx.prompt(planSession, 'go on', handle(7)).stdout, /\[dashboard sync: plan "beta"\]/);
});

describe('the resume line', () => {
	// A stand-in that answers /api/health, so SessionStart finds the dashboard up and starts nothing.
	let stub: ReturnType<typeof Bun.serve> | undefined;
	let port = 0;
	beforeAll(async () => {
		port = await freePort();
		stub = Bun.serve({ port, hostname: '127.0.0.1', fetch: () => new Response('{}') });
	});
	afterAll(() => stub?.stop(true));
	const sessionStart = (env: NodeJS.ProcessEnv, sessionId: string) =>
		new Promise<string>((resolve) => {
			const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/hooks/session-start.ts')], { env: { ...env, DASHBOARD_PORT: String(port) } });
			let out = '';
			child.stdout.on('data', (chunk: Buffer) => {
				out += chunk.toString('utf8');
			});
			child.on('close', () => resolve(out));
			child.stdin.end(JSON.stringify({ session_id: sessionId, source: 'compact' }));
		});
	const RESUME = new RegExp(`\\[dashboard\\] Plan alpha's peers run in Orca run ${RUN} \\(task peers: alpha t1; alpha t2\\): run \`orca orchestration run-use --id ${RUN}\`, then \`orca orchestration worker-list --run ${RUN}\`, and follow each \`next\``);

	test("MAIN's SessionStart names the Run and the two commands; its reminder says it once", async () => {
		const ctx = setup();
		assert.match(await sessionStart(ctx.env, MAIN), RESUME);
		assert.match(ctx.prompt(MAIN, 'hi', MAIN_HANDLE).stdout, RESUME);
		assert.doesNotMatch(ctx.prompt(MAIN, 'again', MAIN_HANDLE).stdout, RESUME);
		assert.match(await sessionStart(ctx.env, PROJECT_MAIN), /\[dashboard\] Project apd's peers run in Orca run run_aaaaaaaaaaaa \(plan sessions: beta\)/);
	});

	test('after a takeover the new main session gets it; with every task done nobody does', async () => {
		const ctx = setup();
		ctx.transcript(MAIN, STALE_AFTER_MS + 60000);
		ctx.transcript(NEWCOMER);
		assert.equal(ctx.cli('apps/hooks/remind.ts', ['--register-main', '--plan', 'alpha', '--session', NEWCOMER]).status, 0);
		assert.equal(readRegistry(ctx.hooks).plans.alpha?.orcaRun, RUN, 'the takeover keeps the Run');
		assert.match(await sessionStart(ctx.env, NEWCOMER), RESUME);
		writeFileSync(path.join(extraPlanDir(ctx.base, 'alpha'), 'plan.json'), JSON.stringify({ tasks: tasks.map((row) => ({ ...row, status: 'done' })) }));
		assert.doesNotMatch(await sessionStart(ctx.env, NEWCOMER), /peers run in Orca run/);
	});
});

test('SessionStart starts no dashboard inside a child worktree that has a pointer; without the pointer it would', async () => {
	const ctx = setup();
	const repo = path.join(ctx.root, 'repo');
	const child = path.join(ctx.root, 'alpha-t1-3f2a');
	const gitdir = path.join(repo, '.git', 'worktrees', 'alpha-t1-3f2a');
	mkdirSync(gitdir, { recursive: true });
	mkdirSync(child, { recursive: true });
	writeFileSync(path.join(child, '.git'), `gitdir: ${gitdir}\n`);
	writeFileSync(path.join(gitdir, 'commondir'), '../..\n');
	const pointer = writeChildPointer({ mainCheckout: repo, dataDir: ctx.base, plan: 'alpha', owner: { kind: 'plan', id: 'alpha' }, childName: 'alpha-t1-3f2a', createdAt: new Date().toISOString() }, ctx.env);
	const port = await freePort();
	const start = () => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/hooks/session-start.ts')], { cwd: child, input: JSON.stringify({ session_id: worker(1) }), encoding: 'utf8', env: { ...ctx.env, CLAUDE_PROJECT_DIR: child, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: path.join(ctx.root, 'root'), DASHBOARD_DB_PATH: path.join(ctx.root, 't.db') } });
	const inChild = start();
	assert.equal(inChild.status, 0, inChild.stderr);
	assert.doesNotMatch(inChild.stdout, /started the dashboard stack/);
	assert.equal(readDaemonInfo(ctx.hooks), null);
	rmSync(pointer);
	const control = start();
	const info = readDaemonInfo(ctx.hooks);
	if (info?.pid) serversToStop.push(info.pid);
	assert.match(control.stdout, /started the dashboard stack/, 'the same start without a pointer starts one');
	assert.ok(existsSync(path.join(ctx.hooks, 'daemon.json')));
});
