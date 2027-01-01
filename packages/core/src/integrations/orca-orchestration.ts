// The `orca orchestration` commands the dashboard runs to open and watch peer sessions (specs/addons/peers.md). Every
// argv is a fixed template plus values checked against the patterns below; nothing here takes a command from a request, and no shell runs.
// Two kinds of caller, two allowlists:
//   coordinator  peers.ts, run by the main session in its own Orca terminal: run-create, worker-start and worker-release (peers.ts close),
//                plus the reads. Orca reads the
//                caller's terminal as the coordinator (a Run binds to it, and the worker reports to it), so its Orca identity stays.
//   reader       the server's poll: worker-list, worker-show and task-list only.
// A read never carries the caller's Orca identity: the server inherits the main session's environment (daemon.ts), and Orca reads that handle as
// the caller, so a stray `check` from it would take the main session's mail. DASHBOARD_ORCA_BIN names another `orca` (the tests' fake).

import { spawn } from 'node:child_process';
import path from 'node:path';
import { jsonObject, listField, objectFields } from '../storage/json-fields.ts';
import { PEER_WORKTREE_RE } from '../storage/peer-ids.ts';
import { TERMINAL_HANDLE_RE } from './transports.ts';
import type { OrcaCall, OrcaTaskRow, OrcaWorktree, OrchestrationCommand, OrchestrationCommandName, WorkerObservation, WorkerStartOutcome, WorkerWait } from '../types/sessions.ts';

export const ORCA_RUN_ID_RE = /^run_[0-9a-f]{8,32}$/;
export const ORCA_DISPATCH_ID_RE = /^ctx_[0-9a-f]{8,32}$/;
export const ORCA_TASK_ID_RE = /^task_[0-9a-f]{8,32}$/;
/** `--retry-request` takes exactly the UUID Orca reported. */
export const ORCA_REQUEST_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A worker's handle: an Orca terminal, or a chat worker's handle (which is not a terminal: Show in Orca is hidden for it). */
export const WORKER_HANDLE_RE = /^(term_[0-9a-f-]{36}|structworker_[A-Za-z0-9_-]{1,100})$/;
/** worker-list's opaque page cursor (base64url), passed back unchanged. */
const CURSOR_RE = /^[A-Za-z0-9_=-]{1,4096}$/;
/** Orca's words for a state, a liveness or a terminal state. */
const STATE_WORD_RE = /^[a-z][a-z_]{0,39}$/;
/** The Orca version Step 0b tested; peers.ts warns when the installed one differs (Orca updates itself). */
export const TESTED_ORCA_VERSION = '1.4.263';

/** The worker agent every peer runs as. */
const PEER_AGENT = 'claude';
const READ_TIMEOUT_MS = 15000;
/** Removing a worktree deletes its files: longer than a read. */
const WORKTREE_RM_TIMEOUT_MS = 60000;
/** Orca waits up to the receipt's --timeout-ms for the worker; the process gets this much longer before it is killed. */
const START_GRACE_MS = 15000;
/** worker-list returns 100 rows a page; a Run with more than this many pages is cut here. */
const MAX_PAGES = 20;
/** A Run's objective and a task's title: one line, this long at most. */
const TITLE_MAX = 200;

export const READER_COMMANDS: readonly OrchestrationCommandName[] = ['worker-list', 'worker-show', 'task-list'];
export const COORDINATOR_COMMANDS: readonly OrchestrationCommandName[] = ['run-create', 'worker-start', 'worker-release', ...READER_COMMANDS];
/** The variables Orca reads as the caller's identity; a read runs without them. */
export const ORCA_IDENTITY_VARIABLES = ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_AGENT_SESSION_ID'] as const;

export type OrchestrationCaller = 'coordinator' | 'reader';

/** Thrown for a command outside the caller's allowlist or a value that fails its pattern; nothing runs. */
export class OrchestrationRefused extends Error {}

const oneLine = (text: string): string => text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, TITLE_MAX);

function checked(value: string | undefined, pattern: RegExp, what: string): string {
	if (value === undefined || !pattern.test(value)) throw new OrchestrationRefused(`invalid ${what}: ${JSON.stringify(value)}`);
	return value;
}

/** An absolute folder with no control characters: it reaches an argv, never a shell. */
const CHECKOUT_PATH_RE = /^\/[^\u0000-\u001f\u007f]{0,1023}$/;

function placementArgs(worktree: OrcaWorktree): string[] {
	// An explicit terminal takes neither --worktree nor --agent; without --keep-open Orca closes it soon after worker_done, and its pane with it.
	if (worktree.kind === 'terminal') return ['--terminal', checked(worktree.terminal, TERMINAL_HANDLE_RE, 'terminal handle'), '--keep-open'];
	return [...worktreeArgs(worktree), '--agent', PEER_AGENT];
}

function worktreeArgs(worktree: Exclude<OrcaWorktree, { kind: 'terminal' }>): string[] {
	if (worktree.kind === 'current') return ['--worktree', 'current'];
	if (worktree.kind === 'path') return ['--worktree', `path:${checked(worktree.path, CHECKOUT_PATH_RE, 'checkout path')}`];
	return ['--worktree', 'new-child', '--name', checked(worktree.name, PEER_WORKTREE_RE, 'worktree name'), '--setup', 'run'];
}

/** The argv after `orca` for one command, and the text it reads on stdin. Throws OrchestrationRefused for a value that fails its pattern. */
export function orchestrationArgv(command: OrchestrationCommand): { args: string[]; input?: string } {
	const base = ['orchestration', command.command];
	switch (command.command) {
		case 'run-create': {
			const objective = oneLine(command.objective);
			if (!objective) throw new OrchestrationRefused('a Run needs an objective');
			return { args: [...base, '--objective', objective, '--json'] };
		}
		case 'worker-start': {
			const title = oneLine(command.taskTitle);
			if (!title) throw new OrchestrationRefused('a worker needs a task title');
			if (!Number.isInteger(command.timeoutMs) || command.timeoutMs < 1000 || command.timeoutMs > 600000) throw new OrchestrationRefused(`invalid timeout: ${command.timeoutMs}`);
			if (command.retryRequest !== undefined && command.retryOf !== undefined) throw new OrchestrationRefused('a start is retried by its request id or by its dispatch, not both');
			const retry = command.retryRequest !== undefined ? ['--retry-request', checked(command.retryRequest, ORCA_REQUEST_ID_RE, 'request id')] : command.retryOf !== undefined ? ['--retry-of', checked(command.retryOf, ORCA_DISPATCH_ID_RE, 'dispatch id')] : [];
			const args = [...base, '--run', checked(command.run, ORCA_RUN_ID_RE, 'run id'), '--spec-file', '-', '--task-title', title, ...placementArgs(command.worktree), '--timeout-ms', String(command.timeoutMs), ...retry, '--json'];
			return { args, input: command.spec };
		}
		case 'worker-list':
			return { args: [...base, '--run', checked(command.run, ORCA_RUN_ID_RE, 'run id'), ...(command.cursor !== undefined ? ['--cursor', checked(command.cursor, CURSOR_RE, 'cursor')] : []), '--json'] };
		case 'worker-show':
			return { args: [...base, '--dispatch', checked(command.dispatch, ORCA_DISPATCH_ID_RE, 'dispatch id'), '--json', ...(command.full ? ['--full'] : [])] };
		case 'task-list':
			return { args: [...base, '--run', checked(command.run, ORCA_RUN_ID_RE, 'run id'), '--json'] };
		case 'worker-release':
			return { args: [...base, '--dispatch', checked(command.dispatch, ORCA_DISPATCH_ID_RE, 'dispatch id'), '--json'] };
		default:
			throw new OrchestrationRefused(`not an allowed command: ${JSON.stringify((command as { command?: unknown }).command)}`);
	}
}

/** The environment a command runs with: a read drops the caller's Orca identity, a coordinator command keeps it. */
export function orchestrationEnv(command: OrchestrationCommandName, source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	if (!READER_COMMANDS.includes(command)) return { ...source };
	const env = { ...source };
	for (const name of ORCA_IDENTITY_VARIABLES) delete env[name];
	return env;
}

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

export interface OrchestrationOptions {
	caller: OrchestrationCaller;
	/** The `orca` to run (default: DASHBOARD_ORCA_BIN, else `orca` on PATH). */
	bin?: string;
	/** The environment to start from (default: this process's). */
	env?: NodeJS.ProcessEnv;
}

/** `orca` itself: DASHBOARD_ORCA_BIN (the tests point it at the fake), else `orca` on PATH. */
export const orcaBinary = (source: NodeJS.ProcessEnv = process.env): string => source.DASHBOARD_ORCA_BIN || 'orca';

function runProcess(bin: string, args: string[], { input, env, timeoutMs }: { input?: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<OrcaCall> {
	return new Promise((resolve) => {
		let stdout = '';
		let stderr = '';
		let timedOut = false;
		const child = spawn(bin, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill('SIGKILL');
		}, timeoutMs);
		child.stdout.on('data', (chunk: Buffer) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', (err) => {
			clearTimeout(timer);
			resolve({ exitCode: null, stdout, stderr: stderr || err.message, timedOut, json: null });
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({ exitCode: code, stdout, stderr, timedOut, json: parseJson(stdout.trim()) });
		});
		child.stdin.on('error', () => {
			// A program that exits without reading its input; its exit says what happened.
		});
		child.stdin.end(input ?? '');
	});
}

/** Runs one allowed command. Throws OrchestrationRefused (and runs nothing) for a command outside the caller's list or an invalid value. */
export function runOrchestration(command: OrchestrationCommand, { caller, bin = orcaBinary(), env = process.env }: OrchestrationOptions): Promise<OrcaCall> {
	const allowed = caller === 'coordinator' ? COORDINATOR_COMMANDS : READER_COMMANDS;
	if (!allowed.includes(command.command)) return Promise.reject(new OrchestrationRefused(`the ${caller} may not run orchestration ${String(command.command)}`));
	const { args, input } = orchestrationArgv(command);
	const timeoutMs = command.command === 'worker-start' ? command.timeoutMs + START_GRACE_MS : READ_TIMEOUT_MS;
	return runProcess(bin, args, { input, env: orchestrationEnv(command.command, env), timeoutMs });
}

/**
 * `orca worktree rm` of a child worktree a peer worked in, by its absolute path; the branch is always kept (the worktree lifecycle never
 * deletes a branch, specs/setup/worktrees.md). Not an orchestration command: the coordinator's identity stays, as for worker-release.
 */
export function removeWorktree(worktreePath: string, { bin = orcaBinary(), env = process.env }: Omit<OrchestrationOptions, 'caller'> = {}): Promise<OrcaCall> {
	if (!path.isAbsolute(worktreePath) || /[\u0000-\u001f\u007f]/.test(worktreePath)) return Promise.reject(new OrchestrationRefused(`invalid worktree path: ${JSON.stringify(worktreePath)}`));
	return runProcess(bin, ['worktree', 'rm', '--worktree', `path:${worktreePath}`, '--json'], { env: { ...env }, timeoutMs: WORKTREE_RM_TIMEOUT_MS });
}

/** Orca itself says it manages this worktree (`orca worktree show`): the only thing that sends a removal through Orca, never a field of a record. */
export async function orcaManages(worktreePath: string, { bin = orcaBinary(), env = process.env }: Omit<OrchestrationOptions, 'caller'> = {}): Promise<boolean> {
	if (!path.isAbsolute(worktreePath) || /[\u0000-\u001f\u007f]/.test(worktreePath)) return false;
	const call = await runProcess(bin, ['worktree', 'show', '--worktree', `path:${worktreePath}`, '--json'], { env: { ...env }, timeoutMs: READ_TIMEOUT_MS });
	return call.exitCode === 0 && call.json !== null;
}

/** `orca --version`, or null when it cannot be read. */
export async function orcaVersion({ bin = orcaBinary(), env = process.env }: Omit<OrchestrationOptions, 'caller'> = {}): Promise<string | null> {
	const call = await runProcess(bin, ['--version'], { env, timeoutMs: READ_TIMEOUT_MS });
	const version = call.exitCode === 0 ? call.stdout.trim().match(/\d+\.\d+\.\d+/)?.[0] : undefined;
	return version ?? null;
}

// --- reading what Orca answered ------------------------------------------------------------------------------------------

const resultOf = (call: OrcaCall): Record<string, unknown> | null => jsonObject(jsonObject(call.json)?.result);
const matching = (value: unknown, pattern: RegExp): string | undefined => (typeof value === 'string' && pattern.test(value) ? value : undefined);
const word = (value: unknown): string | undefined => matching(value, STATE_WORD_RE);
const errorText = (call: OrcaCall, fallback: string): string => oneLine(String(objectFields(jsonObject(call.json)?.error)?.message ?? '') || call.stderr || fallback);
/** Orca's codes for a mutation whose outcome is unknown (orchestration-mutation-recovery in Orca's CLI). */
const UNKNOWN_OUTCOME_CODES = ['runtime_unavailable', 'remote_runtime_unavailable', 'runtime_timeout', 'invalid_runtime_response'];

/** The Run id a `run-create` receipt names, or null when it did not create one. */
export function readRunCreated(call: OrcaCall): string | null {
	const result = resultOf(call);
	if (call.exitCode !== 0 || jsonObject(call.json)?.ok !== true || !result) return null;
	return matching(result.runId, ORCA_RUN_ID_RE) ?? matching(objectFields(result.run)?.id, ORCA_RUN_ID_RE) ?? null;
}

/** What a `worker-start` receipt (or its failure) says; see WorkerStartOutcome. */
export function readWorkerStart(call: OrcaCall): WorkerStartOutcome {
	if (call.timedOut) return { outcome: 'unknown', error: 'orca did not answer in time: the worker may have started' };
	const reply = jsonObject(call.json);
	const result = jsonObject(reply?.result);
	const dispatchId = matching(result?.dispatchId, ORCA_DISPATCH_ID_RE);
	const state = word(result?.state);
	if (result && dispatchId && call.exitCode === 0 && (state === 'ready' || state === 'outcome_unknown')) {
		return { outcome: 'started', dispatchId, taskId: matching(result.taskId, ORCA_TASK_ID_RE), runId: matching(result.runId, ORCA_RUN_ID_RE), terminal: matching(result.terminal, WORKER_HANDLE_RE), mode: result.mode === 'chat' ? 'chat' : 'terminal', unobserved: state !== 'ready' };
	}
	if (result && state === 'outcome_unknown') return { outcome: 'unknown', ...(dispatchId ? { dispatchId } : {}), error: errorText(call, 'the start outcome is unknown') };
	if (result) return { outcome: 'failed', ...(dispatchId ? { dispatchId } : {}), error: oneLine(String(result.lastError ?? '') || errorText(call, `the worker did not start (${state ?? 'no state'})`)) };
	const failure = objectFields(reply?.error);
	const data = objectFields(failure?.data);
	if (failure && typeof failure.code === 'string' && UNKNOWN_OUTCOME_CODES.includes(failure.code)) {
		if (objectFields(data?.recovery)?.disposition === 'not_sent') return { outcome: 'not-sent', error: errorText(call, 'orca did not run the start') };
		const requestId = matching(data?.orchestrationRequestId, ORCA_REQUEST_ID_RE);
		const failedDispatch = matching(data?.dispatchId, ORCA_DISPATCH_ID_RE);
		return { outcome: 'unknown', ...(requestId ? { requestId } : {}), ...(failedDispatch ? { dispatchId: failedDispatch } : {}), error: errorText(call, 'the start outcome is unknown') };
	}
	return { outcome: 'failed', error: errorText(call, call.exitCode === null ? 'orca could not be run' : `orca exited ${call.exitCode}`) };
}

/** The wait a worker reports: the full view's observation.agentWait (null: Orca looked, none), else the concise view's waitingOnHuman. */
function waitOf(result: Record<string, unknown>): WorkerWait {
	const observation = jsonObject(result.observation);
	if (observation && 'agentWait' in observation) return observation.agentWait === null ? 'not-waiting' : 'waiting';
	if (typeof result.waitingOnHuman === 'boolean') return result.waitingOnHuman ? 'waiting' : 'not-waiting';
	return 'unknown';
}

/** One worker from a worker-list row or a worker-show result (concise or full), or null when it names no dispatch. */
export function readWorker(value: unknown): WorkerObservation | null {
	const fields = jsonObject(value);
	if (!fields) return null;
	const dispatch = jsonObject(fields.dispatch);
	const projection = jsonObject(fields.projection);
	const terminal = jsonObject(fields.terminal);
	const dispatchId = matching(fields.dispatchId, ORCA_DISPATCH_ID_RE) ?? matching(dispatch?.id, ORCA_DISPATCH_ID_RE);
	if (!dispatchId) return null;
	const liveness = word(fields.liveness) ?? word(jsonObject(projection?.liveness)?.verdict);
	const followUpOf = dispatch && 'followUpOf' in dispatch ? (matching(dispatch.followUpOf, ORCA_DISPATCH_ID_RE) ?? null) : undefined;
	const worktreePath = typeof terminal?.worktreePath === 'string' && terminal.worktreePath.startsWith('/') ? terminal.worktreePath : undefined;
	return {
		dispatchId,
		...optional('taskId', matching(fields.taskId, ORCA_TASK_ID_RE) ?? matching(dispatch?.taskId, ORCA_TASK_ID_RE)),
		...optional('runId', matching(fields.runId, ORCA_RUN_ID_RE) ?? matching(dispatch?.runId, ORCA_RUN_ID_RE)),
		...optional('state', word(fields.state) ?? word(jsonObject(projection?.stage)?.worker)),
		...optional('liveness', liveness),
		...optional('terminal', matching(fields.terminal, WORKER_HANDLE_RE) ?? matching(terminal?.handle, WORKER_HANDLE_RE)),
		...optional('terminalState', word(fields.terminalState) ?? word(jsonObject(projection?.resource)?.terminalState)),
		...(followUpOf !== undefined ? { followUpOf } : {}),
		...optional('worktreePath', worktreePath),
		waiting: waitOf(fields),
	};
}

const optional = <K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> => (value === undefined ? {} : ({ [key]: value } as Record<K, string>));

/** One page of `worker-list`: its workers and the cursor of the next page (null on the last). */
export function readWorkerPage(call: OrcaCall): { workers: WorkerObservation[]; nextCursor: string | null } | null {
	const result = resultOf(call);
	if (call.exitCode !== 0 || !result) return null;
	const workers = listField(result.workers).flatMap((row) => readWorker(row) ?? []);
	return { workers, nextCursor: matching(result.nextCursor, CURSOR_RE) ?? null };
}

/** The tasks `task-list` reports, or null when it failed. */
export function readTaskList(call: OrcaCall): OrcaTaskRow[] | null {
	const result = resultOf(call);
	if (call.exitCode !== 0 || !result) return null;
	return listField(result.tasks).flatMap((row) => {
		const fields = jsonObject(row);
		const id = matching(fields?.id, ORCA_TASK_ID_RE);
		return id ? [{ id, status: word(fields?.status) ?? 'unknown', title: oneLine(String(fields?.title ?? '')) }] : [];
	});
}

/** Every worker of a Run, following nextCursor; null when Orca could not be read (the caller keeps its last known state). */
export async function listRunWorkers(run: string, options: OrchestrationOptions): Promise<WorkerObservation[] | null> {
	const workers: WorkerObservation[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < MAX_PAGES; page++) {
		const read = readWorkerPage(await runOrchestration({ command: 'worker-list', run, ...(cursor ? { cursor } : {}) }, options));
		if (!read) return null;
		workers.push(...read.workers);
		if (!read.nextCursor) break;
		cursor = read.nextCursor;
	}
	return workers;
}

/** One worker in full (its followUpOf, its wait, its worktree), or null when Orca could not be read. */
export async function showWorker(dispatch: string, options: OrchestrationOptions): Promise<WorkerObservation | null> {
	const call = await runOrchestration({ command: 'worker-show', dispatch, full: true }, options);
	return call.exitCode === 0 ? readWorker(resultOf(call)) : null;
}
