#!/usr/bin/env bun
// Stand-in for `orca` in tests. Logs every call (FAKE_LOG, one JSON argv per line) and acts like the terminal and orchestration commands the
// dashboard uses. Behaviour comes from env:
// `terminal split` makes a new handle that `terminal list` reports until `terminal close` ends it (kept in FAKE_LOG + ".splits").
//   FAKE_HANDLE      handle of the one terminal `terminal list` reports (default: a valid-looking one)
//   FAKE_PANE        "<tab id>:<leaf id>" of that terminal (default tab/leaf ids below)
//   FAKE_TERMINALS   JSON array that replaces the whole terminal list
//   FAKE_TRANSCRIPT  transcript file to append a user line to when a prompt is "submitted"
//   FAKE_TRANSCRIPTS JSON object { <handle>: <transcript file> }: a prompt sent to that handle lands in its own file instead (several sessions)
//   FAKE_MODE        submit (default: text+Enter lands) | enter (only a later bare Enter lands) | never | fail
//   FAKE_SCREEN      JSON array of lines `terminal read --screen` returns
//   FAKE_SCREEN_SOURCE, FAKE_DRAFT  the `source` (default screen) and `draft` that read answers with
//   FAKE_SCREEN_FILE  a file read at each call in place of FAKE_SCREEN
// The orchestration commands (run-create, run-use, worker-start, worker-list, worker-show, worker-release, task-list, and `send` to a finished
// worker, which tests use to make a follow-up) keep their Runs and Dispatches in a JSON state file that tests read and change with the helpers
// exported here (readFakeOrcaState, writeFakeOrcaState):
//   FAKE_ORCA_STATE     the state file (default: FAKE_LOG + ".orchestration.json")
//   FAKE_ENV_LOG        a file that gets, per call, the argv and the caller's Orca identity variables (the server's reads must carry none)
//   FAKE_WORKER_START   ready (default) | unobserved (typed in, not seen starting: exit 0) | unknown (Orca's own timeout: outcome_unknown, exit 1)
//                       | lost-reply (the worker starts but the reply is lost: runtime_timeout with a request id) | not-sent | fail
//   FAKE_WORKER_MODE    terminal (default) | chat (the receipt's mode, and a chat worker's handle)
//   FAKE_WORKER_DELAY_MS  wait this long before a worker-start answers (two opens at once)
//   FAKE_WORKER_TERMINAL  the handle a new worker gets (default: a fresh one), so a test can announce a worker before its receipt
//   FAKE_PAGE_SIZE      worker-list rows per page (default 100), so nextCursor paging can be tested
//   FAKE_ORCA_VERSION   what `orca --version` prints (default: the version Step 0b tested)
//   FAKE_WORKTREE_RM    log (default: `worktree rm` is only logged) | git (removes the worktree --worktree path:<p> names with git, and its branch
//                       with --delete-branch) | fail
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { onType, promptLost, withBox, withoutDraft } from './fake-box.ts';
import { withFileLock } from '@agent-planner/core/storage/fs-safe.ts';
import { TESTED_ORCA_VERSION } from '@agent-planner/core/integrations/orca-orchestration.ts';

/** FAKE_SCREEN_FILE, when set, is read at each call, so a test can change what the pane shows while the server runs. */
const screenJson = (): string => (process.env.FAKE_SCREEN_FILE && existsSync(process.env.FAKE_SCREEN_FILE) ? readFileSync(process.env.FAKE_SCREEN_FILE, 'utf8') : process.env.FAKE_SCREEN || '[]');

/** `abandoned`: Orca settled the dispatch after losing its worker (its terminal gone after an Orca restart), with liveness `unverifiable`. */
export type FakeDispatchState = 'ready' | 'succeeded' | 'failed' | 'outcome_unknown' | 'abandoned';

export interface FakeDispatch {
	dispatchId: string;
	taskId: string;
	runId: string;
	title: string;
	/** The brief worker-start read on stdin (or from --spec-file). */
	spec: string;
	/** `current` or the child worktree's name. */
	worktree: string;
	worktreePath: string;
	terminal: string;
	mode: 'terminal' | 'chat';
	state: FakeDispatchState;
	liveness: 'live' | 'exited' | 'lost' | 'unverifiable';
	terminalState: 'active' | 'reclaimable' | 'retained' | 'released';
	followUpOf: string | null;
	retryOf: string | null;
	/** Absent: Orca never looked (worker-show leaves observation.agentWait out); null: it looked and found no wait. */
	agentWait?: { evidence: string } | null;
	requestId: string;
	/** Who called worker-start ($ORCA_TERMINAL_HANDLE): the coordinator. */
	coordinator: string | null;
}

export interface FakeOrcaState {
	runs: { runId: string; objective: string; boundTo: string | null }[];
	/** Oldest first; worker-list reports them newest first. */
	dispatches: FakeDispatch[];
}

/** Where the fake keeps its state for this environment, or null when it keeps none (no FAKE_ORCA_STATE and no FAKE_LOG). */
export const fakeOrcaStatePath = (env: NodeJS.ProcessEnv): string | null => env.FAKE_ORCA_STATE || (env.FAKE_LOG ? `${env.FAKE_LOG}.orchestration.json` : null);

export function readFakeOrcaState(file: string | null): FakeOrcaState {
	if (!file || !existsSync(file)) return { runs: [], dispatches: [] };
	// Written only by this file.
	return JSON.parse(readFileSync(file, 'utf8')) as FakeOrcaState;
}

export function writeFakeOrcaState(file: string, state: FakeOrcaState): void {
	writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
const newHandle = () => `term_${randomUUID()}`;

function main(): void {
	const argv = process.argv.slice(2);
	if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(argv)}\n`);
	if (process.env.FAKE_ENV_LOG) appendFileSync(process.env.FAKE_ENV_LOG, `${JSON.stringify({ argv, ORCA_TERMINAL_HANDLE: process.env.ORCA_TERMINAL_HANDLE ?? null, ORCA_PANE_KEY: process.env.ORCA_PANE_KEY ?? null, ORCA_AGENT_SESSION_ID: process.env.ORCA_AGENT_SESSION_ID ?? null })}\n`);
	const mode = process.env.FAKE_MODE || 'submit';
	if (mode === 'fail') process.exit(1);
	if (argv[0] === '--version') console.log(process.env.FAKE_ORCA_VERSION || TESTED_ORCA_VERSION);
	else if (argv[0] === 'orchestration') orchestration(argv.slice(1));
	else if (argv[0] === 'worktree' && argv[1] === 'rm') worktreeRemove(argv.slice(2));
	else terminal(argv, mode);
}

const out = (result: unknown) => console.log(JSON.stringify({ ok: true, result }));

function terminal(argv: string[], mode: string): void {
	const handle = process.env.FAKE_HANDLE || 'term_9f97160c-c7ee-45b4-a12c-b7c105296922';
	const [tabId, leafId] = (process.env.FAKE_PANE || 'aaaaaaaa-0000-0000-0000-000000000001:bbbbbbbb-0000-0000-0000-000000000002').split(':');
	const terminalAt = argv.indexOf('--terminal');
	const sentTo = terminalAt === -1 ? '' : (argv[terminalAt + 1] ?? '');
	const perHandle: unknown = process.env.FAKE_TRANSCRIPTS ? JSON.parse(process.env.FAKE_TRANSCRIPTS) : {};
	const ownFile = typeof perHandle === 'object' && perHandle !== null ? Object.entries(perHandle).find(([handleKey]) => handleKey === sentTo)?.[1] : undefined;
	const transcriptFile = typeof ownFile === 'string' ? ownFile : process.env.FAKE_TRANSCRIPT;
	const land = (text: string) => transcriptFile && !promptLost() && appendFileSync(transcriptFile, `${JSON.stringify({ type: 'user', uuid: `u-${Date.now()}`, timestamp: new Date().toISOString(), message: { role: 'user', content: text } })}\n`);
	const typedFile = process.env.FAKE_LOG ? `${process.env.FAKE_LOG}.typed` : null;

	const splitFile = process.env.FAKE_LOG ? `${process.env.FAKE_LOG}.splits` : null;
	const splits: string[] = splitFile && existsSync(splitFile) ? (JSON.parse(readFileSync(splitFile, 'utf8')) as string[]) : [];

	if (argv[0] === 'terminal' && argv[1] === 'list') {
		const terminals: unknown = process.env.FAKE_TERMINALS ? JSON.parse(process.env.FAKE_TERMINALS) : [{ handle, tabId, leafId, writable: true, preview: '' }, ...splits.map((split) => ({ handle: split, tabId: 'split-tab', leafId: split.slice('term_'.length), writable: true, preview: '' }))];
		out({ terminals });
	} else if (argv[0] === 'terminal' && argv[1] === 'split') {
		const made = newHandle();
		if (splitFile) writeFileSync(splitFile, JSON.stringify([...splits, made]));
		out({ split: { handle: made } });
	} else if (argv[0] === 'terminal' && argv[1] === 'close') {
		if (!splits.includes(sentTo)) return failWith('terminal_not_found', `no terminal ${sentTo}`);
		if (splitFile) writeFileSync(splitFile, JSON.stringify(splits.filter((split) => split !== sentTo)));
		out({ close: { handle: sentTo } });
	} else if (argv[0] === 'terminal' && argv[1] === 'send') {
		const at = argv.indexOf('--text');
		const text = at === -1 ? null : (argv[at + 1] ?? null);
		if (text !== null && argv.includes('--enter')) {
			if (mode === 'submit') land(text);
			else if (typedFile) writeFileSync(typedFile, text);
		} else if (text !== null && typedFile) {
			// Text typed without Enter goes into the input box, after what it holds.
			writeFileSync(typedFile, (existsSync(typedFile) ? readFileSync(typedFile, 'utf8') : '') + text);
			onType();
		} else if (text === null && argv.includes('--enter') && (mode === 'enter' || mode === 'submit') && typedFile && existsSync(typedFile)) {
			const held = readFileSync(typedFile, 'utf8');
			// Like Claude Code: a backslash right before Enter becomes a new line in the box and nothing is submitted.
			if (held.endsWith('\\')) writeFileSync(typedFile, `${held.slice(0, -1)}\n`);
			else {
				land(held);
				rmSync(typedFile);
			}
		}
		out({ send: { prompt: { stages: ['input_accepted'] } } });
	} else if (argv[0] === 'terminal' && argv[1] === 'read') {
		const lines: unknown = JSON.parse(withBox(screenJson(), typedFile && existsSync(typedFile) ? readFileSync(typedFile, 'utf8') : ''));
		out({ terminal: { handle, status: 'running', source: process.env.FAKE_SCREEN_SOURCE || 'screen', ...withoutDraft(lines), ...(process.env.FAKE_DRAFT && { draft: process.env.FAKE_DRAFT }) } });
	} else if (argv[0] === 'terminal' && argv[1] === 'switch') {
		out({ terminal: { handle: sentTo, switched: true } });
	} else {
		out({});
	}
}

/** `orca worktree rm --worktree path:<p> [--delete-branch]`: Orca removes the git worktree (and its branch); the fake does it with git when asked. */
function worktreeRemove(argv: string[]): void {
	const selector = flag(argv, '--worktree') ?? '';
	const behaviour = process.env.FAKE_WORKTREE_RM || 'log';
	if (behaviour === 'fail') return failWith('worktree_remove_failed', `could not remove ${selector}`);
	if (behaviour === 'git') {
		if (!selector.startsWith('path:')) return failWith('invalid_selector', `the fake removes only path: selectors, not ${selector}`);
		const worktree = selector.slice('path:'.length);
		const git = (args: string[], cwd: string) => spawnSync('git', args, { cwd, encoding: 'utf8' });
		const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], worktree).stdout.trim();
		const common = path.resolve(worktree, git(['rev-parse', '--git-common-dir'], worktree).stdout.trim());
		const main = path.dirname(common);
		const removed = git(['worktree', 'remove', worktree], main);
		if (removed.status !== 0) return failWith('worktree_remove_failed', removed.stderr.trim());
		if (argv.includes('--delete-branch') && branch) git(['branch', '-d', branch], main);
	}
	out({ removed: selector });
}

// --- orchestration ---------------------------------------------------------------------------------------------------------

const flag = (argv: string[], name: string): string | undefined => {
	const at = argv.indexOf(name);
	return at === -1 ? undefined : argv[at + 1];
};
const failWith = (code: string, message: string, data: Record<string, unknown> = {}) => {
	console.log(JSON.stringify({ ok: false, error: { code, message, data } }));
	console.error(`error: ${code}: ${message}`);
	process.exit(1);
};

/** Reads, changes and writes the state under a lock, so two fakes running at once (two opens) both stick. */
function withState<T>(change: (state: FakeOrcaState) => T): T {
	const file = fakeOrcaStatePath(process.env);
	if (!file) return change({ runs: [], dispatches: [] });
	return withFileLock(`${file}.lock`, () => {
		const state = readFakeOrcaState(file);
		const result = change(state);
		writeFakeOrcaState(file, state);
		return result;
	});
}

const conciseRow = (dispatch: FakeDispatch) => ({ dispatchId: dispatch.dispatchId, taskId: dispatch.taskId, state: dispatch.state, liveness: dispatch.liveness, agent: 'claude/claude-opus-5-5', terminal: dispatch.terminal, terminalState: dispatch.terminalState, workspace: `fake::${dispatch.worktreePath}`, host: 'local' });

function fullView(dispatch: FakeDispatch) {
	return {
		dispatch: { id: dispatch.dispatchId, runId: dispatch.runId, taskId: dispatch.taskId, assigneeHandle: dispatch.terminal, followUpOf: dispatch.followUpOf, retryOfDispatchId: dispatch.retryOf, status: dispatch.state === 'succeeded' ? 'completed' : dispatch.state },
		projection: { dispatchId: dispatch.dispatchId, taskId: dispatch.taskId, runId: dispatch.runId, stage: { worker: dispatch.state }, liveness: { verdict: dispatch.liveness }, resource: { terminalState: dispatch.terminalState } },
		terminal: { handle: dispatch.terminal, worktreePath: dispatch.worktreePath },
		observation: { status: dispatch.liveness, exactWorker: true, ...(dispatch.agentWait !== undefined ? { agentWait: dispatch.agentWait } : {}) },
		autoReleaseAt: null,
	};
}

function receipt(dispatch: FakeDispatch, state: FakeDispatchState | 'ready', extra: Record<string, unknown> = {}) {
	return { dispatchId: dispatch.dispatchId, taskId: dispatch.taskId, runId: dispatch.runId, state, agent: 'claude', mode: dispatch.mode, terminal: dispatch.terminal, workspace: dispatch.worktreePath, ...extra };
}

function workerStart(argv: string[]): void {
	const delay = Number(process.env.FAKE_WORKER_DELAY_MS || 0);
	if (delay > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
	const behaviour = process.env.FAKE_WORKER_START || 'ready';
	const specFile = flag(argv, '--spec-file');
	const spec = specFile === '-' ? readFileSync(0, 'utf8') : specFile ? readFileSync(specFile, 'utf8') : (flag(argv, '--spec') ?? '');
	const runId = flag(argv, '--run');
	const retryRequest = flag(argv, '--retry-request');
	const retryOf = flag(argv, '--retry-of');
	if (behaviour === 'not-sent') failWith('runtime_unavailable', 'Orca is not running.', { orchestrationRequestId: randomUUID(), recovery: { disposition: 'not_sent' } });
	const outcome = withState((state) => {
		if (!state.runs.some((run) => run.runId === runId)) return { missingRun: true as const };
		const replayed = retryRequest ? state.dispatches.find((dispatch) => dispatch.requestId === retryRequest) : undefined;
		if (replayed) return { dispatch: replayed, replay: true };
		const selector = flag(argv, '--worktree') ?? '';
		const worktree = selector === 'new-child' ? (flag(argv, '--name') ?? 'child') : 'current';
		const chat = process.env.FAKE_WORKER_MODE === 'chat';
		const dispatch: FakeDispatch = {
			dispatchId: `ctx_${hex(6)}`,
			taskId: `task_${hex(6)}`,
			runId: runId ?? '',
			title: flag(argv, '--task-title') ?? '',
			spec,
			worktree,
			worktreePath: selector.startsWith('path:') ? selector.slice('path:'.length) : worktree === 'current' ? process.cwd() : `/fake-worktrees/${worktree}`,
			terminal: flag(argv, '--terminal') ?? (process.env.FAKE_WORKER_TERMINAL || (chat ? `structworker_${hex(8)}` : newHandle())),
			mode: chat ? 'chat' : 'terminal',
			state: behaviour === 'fail' ? 'failed' : behaviour === 'unknown' ? 'outcome_unknown' : 'ready',
			liveness: 'live',
			terminalState: 'active',
			followUpOf: null,
			retryOf: retryOf ?? null,
			requestId: retryRequest ?? randomUUID(),
			coordinator: process.env.ORCA_TERMINAL_HANDLE ?? null,
		};
		state.dispatches.push(dispatch);
		return { dispatch, replay: false };
	});
	if ('missingRun' in outcome) return failWith('run_not_found', `no Run ${runId}`);
	const { dispatch, replay } = outcome;
	if (!replay && behaviour === 'lost-reply') return failWith('runtime_timeout', 'Orca did not answer in time.', { orchestrationRequestId: dispatch.requestId });
	if (!replay && behaviour === 'fail') {
		console.log(JSON.stringify({ ok: false, result: receipt(dispatch, 'failed', { failedStage: 'agent_readiness', lastError: 'the agent did not become ready' }) }));
		console.error('error: start_failed: agent_readiness: the agent did not become ready');
		process.exit(1);
	}
	if (!replay && behaviour === 'unknown') {
		console.log(JSON.stringify({ ok: false, result: receipt(dispatch, 'outcome_unknown', { lastError: 'timed out waiting for the worker' }) }));
		console.error('error: start_outcome_unknown: start: timed out waiting for the worker');
		process.exit(1);
	}
	if (!replay && behaviour === 'unobserved') return out(receipt(dispatch, 'outcome_unknown', { turnStart: 'unobserved' }));
	out(receipt(dispatch, 'ready'));
}

function orchestration(argv: string[]): void {
	const [command, ...rest] = argv;
	const caller = process.env.ORCA_TERMINAL_HANDLE ?? null;
	if (command === 'run-create') {
		if (process.env.FAKE_RUN_CREATE === 'fail') return failWith('runtime_error', 'no Run');
		const runId = `run_${hex(6)}`;
		withState((state) => state.runs.push({ runId, objective: flag(rest, '--objective') ?? '', boundTo: caller }));
		return out({ runId, objective: flag(rest, '--objective') ?? '' });
	}
	if (command === 'run-use') {
		const runId = flag(rest, '--id');
		const found = withState((state) => {
			const run = state.runs.find((candidate) => candidate.runId === runId);
			if (run) run.boundTo = caller;
			return Boolean(run);
		});
		return found ? out({ runId, bound: true }) : failWith('run_not_found', `no Run ${runId}`);
	}
	if (command === 'worker-start') return workerStart(rest);
	const state = readFakeOrcaState(fakeOrcaStatePath(process.env));
	const byId = (id: string | undefined) => state.dispatches.find((dispatch) => dispatch.dispatchId === id);
	if (command === 'worker-list') {
		const runId = flag(rest, '--run');
		const rows = state.dispatches.filter((dispatch) => !runId || dispatch.runId === runId).reverse();
		const size = Number(process.env.FAKE_PAGE_SIZE || 100);
		const cursor = flag(rest, '--cursor');
		const offset = cursor ? Number(Buffer.from(cursor, 'base64url').toString('utf8')) : 0;
		const page = rows.slice(offset, offset + size);
		const next = offset + size < rows.length ? Buffer.from(String(offset + size)).toString('base64url') : undefined;
		return out({ workers: page.map(conciseRow), scope: { run: runId ?? null, source: runId ? 'flag' : 'all' }, ...(next ? { nextCursor: next } : {}) });
	}
	if (command === 'worker-show') {
		const dispatch = byId(flag(rest, '--dispatch'));
		if (!dispatch) return failWith('dispatch_not_found', `no Dispatch ${flag(rest, '--dispatch')}`);
		return out(rest.includes('--full') ? fullView(dispatch) : { ...conciseRow(dispatch), runId: dispatch.runId, ...(dispatch.agentWait !== undefined ? { waitingOnHuman: dispatch.agentWait !== null } : {}) });
	}
	if (command === 'task-list') {
		const runId = flag(rest, '--run');
		return out({ tasks: state.dispatches.filter((dispatch) => !runId || dispatch.runId === runId).map((dispatch) => ({ id: dispatch.taskId, status: dispatch.state === 'succeeded' ? 'completed' : dispatch.state === 'failed' ? 'failed' : 'dispatched', title: dispatch.title })) });
	}
	if (command === 'worker-release') {
		const dispatchId = flag(rest, '--dispatch');
		const released = withState((current) => {
			const dispatch = current.dispatches.find((candidate) => candidate.dispatchId === dispatchId);
			if (dispatch) dispatch.terminalState = 'released';
			return Boolean(dispatch);
		});
		return released ? out({ dispatchId, processAction: 'closed_agent_terminal' }) : failWith('dispatch_not_found', `no Dispatch ${dispatchId}`);
	}
	if (command === 'send') {
		// Tests use this the way the main session does: to a finished worker it makes a follow-up Dispatch (followUpOf), in the same terminal
		// unless that terminal was released.
		const to = (flag(rest, '--to') ?? '').replace(/^dispatch:/, '');
		const followUp = withState((current) => {
			const previous = current.dispatches.find((candidate) => candidate.dispatchId === to);
			if (!previous) return null;
			if (previous.state === 'ready') return { delivery: 'message' as const };
			const next: FakeDispatch = { ...previous, dispatchId: `ctx_${hex(6)}`, taskId: `task_${hex(6)}`, spec: flag(rest, '--body') ?? '', state: 'ready', liveness: 'live', terminalState: 'active', followUpOf: previous.dispatchId, retryOf: null, requestId: randomUUID(), terminal: previous.terminalState === 'released' ? newHandle() : previous.terminal };
			current.dispatches.push(next);
			return { delivery: 'follow_up' as const, dispatchId: next.dispatchId, followUpOf: previous.dispatchId, terminal: next.terminal };
		});
		return followUp ? out(followUp) : failWith('dispatch_not_found', `no Dispatch ${to}`);
	}
	out({});
}

if (import.meta.main) main();
