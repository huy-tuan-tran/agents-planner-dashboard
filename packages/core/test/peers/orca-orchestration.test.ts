// The orca orchestration helper (packages/core/src/integrations/orca-orchestration.ts): the argv templates and their checks, the two callers'
// allowlists, the caller's Orca identity stripped from every read, and what each receipt means, against the fake orca run as a program.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { OrchestrationRefused, TESTED_ORCA_VERSION, listRunWorkers, orcaVersion, orchestrationArgv, readRunCreated, readTaskList, readWorkerStart, runOrchestration, showWorker } from '@agent-planner/core/integrations/orca-orchestration.ts';
import type { OrchestrationOptions } from '@agent-planner/core/integrations/orca-orchestration.ts';
import type { OrchestrationCommand, WorkerStartOutcome } from '@agent-planner/core/types/sessions.ts';
import { fakeOrcaStatePath, readFakeOrcaState, writeFakeOrcaState } from '@agent-planner/test-support/fake-orca.ts';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const FAKE_ORCA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'test-support', 'fake-orca.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-orca-orchestration-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const MAIN_HANDLE = 'term_00000000-0000-4000-8000-000000000001';
const RUN = 'run_0123456789ab';
const DISPATCH = 'ctx_0123456789ab';
const start = (extra: Partial<Extract<OrchestrationCommand, { command: 'worker-start' }>> = {}): OrchestrationCommand => ({ command: 'worker-start', run: RUN, taskTitle: 'alpha: t1', spec: 'the brief', worktree: { kind: 'current' }, timeoutMs: 90000, ...extra });

/** A fresh fake: its own state, call log and identity log, called from MAIN's Orca terminal. */
function fake(extraEnv: Record<string, string> = {}) {
	const dir = mkdtempSync(path.join(tmp, 'fake-'));
	const env = { ...process.env, FAKE_LOG: path.join(dir, 'calls.log'), FAKE_ENV_LOG: path.join(dir, 'env.log'), ORCA_TERMINAL_HANDLE: MAIN_HANDLE, ORCA_PANE_KEY: 'tab:leaf', ORCA_AGENT_SESSION_ID: 'main', ...extraEnv };
	const options = (caller: OrchestrationOptions['caller']): OrchestrationOptions => ({ caller, bin: FAKE_ORCA, env });
	const identities = () => (existsSync(env.FAKE_ENV_LOG) ? parseJsonLines<{ argv: string[]; ORCA_TERMINAL_HANDLE: string | null; ORCA_PANE_KEY: string | null; ORCA_AGENT_SESSION_ID: string | null }>(readFileSync(env.FAKE_ENV_LOG, 'utf8')) : []);
	const state = () => readFakeOrcaState(fakeOrcaStatePath(env));
	const run = async () => defined(readRunCreated(await runOrchestration({ command: 'run-create', objective: 'alpha: Alpha' }, options('coordinator'))), 'the run');
	return { env, coordinator: options('coordinator'), reader: options('reader'), identities, state, run };
}

describe('the argv templates', () => {
	test("worker-start in another repo's checkout: --worktree path:<checkout>, no new worktree", () => {
		assert.deepEqual(orchestrationArgv(start({ worktree: { kind: 'path', path: '/work/fe' } })).args.slice(8, 10), ['--worktree', 'path:/work/fe']);
		assert.deepEqual(orchestrationArgv(start({ worktree: { kind: 'path', path: '/work/fe' } })).args.slice(10, 12), ['--agent', 'claude']);
	});

	test('worker-start: the brief on stdin, the run, the title, the worktree, claude, the timeout, JSON', () => {
		assert.deepEqual(orchestrationArgv(start()), { args: ['orchestration', 'worker-start', '--run', RUN, '--spec-file', '-', '--task-title', 'alpha: t1', '--worktree', 'current', '--agent', 'claude', '--timeout-ms', '90000', '--json'], input: 'the brief' });
		assert.deepEqual(orchestrationArgv(start({ worktree: { kind: 'new-child', name: 'alpha-t1-3f2a' }, retryOf: DISPATCH })).args.slice(8, 14), ['--worktree', 'new-child', '--name', 'alpha-t1-3f2a', '--setup', 'run']);
		assert.ok(orchestrationArgv(start({ retryRequest: '0f0e0d0c-0b0a-4000-8000-000000000001' })).args.includes('--retry-request'));
	});

	test('a title or an objective is one line', () => {
		assert.deepEqual(orchestrationArgv({ command: 'run-create', objective: 'alpha:\nAlpha\u001b[31m' }).args, ['orchestration', 'run-create', '--objective', 'alpha: Alpha [31m', '--json']);
		assert.equal(orchestrationArgv(start({ taskTitle: 'a\r\nb' })).args[7], 'a b');
	});

	test('the reads', () => {
		assert.deepEqual(orchestrationArgv({ command: 'worker-list', run: RUN, cursor: 'eyJ2IjoyfQ' }).args, ['orchestration', 'worker-list', '--run', RUN, '--cursor', 'eyJ2IjoyfQ', '--json']);
		assert.deepEqual(orchestrationArgv({ command: 'worker-show', dispatch: DISPATCH, full: true }).args, ['orchestration', 'worker-show', '--dispatch', DISPATCH, '--json', '--full']);
		assert.deepEqual(orchestrationArgv({ command: 'task-list', run: RUN }).args, ['orchestration', 'task-list', '--run', RUN, '--json']);
	});

	test('worker-release, the coordinator only (peers.ts close)', async () => {
		assert.deepEqual(orchestrationArgv({ command: 'worker-release', dispatch: DISPATCH }).args, ['orchestration', 'worker-release', '--dispatch', DISPATCH, '--json']);
		assert.throws(() => orchestrationArgv({ command: 'worker-release', dispatch: '--all' }), /invalid dispatch id/);
		await assert.rejects(runOrchestration({ command: 'worker-release', dispatch: DISPATCH }, fake().reader), OrchestrationRefused);
	});

	const refused: [string, OrchestrationCommand, RegExp][] = [
		['a run id that is not one', { command: 'worker-list', run: 'run_x; rm' }, /invalid run id/],
		['a dispatch id with a flag in it', { command: 'worker-show', dispatch: '--all' }, /invalid dispatch id/],
		['a cursor with a space', { command: 'worker-list', run: RUN, cursor: 'a b' }, /invalid cursor/],
		['a checkout path that is not absolute', start({ worktree: { kind: 'path', path: 'fe' } }), /invalid checkout path/],
		['a child worktree named like a path', start({ worktree: { kind: 'new-child', name: '../x' } }), /invalid worktree name/],
		['a request id that is not a UUID', start({ retryRequest: 'abc' }), /invalid request id/],
		['both retries', start({ retryRequest: '0f0e0d0c-0b0a-4000-8000-000000000001', retryOf: DISPATCH }), /not both/],
		['an empty title', start({ taskTitle: '\n' }), /needs a task title/],
		['a timeout out of range', start({ timeoutMs: 5 }), /invalid timeout/],
		['a command outside the list', { command: 'check' } as unknown as OrchestrationCommand, /not an allowed command/],
	];
	for (const [what, command, error] of refused) test(`refused: ${what}`, () => assert.throws(() => orchestrationArgv(command), (err) => err instanceof OrchestrationRefused && error.test(err.message)));
});

describe('the callers', () => {
	test('the reader may only list and show; nothing runs for a refused command', async () => {
		const orca = fake();
		for (const command of [{ command: 'run-create', objective: 'x' }, start(), { command: 'check' }] as OrchestrationCommand[]) {
			await assert.rejects(runOrchestration(command, orca.reader), OrchestrationRefused);
		}
		assert.deepEqual(orca.identities(), []);
	});

	test("every read runs without the caller's Orca identity; run-create and worker-start keep it", async () => {
		const orca = fake();
		const run = await orca.run();
		const started = readWorkerStart(await runOrchestration(start({ run }), orca.coordinator));
		assert.equal(started.outcome, 'started');
		await listRunWorkers(run, orca.reader);
		await listRunWorkers(run, orca.coordinator);
		await runOrchestration({ command: 'task-list', run }, orca.coordinator);
		const calls = orca.identities();
		assert.deepEqual(calls.map((call) => [call.argv[1], call.ORCA_TERMINAL_HANDLE, call.ORCA_PANE_KEY, call.ORCA_AGENT_SESSION_ID]), [
			['run-create', MAIN_HANDLE, 'tab:leaf', 'main'],
			['worker-start', MAIN_HANDLE, 'tab:leaf', 'main'],
			['worker-list', null, null, null],
			['worker-list', null, null, null],
			['task-list', null, null, null],
		]);
		assert.equal(orca.state().runs[0]?.boundTo, MAIN_HANDLE, 'the Run binds to the main session');
	});
});

describe('the receipts', () => {
	test('a ready worker: its dispatch, Orca task, terminal and mode, with the brief read from stdin', async () => {
		const orca = fake();
		const run = await orca.run();
		const started = readWorkerStart(await runOrchestration(start({ run, spec: '[agent-planner peer x]\nbrief' }), orca.coordinator));
		assert.ok(started.outcome === 'started');
		assert.match(started.dispatchId, /^ctx_/);
		assert.match(started.taskId ?? '', /^task_/);
		assert.match(started.terminal ?? '', /^term_/);
		assert.deepEqual([started.mode, started.unobserved, started.runId], ['terminal', false, run]);
		assert.equal(orca.state().dispatches[0]?.spec, '[agent-planner peer x]\nbrief');
	});

	test('a chat worker is marked chat, and its handle is kept', async () => {
		const orca = fake({ FAKE_WORKER_MODE: 'chat' });
		const started = readWorkerStart(await runOrchestration(start({ run: await orca.run() }), orca.coordinator));
		assert.ok(started.outcome === 'started');
		assert.equal(started.mode, 'chat');
		assert.match(started.terminal ?? '', /^structworker_/);
	});

	const outcomeOf = async (behaviour: string, command?: (run: string) => OrchestrationCommand): Promise<[WorkerStartOutcome, ReturnType<typeof fake>]> => {
		const orca = fake({ FAKE_WORKER_START: behaviour });
		const run = await orca.run();
		return [readWorkerStart(await runOrchestration(command ? command(run) : start({ run }), orca.coordinator)), orca];
	};

	test('typed in but not seen starting (Orca exits 0) counts as launched', async () => {
		const [outcome] = await outcomeOf('unobserved');
		assert.deepEqual([outcome.outcome, outcome.outcome === 'started' && outcome.unobserved], ['started', true]);
	});

	test("Orca's own timeout: unknown, with the dispatch it made", async () => {
		const [outcome, orca] = await outcomeOf('unknown');
		assert.ok(outcome.outcome === 'unknown');
		assert.equal(outcome.dispatchId, orca.state().dispatches[0]?.dispatchId);
	});

	test('a lost reply: unknown with the request id, and a --retry-request replays the same dispatch', async () => {
		const [outcome, orca] = await outcomeOf('lost-reply');
		assert.ok(outcome.outcome === 'unknown');
		const requestId = defined(outcome.requestId, 'the request id');
		const run = defined(orca.state().runs[0], 'the run').runId;
		const retried = readWorkerStart(await runOrchestration(start({ run, retryRequest: requestId }), orca.coordinator));
		assert.ok(retried.outcome === 'started');
		assert.equal(retried.dispatchId, orca.state().dispatches[0]?.dispatchId);
		assert.equal(orca.state().dispatches.length, 1, 'no second worker');
	});

	test('not sent, failed, and a missing Run', async () => {
		assert.equal((await outcomeOf('not-sent'))[0].outcome, 'not-sent');
		const [failure, orca] = await outcomeOf('fail');
		assert.ok(failure.outcome === 'failed');
		assert.equal(failure.dispatchId, orca.state().dispatches[0]?.dispatchId);
		assert.match(failure.error, /did not become ready/);
		const [missing] = await outcomeOf('ready', () => start({ run: 'run_ffffffffffff' }));
		assert.ok(missing.outcome === 'failed');
		assert.match(missing.error, /no Run/);
	});

	test('orca that cannot run at all fails the start, and reads come back null', async () => {
		const options: OrchestrationOptions = { caller: 'coordinator', bin: path.join(tmp, 'no-such-orca'), env: process.env };
		assert.equal(readWorkerStart(await runOrchestration(start(), options)).outcome, 'failed');
		assert.equal(await listRunWorkers(RUN, options), null);
		assert.equal(await showWorker(DISPATCH, options), null);
	});
});

describe('the reads', () => {
	test('worker-list follows nextCursor to the last page', async () => {
		const orca = fake({ FAKE_PAGE_SIZE: '2' });
		const run = await orca.run();
		for (let index = 0; index < 5; index++) await runOrchestration(start({ run, taskTitle: `alpha: t${index}` }), orca.coordinator);
		const workers = defined(await listRunWorkers(run, orca.reader), 'the workers');
		assert.deepEqual(workers.map((worker) => worker.dispatchId).sort(), orca.state().dispatches.map((dispatch) => dispatch.dispatchId).sort());
		assert.equal(orca.identities().filter((call) => call.argv[1] === 'worker-list').length, 3);
		assert.deepEqual(defined(readTaskList(await runOrchestration({ command: 'task-list', run }, orca.reader)), 'the tasks').map((task) => task.title).sort(), ['alpha: t0', 'alpha: t1', 'alpha: t2', 'alpha: t3', 'alpha: t4']);
	});

	test("worker-show: the follow-up chain, the worker's worktree, and its wait (absent means unknown, never not waiting)", async () => {
		const orca = fake();
		const run = await orca.run();
		const first = readWorkerStart(await runOrchestration(start({ run }), orca.coordinator));
		assert.ok(first.outcome === 'started');
		const shown = defined(await showWorker(first.dispatchId, orca.reader), 'the worker');
		assert.deepEqual([shown.followUpOf, shown.waiting, shown.state, shown.liveness, shown.terminal], [null, 'unknown', 'ready', 'live', first.terminal]);
		assert.ok(shown.worktreePath?.startsWith('/'));

		const file = defined(fakeOrcaStatePath(orca.env), 'the state file');
		const state = readFakeOrcaState(file);
		const dispatch = defined(state.dispatches[0], 'the dispatch');
		dispatch.state = 'succeeded';
		dispatch.agentWait = null;
		writeFakeOrcaState(file, state);
		assert.equal((await showWorker(first.dispatchId, orca.reader))?.waiting, 'not-waiting');
		dispatch.agentWait = { evidence: 'hook' };
		writeFakeOrcaState(file, state);
		assert.equal((await showWorker(first.dispatchId, orca.reader))?.waiting, 'waiting');

		const sent = Bun.spawnSync([FAKE_ORCA, 'orchestration', 'send', '--to', `dispatch:${first.dispatchId}`, '--body', 'fix it'], { env: orca.env });
		assert.equal(sent.exitCode, 0);
		const followUp = defined(orca.state().dispatches[1], 'the follow-up');
		const shownFollowUp = defined(await showWorker(followUp.dispatchId, orca.reader), 'the follow-up worker');
		assert.deepEqual([shownFollowUp.followUpOf, shownFollowUp.terminal], [first.dispatchId, first.terminal]);
	});

	test('orca --version', async () => {
		assert.equal(await orcaVersion({ bin: FAKE_ORCA, env: process.env }), TESTED_ORCA_VERSION);
		assert.equal(await orcaVersion({ bin: FAKE_ORCA, env: { ...process.env, FAKE_ORCA_VERSION: '1.5.0' } }), '1.5.0');
	});
});
