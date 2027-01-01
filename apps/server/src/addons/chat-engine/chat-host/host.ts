#!/usr/bin/env bun
// The chat engine's host: one process per owner, a root plan or a project, that runs the owner's main session (a plan session, or a project's
// main session) through the Agent SDK against the user's own `claude`. The server starts it detached, and only on the user's Start chat session
// or Resume in chat click, so the session survives dashboard restarts. It never stops for idleness (a peer's message would be lost while it is
// down); it stops when told to (`stop` on its socket, SIGTERM), when a terminal takes its session over, or when its plan or project disappears
// from disk.
//
//   bun apps/server/src/addons/chat-engine/chat-host/host.ts --owner plan:<root plan>|project:<id> --session <uuid> --mode new|resume [--permission-mode <mode>] [--model <model>]
//   bun apps/server/src/addons/chat-engine/chat-host/host.ts --owner project:<id> --ask --session <uuid> --mode new [--model <model>]
//
// With --ask it runs the project's Brainstorm session instead (specs/core/terminal-and-chat.md, "The Brainstorm session"): keyed `ask:<project>`, never registered as
// any main session, in the default permission mode for good (never plan mode: its prompt forbids the workspace writes), with the read-only tool decision of ask-policy.ts as its hook and its canUseTool (no card ever), no
// settings files (so no hook, allow rule or MCP server of the user's or the repo's), and the same sandbox and guard hook as a chat session.
//
// Start, in this order: the checks (switches, the pinned SDK, `claude --version`), the session's holders (an orphaned chat child is
// stopped, a terminal holding the session refuses the start), the socket, the registration (engine chat with this pid, under the registry
// lock), and only then `claude`. Its files and socket protocol: protocol.ts. Rows: rows.ts. The PreToolUse guard: guard-hook.ts.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { claudeEnv } from '@agent-planner/core/integrations/claude-env.ts';
import { DEFAULT_PORT, chatHostKey, chatHostOwner, clearStaleChatHosts, socketAccepts } from '@agent-planner/core/integrations/daemon.ts';
import { errorMessage, withFileLock, writeFileAtomic } from '@agent-planner/core/storage/fs-safe.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { planDir } from '@agent-planner/core/storage/doc-store.ts';
import { ensureBrainstormWorkspace } from '@agent-planner/core/storage/brainstorm-workspace.ts';
import { HOME_DIR, brainstormWorkspace, dataDir, projectDir, projectOfScope, projectScope } from '@agent-planner/core/storage/locations.ts';
import { homeRepo, projectRepos } from '@agent-planner/core/storage/project-repos.ts';
import { PLAN_ID_RE, listPlanIds } from '@agent-planner/core/storage/plans.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { resumeFolder } from '@agent-planner/core/storage/resume-folder.ts';
import { SESSION_ID_RE, planRegistration, processRunning, projectRegistration, readRegistry, transcriptMtime, transcriptPath, updateRegistry } from '@agent-planner/core/storage/sessions.ts';
import { commandNamesSession, sessionHolders } from '@agent-planner/core/storage/session-holders.ts';
import { rootPlanOf } from '@agent-planner/core/storage/subplans.ts';
import { projectExists, projectOf } from '@agent-planner/core/storage/projects.ts';
import type { MainSessionEntry, MainSessionOwner, SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { withImageDataCap } from '../../../chat-rows.ts';
import { readTranscriptLines } from '../../../transcript.ts';
import { type NetworkGuard, guardHook } from './guard-hook.ts';
import { networkViewAddress, networkViewPaths, readNetworkViewSetting } from '@agent-planner/core/integrations/network-view.ts';
import { chatSandbox, excludedCommandAskRules, sessionSettingsSources } from './sandbox.ts';
import { ENDED_STATES, IMAGE_BASE64_MAX, askHostKey, JsonLineReader, MAX_COMMAND_LINE, chatHostPaths, chatSendAction, chatSendDetail, chatSendPreview, encodeLine, followReportedMode, isPermissionMode, readChatHostRecord, readChatHostRecordAt, slashCommandOf, terminalOnlyCommand, terminalOnlyError, type ChatAccount, type ChatCommandHint, type ChatHostRecord, type ChatHostState, type ChatHostStatus, type ChatModelChoice, type ChatImageBlock, type ChatPermissionMode, type HostCommand, type HostEvent, type HostReply } from './protocol.ts';
import { FEEDBACK_CAP, PromptRegistry, isPromptDecision, parseAnswers } from './prompts.ts';
import { ChatEngineRows } from './rows.ts';
import { askSessionOptions, type AskScope, type HostRun } from './ask-policy.ts';
import { runOnHost as hostRun } from './host-run.ts';
import { reapMarked, stopServers, workspaceMarkerEntry } from '@agent-planner/core/integrations/brainstorm-servers.ts';
import { orientationBlock } from './ask-orient.ts';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { checkChatEngine, claudeExecutable, type SdkHookCallback, type SdkQuery, type SdkQueryOptions, type SdkSpawnOptions, type SdkSpawnedProcess, type SdkUserMessage } from './sdk.ts';

/** At most this many chat sessions run at once (they share one login and its usage limit). */
export const CHAT_HOST_CAP = 3;
// Claude Code exits 1 when its input closes right after an interrupted turn (Step 0a): with one of these last, that exit is a clean stop.
const ABORTED_REASONS = new Set(['aborted_streaming', 'aborted_tools']);
const MODEL_RE = /^[A-Za-z0-9._:[\]-]{1,80}$/;
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
type EffortLevel = (typeof EFFORT_LEVELS)[number];
const isEffortLevel = (value: unknown): value is EffortLevel => EFFORT_LEVELS.some((level) => level === value);
const COMMAND_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_MESSAGE_CHARS = 200_000;
const TRANSCRIPT_MS = 150;
// The holders of the session, the plan folder and the registry are read on the suite's shortened poll in tests (DASHBOARD_POLL_MS).
const WATCH_MS = Math.min(2000, Math.max(20, Number(process.env.DASHBOARD_POLL_MS) || 2000));
// After a result, the transcript gets this long to deliver the turn's final rows before its unreplaced drafts close as interrupted.
const DRAFT_GRACE_ABORTED_MS = 500;
const DRAFT_GRACE_COMPLETED_MS = 3000;
const STOP_WAIT_MS = 5000;
const KILL_WAIT_MS = 3000;

// --- arguments -----------------------------------------------------------------------------------------------------------

function fail(message: string): never {
	console.error(`[chat-host] ${message}`);
	process.exit(2);
}

function parseArgs(argv: string[]): { owner: MainSessionOwner; sessionId: string; mode: 'new' | 'resume'; ask: boolean; permissionMode?: ChatPermissionMode; model?: string; effort?: EffortLevel } {
	const value = (name: string) => {
		const at = argv.indexOf(`--${name}`);
		return at === -1 ? undefined : argv[at + 1];
	};
	const owner = chatHostOwner(value('owner'));
	const sessionId = value('session');
	const mode = value('mode');
	const permissionMode = value('permission-mode');
	const model = value('model');
	const effort = value('effort');
	if (!owner) fail('--owner plan:<root plan id> or project:<project id> is required');
	if (!sessionId || !SESSION_ID_RE.test(sessionId)) fail('--session <session uuid> is required');
	if (mode !== 'new' && mode !== 'resume') fail('--mode new|resume is required');
	if (permissionMode !== undefined && !isPermissionMode(permissionMode)) fail('--permission-mode must be default, plan, acceptEdits or auto');
	if (model !== undefined && !MODEL_RE.test(model)) fail('--model is not a model name');
	if (effort !== undefined && !isEffortLevel(effort)) fail('--effort must be low, medium, high, xhigh or max');
	const ask = argv.includes('--ask');
	if (ask && (owner.kind !== 'project' || mode !== 'new' || permissionMode !== undefined)) fail('--ask takes --owner project:<id> and --mode new, and no --permission-mode (it keeps the default mode)');
	return { owner, sessionId, mode, ask, ...(permissionMode && { permissionMode }), ...(model && { model }), ...(effort && { effort }) };
}

const args = parseArgs(process.argv.slice(2));
const { owner, sessionId } = args;
/** The Brainstorm session: read only, never a main session (the header above). */
const asking = args.ask;
const hostKey = asking ? askHostKey(owner.id) : chatHostKey(owner);
const ownerLabel = `${asking ? 'the Brainstorm session of ' : ''}${owner.kind} "${owner.id}"`;
const stateDir = runtimeDir();
const plansBase = dataDir();
// A new session starts in the home repo; a resume goes back to the listed repo the session registered from.
const recordedRegistry = args.mode === 'resume' ? readRegistry(stateDir) : null;
const recordedCwd = recordedRegistry ? (owner.kind === 'plan' ? recordedRegistry.plans : recordedRegistry.projects)[owner.id]?.cwd : undefined;
const where = resumeFolder(plansBase, owner, recordedCwd, homeRepo());
const repoRoot = where.folder;
const paths = chatHostPaths(stateDir, hostKey);
const port = Number(process.env.DASHBOARD_PORT || DEFAULT_PORT);
// The network view's files (next to the machine's list) and, on each tool call, its port and address: the session reaches neither.
const networkFiles = Object.values(networkViewPaths(process.env));
const networkGuard = (): NetworkGuard => {
	const setting = readNetworkViewSetting(process.env);
	const address = networkViewAddress(setting);
	return { port: setting.port, address: address ? `${address.host}:${address.port}` : null, files: networkFiles };
};
const epoch = randomBytes(4).toString('hex');
const stored = asking ? null : readChatHostRecord(stateDir, owner);
// A resumed session keeps the mode and model it last ran with, unless the start names others. The Brainstorm session keeps the default mode for good: every call is decided by ask-policy.ts.
let permissionMode: ChatPermissionMode = asking ? 'default' : (args.permissionMode ?? (stored?.sessionId === sessionId ? stored.mode : 'default'));
let model: string | null = args.model ?? (stored?.sessionId === sessionId ? stored.model : null);
// Set only while `claude` reports a mode the page may not set (followReportedMode); never written to the record, so a resume never starts in it.
let reportedMode: string | null = null;
/** The Brainstorm session's effort: set by `--effort` or `set-effort`, null while the model's own applies. */
let effort: EffortLevel | null = args.effort ?? null;

// --- state ---------------------------------------------------------------------------------------------------------------

let state: ChatHostState = 'starting';
let endReason: string | undefined;
let models: ChatModelChoice[] = [];
let commands: ChatCommandHint[] = [];
let account: ChatAccount = { apiProvider: null, subscriptionType: null };
let apiKeySource: string | null = null;
let costUsd = 0;
let claudeVersion: string | null = null;
let lastTerminalReason: string | null = null;
let stopping = false;
let ending = false;
let query: SdkQuery | null = null;
let child: ChildProcessWithoutNullStreams | null = null;
let childStderr = '';
const rows = new ChatEngineRows();
const prompts = new PromptRegistry(hostKey, epoch, promptsChanged);
const clients = new Set<net.Socket>();
const replayWaiters = new Map<string, (outcome: 'delivered' | 'failed') => void>();
const timers: ReturnType<typeof setInterval>[] = [];
let server: net.Server | null = null;

/** The SDK's input: user messages queue here until `query()` takes them; closing it ends the session's input. */
class InputQueue implements AsyncIterable<SdkUserMessage> {
	readonly #items: SdkUserMessage[] = [];
	#wake: (() => void) | null = null;
	#closed = false;

	get closed(): boolean {
		return this.#closed;
	}

	push(message: SdkUserMessage): boolean {
		if (this.#closed) return false;
		this.#items.push(message);
		this.#wake?.();
		return true;
	}

	close(): void {
		this.#closed = true;
		this.#wake?.();
	}

	async *[Symbol.asyncIterator](): AsyncGenerator<SdkUserMessage> {
		for (;;) {
			const next = this.#items.shift();
			if (next) {
				yield next;
				continue;
			}
			if (this.#closed) return;
			await new Promise<void>((resolve) => {
				this.#wake = resolve;
			});
			this.#wake = null;
		}
	}
}
const input = new InputQueue();

// --- record, status, clients ---------------------------------------------------------------------------------------------

function writeRecord(pid: number | null): void {
	const record: ChatHostRecord = { pid, owner: hostKey, sessionId, epoch, mode: permissionMode, model, state, ...(endReason && { reason: endReason }), updatedAt: new Date().toISOString() };
	writeFileAtomic(paths.record, `${JSON.stringify(record, null, 2)}\n`);
}

const autoAvailable = (): boolean => models.find((choice) => choice.value === (model ?? 'default'))?.supportsAutoMode === true;

function status(): ChatHostStatus {
	return { owner: hostKey, sessionId, epoch, pid: process.pid, state, ...(endReason && { reason: endReason }), mode: permissionMode, ...(reportedMode && { reportedMode }), model, autoAvailable: autoAvailable(), models, commands, account, apiKeySource, costUsd, claudeVersion };
}

function broadcast(event: HostEvent): void {
	const line = encodeLine(event);
	for (const socket of clients) if (!socket.destroyed) socket.write(line);
}

function setState(next: ChatHostState): void {
	if (state === next || ENDED_STATES.includes(state)) return;
	state = next;
	writeRecord(process.pid);
	broadcast({ type: 'status', status: status() });
}

const statusChanged = (): void => {
	writeRecord(ending ? null : process.pid);
	broadcast({ type: 'status', status: status() });
};

// Every open card goes out whole on each change; an open card means the session waits on the user.
function promptsChanged(): void {
	broadcast({ type: 'prompts', epoch, prompts: prompts.cards() });
	if (prompts.size > 0) setState('waiting');
	else if (state === 'waiting') setState('working');
}

// Rows changed since the last push go out together on the next tick; a draft replaced in between is never sent.
let pushedRev = 0;
let pushQueued = false;
function rowsChanged(): void {
	if (pushQueued) return;
	pushQueued = true;
	setTimeout(() => {
		pushQueued = false;
		const changed = rows.log.since(pushedRev);
		pushedRev = rows.log.rev;
		if (changed.length) broadcast({ type: 'rows', epoch, reset: false, rows: withImageDataCap(changed) });
	}, 0);
}

// --- the transcript ------------------------------------------------------------------------------------------------------

let transcriptFile: string | null = null;
let transcriptOffset = 0;
function syncTranscript(): void {
	transcriptFile ??= transcriptPath(sessionId);
	if (!transcriptFile) return;
	const { lines, nextOffset } = readTranscriptLines(transcriptFile, transcriptOffset);
	transcriptOffset = nextOffset;
	let changed = false;
	for (const line of lines) if (rows.transcriptLine(line).length) changed = true;
	if (changed) rowsChanged();
}

// --- holders of the session (read by storage/session-holders.ts) --------------------------------------------------------------

function signalGroup(pid: number, signal: NodeJS.Signals): void {
	try {
		process.kill(-pid, signal);
	} catch {
		try {
			process.kill(pid, signal);
		} catch {
			// already gone
		}
	}
}

async function waitForExit(pid: number, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (processRunning(pid)) {
		if (Date.now() > deadline) return false;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return true;
}

/**
 * Before `claude` starts: a chat child left by a host that died (entrypoint sdk-ts, its command naming this session) is stopped; a terminal
 * holding the session refuses the start, so one transcript never has two writers. -> the refusal, or null.
 */
async function settleHolders(): Promise<string | null> {
	for (const holder of sessionHolders(sessionId)) {
		if (!commandNamesSession(holder.pid, sessionId)) continue;
		if (holder.entrypoint !== 'sdk-ts') return `a terminal session holds this session (pid ${holder.pid}): stop it first`;
		console.error(`[chat-host] stopping the orphaned chat child ${holder.pid} of session ${sessionId}`);
		signalGroup(holder.pid, 'SIGTERM');
		if (!(await waitForExit(holder.pid, KILL_WAIT_MS))) signalGroup(holder.pid, 'SIGKILL');
	}
	return null;
}

// --- registration --------------------------------------------------------------------------------------------------------

/** The owner's entry in a registry, and the registry with that entry replaced. */
const ownerEntry = (registry: SessionRegistry): MainSessionEntry | undefined => (owner.kind === 'plan' ? registry.plans : registry.projects)[owner.id];
const withOwnerEntry = (registry: SessionRegistry, entry: MainSessionEntry): SessionRegistry => (owner.kind === 'plan' ? { ...registry, plans: { ...registry.plans, [owner.id]: entry } } : { ...registry, projects: { ...registry.projects, [owner.id]: entry } });

function register(): string | null {
	// The Brainstorm session is no one's main session: it never enters the registry (its own cap, one per project, is its socket and start lock).
	if (asking) return null;
	let refusal: string | null = 'the registry could not be updated';
	updateRegistry(stateDir, (registry) => {
		// Every running chat session counts toward the cap, a project's as much as a plan's.
		const owners = [...Object.entries(registry.plans).map(([id, entry]) => ({ owner: { kind: 'plan' as const, id }, entry })), ...Object.entries(registry.projects).map(([id, entry]) => ({ owner: { kind: 'project' as const, id }, entry }))];
		const running = owners.filter(({ owner: other, entry }) => chatHostKey(other) !== hostKey && entry.engine === 'chat' && entry.hostPid != null && processRunning(entry.hostPid));
		if (running.length >= CHAT_HOST_CAP) {
			refusal = `${CHAT_HOST_CAP} chat sessions already run (${running.map(({ owner: other }) => `${other.kind} ${other.id}`).join(', ')}): stop one first`;
			return null;
		}
		const request = { registry, sessionId, engine: 'chat' as const, hostPid: process.pid, ...(where.listed && { cwd: where.folder }), lastActivityOf: (id: string) => transcriptMtime(id), hostRunning: processRunning };
		const result = owner.kind === 'plan' ? planRegistration({ ...request, planId: owner.id, project: projectOf(plansBase, owner.id) || null }) : projectRegistration({ ...request, projectId: owner.id });
		if (!result.ok) {
			refusal = result.error;
			return null;
		}
		refusal = null;
		return result.registry;
	});
	return refusal;
}

/** The session stays the owner's main session, parked: only this host's pid goes. */
function unregister(): void {
	if (asking) return;
	updateRegistry(stateDir, (registry) => {
		const entry = ownerEntry(registry);
		if (entry?.sessionId !== sessionId || entry.hostPid !== process.pid) return null;
		const { hostPid: _ended, ...parked } = entry;
		return withOwnerEntry(registry, parked);
	});
}

// --- watching: takeover, owner removed, registry --------------------------------------------------------------------------

const ownerOnDisk = (): boolean => (owner.kind === 'plan' ? listPlanIds(plansBase).includes(owner.id) : projectExists(plansBase, owner.id));

function watch(): void {
	if (ending) return;
	const taker = sessionHolders(sessionId).find((holder) => holder.pid !== child?.pid && holder.pid !== process.pid);
	if (taker) return void end('taken-over', `taken over by a terminal (pid ${taker.pid})`);
	if (!ownerOnDisk()) return void end('stopped', `the ${owner.kind} was removed from disk`);
	if (asking) return;
	const entry = ownerEntry(readRegistry(stateDir));
	if (entry && entry.sessionId !== sessionId) return void end('taken-over', `session ${entry.sessionId.slice(0, 8)}... became the ${owner.kind}'s main session`);
	// A pid cleared while this host was briefly unreachable is put back, so the session does not read as stale while it runs.
	if (entry?.engine === 'chat' && entry.hostPid !== process.pid) {
		updateRegistry(stateDir, (registry) => {
			const current = ownerEntry(registry);
			return current?.sessionId === sessionId && current.engine === 'chat' && current.hostPid !== process.pid ? withOwnerEntry(registry, { ...current, hostPid: process.pid }) : null;
		});
	}
}

// --- the SDK's messages --------------------------------------------------------------------------------------------------

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** A mode change made inside `claude` (a plan approval, EnterPlanMode or ExitPlanMode) reaches the host only this way. -> whether it changed. */
function readReportedMode(reported: unknown): boolean {
	const next = followReportedMode({ mode: permissionMode, reportedMode }, reported);
	if (next.mode === permissionMode && next.reportedMode === reportedMode) return false;
	permissionMode = next.mode;
	reportedMode = next.reportedMode;
	return true;
}

function readInitialization(result: unknown): void {
	const fields = objectFields(result);
	models = (Array.isArray(fields?.models) ? fields.models : []).flatMap((item): ChatModelChoice[] => {
		const choice = objectFields(item);
		return typeof choice?.value === 'string' ? [{ value: choice.value, displayName: typeof choice.displayName === 'string' ? choice.displayName : choice.value, supportsAutoMode: choice.supportsAutoMode === true }] : [];
	});
	commands = readCommands(fields?.commands);
	// Only the provider and the subscription: never the email or the organization (plan decision 6).
	const login = objectFields(fields?.account);
	account = { apiProvider: stringOrNull(login?.apiProvider), subscriptionType: stringOrNull(login?.subscriptionType) };
	claudeVersion = stringOrNull(fields?.claude_code_version) ?? claudeVersion;
}

function readCommands(value: unknown): ChatCommandHint[] {
	return (Array.isArray(value) ? value : []).flatMap((item): ChatCommandHint[] => {
		const command = objectFields(item);
		return typeof command?.name === 'string' ? [{ name: command.name, description: typeof command.description === 'string' ? command.description : '', argumentHint: typeof command.argumentHint === 'string' ? command.argumentHint : '' }] : [];
	});
}

function onResult(fields: Record<string, unknown>): void {
	if (typeof fields.total_cost_usd === 'number') costUsd = fields.total_cost_usd;
	lastTerminalReason = stringOrNull(fields.terminal_reason);
	syncTranscript();
	const aborted = lastTerminalReason !== null && ABORTED_REASONS.has(lastTerminalReason);
	setTimeout(
		() => {
			syncTranscript();
			if (rows.closeDrafts().length) rowsChanged();
		},
		aborted ? DRAFT_GRACE_ABORTED_MS : DRAFT_GRACE_COMPLETED_MS,
	);
	statusChanged();
}

function onMessage(message: unknown): void {
	const fields = objectFields(message);
	if (!fields) return;
	if (fields.type === 'stream_event') {
		if (fields.parent_tool_use_id == null && rows.streamEvent(fields.event, new Date().toISOString()).length) rowsChanged();
	} else if (fields.type === 'user') {
		if (fields.isReplay === true && typeof fields.uuid === 'string') replayWaiters.get(fields.uuid)?.('delivered');
	} else if (fields.type === 'result') {
		onResult(fields);
	} else if (fields.type === 'system') {
		// system/init arrives at the start of every turn (Step 0a): it refreshes what it reports and never starts a new session here.
		if (fields.subtype === 'init') {
			const source = stringOrNull(fields.apiKeySource);
			apiKeySource = source && source !== 'none' ? source : null;
			claudeVersion = stringOrNull(fields.claude_code_version) ?? claudeVersion;
			readReportedMode(fields.permissionMode);
			statusChanged();
		} else if (fields.subtype === 'status') {
			if (readReportedMode(fields.permissionMode)) statusChanged();
		} else if (fields.subtype === 'session_state_changed') {
			setState(fields.state === 'running' ? 'working' : fields.state === 'requires_action' ? 'waiting' : 'idle');
		} else if (fields.subtype === 'commands_changed') {
			commands = readCommands(fields.commands);
			statusChanged();
		}
	}
}

// --- commands from the server --------------------------------------------------------------------------------------------

function reply(socket: net.Socket, event: HostEvent): void {
	if (!socket.destroyed) socket.write(encodeLine(event));
}

/** A command as it came off the socket, checked field by field; null for anything else. */
function parseCommand(value: unknown): HostCommand | null {
	const fields = objectFields(value);
	if (!fields) return null;
	if (fields.type === 'hello') return { type: 'hello', since: typeof fields.since === 'number' ? fields.since : 0, epoch: typeof fields.epoch === 'string' ? fields.epoch : '' };
	const id = fields.id;
	if (typeof id !== 'string' || !COMMAND_ID_RE.test(id)) return null;
	if (fields.type === 'deliver' && typeof fields.text === 'string') {
		const images = fields.images === undefined ? [] : parseImages(fields.images);
		if (images === null) return null;
		// The page the message was sent from: a plan id, or a project page's `project:<id>`.
		const tracePlan = typeof fields.tracePlan === 'string' && (PLAN_ID_RE.test(fields.tracePlan) || projectOfScope(fields.tracePlan)) ? fields.tracePlan : undefined;
		return { type: 'deliver', id, text: fields.text, ...(typeof fields.confirmMs === 'number' && { confirmMs: fields.confirmMs }), ...(images.length && { images }), ...(tracePlan && { tracePlan }) };
	}
	if (fields.type === 'interrupt' || fields.type === 'stop') return { type: fields.type, id };
	if (fields.type === 'set-mode' && isPermissionMode(fields.mode)) return { type: 'set-mode', id, mode: fields.mode };
	if (fields.type === 'set-model' && typeof fields.model === 'string') return { type: 'set-model', id, model: fields.model };
	if (fields.type === 'set-effort' && typeof fields.effort === 'string') return { type: 'set-effort', id, effort: fields.effort };
	if (fields.type === 'prompt-answer' && typeof fields.promptId === 'string' && typeof fields.plan === 'string' && typeof fields.epoch === 'string' && isPromptDecision(fields.decision)) {
		const answers = fields.answers === undefined ? undefined : parseAnswers(fields.answers);
		if (answers === null) return null;
		const feedback = typeof fields.feedback === 'string' ? fields.feedback.slice(0, FEEDBACK_CAP * 4) : undefined;
		return { type: 'prompt-answer', id, promptId: fields.promptId, plan: fields.plan, epoch: fields.epoch, decision: fields.decision, ...(answers && { answers }), ...(feedback !== undefined && { feedback }) };
	}
	return null;
}

// Images reach Claude as image blocks: the types the API takes, a handful per message, each at most IMAGE_BASE64_MAX characters of base64.
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_IMAGES = 4;

function parseImages(value: unknown): ChatImageBlock[] | null {
	if (!Array.isArray(value) || value.length > MAX_IMAGES) return null;
	const images: ChatImageBlock[] = [];
	for (const item of value) {
		const image = objectFields(item);
		if (typeof image?.mediaType !== 'string' || !IMAGE_MEDIA_TYPES.has(image.mediaType) || typeof image.data !== 'string' || image.data.length > IMAGE_BASE64_MAX || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) return null;
		images.push({ mediaType: image.mediaType, data: image.data });
	}
	return images;
}

const running = (): boolean => query !== null && !ending && !stopping;

async function deliver(text: string, confirmMs: number, images: readonly ChatImageBlock[] = []): Promise<HostReply> {
	if (!running()) return { type: 'reply', id: '', ok: false, error: 'the chat session is not running' };
	if (!text.trim() && images.length === 0) return { type: 'reply', id: '', ok: false, error: 'the message is empty' };
	if (text.length > MAX_MESSAGE_CHARS) return { type: 'reply', id: '', ok: false, error: 'the message is too long' };
	const command = terminalOnlyCommand(text);
	if (command) return { type: 'reply', id: '', ok: false, error: terminalOnlyError(command) };
	const uuid = randomUUID();
	const replayed = new Promise<'delivered' | 'failed'>((resolve) => replayWaiters.set(uuid, resolve));
	// The text goes as written, newlines kept; `claude` replays it with this uuid once it takes it (delivered), else it waits in the queue.
	// Images go first, as a pasted image does in the terminal prompt, then the text.
	const content = images.length ? [...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })), ...(text.trim() ? [{ type: 'text', text }] : [])] : text;
	if (!input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid, origin: { kind: 'human' } })) {
		replayWaiters.delete(uuid);
		return { type: 'reply', id: '', ok: false, error: 'the chat session is not running' };
	}
	const outcome = await Promise.race([replayed, new Promise<'queued'>((resolve) => setTimeout(() => resolve('queued'), confirmMs))]);
	replayWaiters.delete(uuid);
	if (outcome === 'failed') return { type: 'reply', id: '', ok: false, error: 'the chat session ended before it took the message' };
	return { type: 'reply', id: '', ok: true, delivery: { state: outcome, uuid } };
}

/**
 * Where a message sent from a page is traced, when that page is this host's: a plan (this root plan or one of its sub plans, or a plan of this
 * project, whose session this is while the plan has none of its own) traces in its folder, the project page (`project:<id>`) in the project's.
 * null for a page that is not this host's.
 */
function traceFolderOf(page: string): string | null {
	if (owner.kind === 'project' && page === projectScope(owner.id)) return projectDir(plansBase, owner.id);
	if (!listPlanIds(plansBase).includes(page)) return null;
	const mine = owner.kind === 'plan' ? rootPlanOf(plansBase, page) === owner.id : projectOf(plansBase, page) === owner.id;
	return mine ? planDir(plansBase, page) : null;
}

/**
 * The message's chat.send line, with its outcome, and chat.command for a slash command it delivered, in the trace of the page it was sent from
 * (traceFolderOf). The host writes them, not the route: a dashboard restart cuts the route's wait for the outcome, and the host outlives it. A
 * page that is not this host's is not traced here, and the reply then lets the route trace it.
 */
function traceDelivery(command: Extract<HostCommand, { type: 'deliver' }>, reply: HostReply): HostReply {
	const tracePlan = asking ? undefined : command.tracePlan;
	const traceRoot = tracePlan ? traceFolderOf(tracePlan) : null;
	if (!tracePlan || !traceRoot) return reply;
	const state = reply.ok && reply.delivery ? reply.delivery.state : 'failed';
	const event = { trace: 'tr_chat', plan: tracePlan, actor: 'user', session: sessionId, target: tracePlan.startsWith('project:') ? tracePlan : `plan:${tracePlan}` } as const;
	appendTraceEvent(traceRoot, { ...event, action: chatSendAction(state), detail: chatSendDetail(sessionId, chatSendPreview(command.text, command.images?.length ?? 0), state) });
	const slash = slashCommandOf(command.text);
	if (slash && state !== 'failed') appendTraceEvent(traceRoot, { ...event, action: 'chat.command', detail: slash });
	return { ...reply, traced: true };
}

async function runCommand(command: Exclude<HostCommand, { type: 'hello' }>): Promise<HostReply> {
	const failed = (error: string): HostReply => ({ type: 'reply', id: command.id, ok: false, error });
	if (command.type === 'deliver') return traceDelivery(command, { ...(await deliver(command.text, Math.min(30000, Math.max(0, command.confirmMs ?? 6000)), command.images)), id: command.id });
	if (command.type === 'stop') {
		void stop();
		return { type: 'reply', id: command.id, ok: true };
	}
	if (command.type === 'prompt-answer') {
		const { id: _id, type: _type, ...answer } = command;
		const outcome = prompts.answer(answer);
		return outcome.ok ? { type: 'reply', id: command.id, ok: true } : { type: 'reply', id: command.id, ok: false, error: outcome.error, code: outcome.code };
	}
	if (!running() || !query) return failed('the chat session is not running');
	try {
		if (command.type === 'interrupt') {
			await query.interrupt();
		} else if (command.type === 'set-mode') {
			if (asking) return failed('the Brainstorm session keeps its permission mode');
			if (command.mode === 'auto' && !autoAvailable()) return failed('auto mode is not available for this model');
			await query.setPermissionMode(command.mode);
			permissionMode = command.mode;
			reportedMode = null;
			statusChanged();
		} else if (command.type === 'set-effort') {
			// Only the Brainstorm session has an effort choice, and only one of the fixed levels (`default` puts it back to the model's own).
			if (!asking) return failed('only the Brainstorm session has an effort choice');
			const level = command.effort === 'default' ? null : command.effort;
			if (level !== null && !isEffortLevel(level)) return failed('not one of the effort levels');
			if (!query.applyFlagSettings) return failed('this Agent SDK cannot change the effort of a running session');
			await query.applyFlagSettings({ effortLevel: level });
			effort = level;
		} else {
			if (!models.some((choice) => choice.value === command.model)) return failed('not one of the models this session offers');
			await query.setModel(command.model);
			model = command.model;
			if (permissionMode === 'auto' && !autoAvailable()) {
				await query.setPermissionMode('default');
				permissionMode = 'default';
				reportedMode = null;
			}
			statusChanged();
		}
	} catch (err) {
		return failed(errorMessage(err).slice(0, 200));
	}
	return { type: 'reply', id: command.id, ok: true };
}

function onCommand(socket: net.Socket, value: unknown): void {
	const command = parseCommand(value);
	if (!command) return;
	if (command.type === 'hello') {
		const reset = command.epoch !== epoch;
		reply(socket, { type: 'rows', epoch, reset, rows: withImageDataCap(reset ? rows.log.rows() : rows.log.since(command.since)) });
		reply(socket, { type: 'prompts', epoch, prompts: prompts.cards() });
		reply(socket, { type: 'status', status: status() });
		return;
	}
	void runCommand(command).then((event) => reply(socket, event));
}

async function listen(): Promise<void> {
	rmSync(paths.socket, { force: true });
	server = net.createServer((socket) => {
		clients.add(socket);
		socket.setEncoding('utf8');
		const reader = new JsonLineReader(MAX_COMMAND_LINE);
		socket.on('data', (chunk: string) => {
			try {
				for (const value of reader.push(chunk)) onCommand(socket, value);
			} catch {
				socket.destroy();
			}
		});
		socket.on('close', () => clients.delete(socket));
		socket.on('error', () => clients.delete(socket));
	});
	const listening = server;
	// The socket is created owner-only from the start (umask), then set again in case the umask was not honoured.
	const umask = process.umask(0o177);
	try {
		await new Promise<void>((resolve, reject) => {
			listening.once('error', reject);
			listening.listen(paths.socket, () => resolve());
		});
	} finally {
		process.umask(umask);
	}
	chmodSync(paths.socket, 0o600);
}

// --- running and ending --------------------------------------------------------------------------------------------------

/** The child gets a process group of its own, so a stop takes its tools' processes with it. */
function spawnChild(options: SdkSpawnOptions): SdkSpawnedProcess {
	const spawned = spawn(options.command, options.args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true, signal: options.signal });
	child = spawned;
	spawned.stderr.setEncoding('utf8');
	spawned.stderr.on('data', (chunk: string) => {
		childStderr = (childStderr + chunk).slice(-2000);
		process.stderr.write(chunk);
	});
	return spawned;
}

const childRunning = (): boolean => child?.pid !== undefined && child.exitCode === null && child.signalCode === null;

/** The user's stop: an open turn is interrupted, the input closes, and `claude` gets a few seconds to exit on its own. */
async function stop(): Promise<void> {
	if (stopping || ending) return;
	stopping = true;
	statusChanged();
	if (query && (state === 'working' || state === 'waiting')) await query.interrupt().catch(() => undefined);
	input.close();
	setTimeout(() => void end('stopped'), STOP_WAIT_MS).unref();
}

/** One step of ending. A step that fails (its folder removed under it, the registry unreadable) is logged and the next step still runs. */
function endStep(name: string, step: () => void): void {
	try {
		step();
	} catch (err) {
		console.error(`[chat-host] ${hostKey}: ${name} failed while ending: ${errorMessage(err)}`);
	}
}

/** The last resort: `claude`'s group is killed outright and the host exits, so a host never outlives a stop it was asked for. */
function exitNow(code: number): never {
	if (childRunning() && child?.pid !== undefined) signalGroup(child.pid, 'SIGKILL');
	endStep('removing the socket', () => rmSync(paths.socket, { force: true }));
	process.exit(code);
}

async function end(finalState: ChatHostState, reason?: string): Promise<never> {
	if (ending) return new Promise<never>(() => undefined);
	ending = true;
	// Every step below is bounded, but should one still hang, the host exits anyway once claude has had its time to stop.
	setTimeout(() => exitNow(1), KILL_WAIT_MS + 2000);
	for (const timer of timers) clearInterval(timer);
	input.close();
	for (const settle of replayWaiters.values()) settle('failed');
	replayWaiters.clear();
	endStep('closing the cards', () => prompts.closeAll());
	if (childRunning() && child?.pid !== undefined) {
		const pid = child.pid;
		signalGroup(pid, 'SIGTERM');
		if (!(await waitForExit(pid, KILL_WAIT_MS))) signalGroup(pid, 'SIGKILL');
	}
	endStep('closing the query', () => query?.close());
	endStep('reading the last rows', () => {
		syncTranscript();
		if (rows.closeDrafts().length) rowsChanged();
	});
	endStep('clearing hostPid', unregister);
	state = finalState;
	endReason = reason;
	endStep('writing the record', () => writeRecord(null));
	broadcast({ type: 'status', status: status() });
	await new Promise((resolve) => setTimeout(resolve, 20));
	for (const socket of clients) socket.end();
	server?.close();
	endStep('removing the socket', () => rmSync(paths.socket, { force: true }));
	console.error(`[chat-host] ${hostKey}: ${finalState}${reason ? ` (${reason})` : ''}`);
	process.exit(0);
}

/** SIGTERM and SIGINT end the host whether or not `claude` still runs; a second one while it ends exits at once. */
function onStopSignal(signal: 'SIGTERM' | 'SIGINT'): void {
	if (ending) exitNow(1);
	void end('stopped', `the host was stopped (${signal})`);
}

/**
 * A start refused before this host registered: the record says why, and nothing else changed. The record is written before the socket goes:
 * closing the server resets a connection the server has not accepted yet, and that client then reads the record at once (startChatHost), so
 * it must already hold the reason.
 */
function refuse(reason: string): never {
	state = 'stopped';
	endReason = reason;
	writeRecord(null);
	if (server) {
		server.close();
		rmSync(paths.socket, { force: true });
	}
	console.error(`[chat-host] ${hostKey}: not started: ${reason}`);
	process.exit(3);
}

/** Where the Brainstorm session may read: the project's repos and the data folder but its runtime folder, read again on each call (a repo can be added while it runs). */
const askScope = (): AskScope => ({ roots: [...projectRepos(owner.id, plansBase).map((repo) => repo.path), plansBase], hidden: [stateDir, path.join(plansBase, '.runtime'), path.join(plansBase, 'library', 'asks')], cliDir: path.join(HOME_DIR, 'apps', 'cli'), cwd: repoRoot, workspace: brainstormWorkspace(plansBase, owner.id) });

/** The Brainstorm workspace is made (owner only) before the session starts, so its path is real and its real path is the one the policy compares. */
function ensureWorkspace(): void {
	ensureBrainstormWorkspace(plansBase, owner.id);
	// Whatever a crashed host's session left running in this workspace (a throwaway dashboard, a command's process) ends before a new session starts.
	stopWorkspaceProcesses();
}

/** Ends every throwaway dashboard and stray process of this project's Brainstorm workspace: at a session's start and when the host exits. */
function stopWorkspaceProcesses(): void {
	const workspace = brainstormWorkspace(plansBase, owner.id);
	try {
		stopServers(workspace);
		reapMarked(workspaceMarkerEntry(workspace));
	} catch {
		// nothing to stop
	}
}

/** Runs ask-card.ts or brainstorm-workspace.ts for the Brainstorm session, fenced (host-run.ts: the guard again, ask-card under a Seatbelt profile, a process group killed at the limit). */
function runOnHost(run: HostRun): Promise<{ code: number; output: string }> {
	return hostRun(run, { plansBase, projectId: owner.id, projectDir: projectDir(plansBase, owner.id), sessionId, scope: askScope(), homeDir: HOME_DIR, cwd: repoRoot });
}

/** One trace line per workspace write the policy allowed, actor `ask-session`. */
function traceWorkspaceWrite(write: { tool: string; file: string; bytes: number }): void {
	appendTraceEvent(projectDir(plansBase, owner.id), { trace: newTraceId(), plan: projectScope(owner.id), actor: 'ask-session', session: sessionId, action: 'workspace.write', target: path.relative(brainstormWorkspace(plansBase, owner.id), write.file).slice(0, 120), detail: `${write.tool} ${write.bytes} bytes` });
}

/** One trace line per WebSearch or WebFetch the session ran or was refused (actor `ask-session`): the tool, the query or host and path, and the result. */
function traceWebCall(call: { tool: string; target: string; allowed: boolean; reason?: string }): void {
	appendTraceEvent(projectDir(plansBase, owner.id), { trace: newTraceId(), plan: projectScope(owner.id), actor: 'ask-session', session: sessionId, action: call.tool === 'WebFetch' ? 'web.fetch' : 'web.search', target: call.target, detail: call.allowed ? 'allowed' : `denied: ${call.reason ?? ''}` });
}

/** What a starting Brainstorm session is told about its tools, its rules and the project's live ask cards, read from the store now (a new session, and the fresh one after /clear). */
function askOrientation(): string {
	if (owner.kind !== 'project') return '';
	const store = createPendingStore({ root: projectDir(plansBase, owner.id), useDb: false });
	try {
		return orientationBlock(askScope(), store.scan());
	} catch {
		return '';
	} finally {
		store.close();
	}
}

/** The Brainstorm session's `query()` options: askSessionOptions (what makes it read only) with this host's paths, spawner, session and sandbox. */
function askOptions(executable: string, guard: SdkHookCallback): SdkQueryOptions {
	ensureWorkspace();
	return {
		pathToClaudeCodeExecutable: executable,
		spawnClaudeCodeProcess: spawnChild,
		cwd: repoRoot,
		includePartialMessages: true,
		sessionId,
		...(model && { model }),
		...(effort && { effort }),
		// Its commands that write (ask-card.ts, brainstorm-workspace.ts) are run by the dashboard, not in this sandbox (runOnHost), so the sandbox keeps only the working folder.
		sandbox: chatSandbox(paths.dir, networkFiles),
		...askSessionOptions(askScope, guard, { ...claudeEnv(process.env), DASHBOARD_HEADLESS_SESSION: '1', DASHBOARD_ASK_SESSION: '1', DASHBOARD_ASK_PROJECT: owner.id, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' }, askOrientation(), traceWorkspaceWrite, runOnHost, traceWebCall),
	};
}

async function run(): Promise<void> {
	mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
	if (await socketAccepts(paths.socket)) fail(`a chat host already runs for ${ownerLabel}`);
	// Two starts of one owner at once: the second sees the first's fresh claim and leaves its record alone.
	const claimed = withFileLock(paths.lock, () => {
		const current = readChatHostRecordAt(stateDir, hostKey);
		const starting = current?.pid != null && current.pid !== process.pid && current.state === 'starting' && processRunning(current.pid) && Date.now() - Date.parse(current.updatedAt) < 60_000;
		if (starting) return false;
		writeRecord(process.pid);
		return true;
	});
	if (!claimed) fail(`another chat host is starting for ${ownerLabel}`);

	if (!ownerOnDisk()) refuse(`there is no ${owner.kind} "${owner.id}"`);
	if (owner.kind === 'plan' && rootPlanOf(plansBase, owner.id) !== owner.id) refuse(`"${owner.id}" is a sub plan: it uses its root plan's chat session`);
	const check = await checkChatEngine(process.env);
	if (!check.ok) refuse(check.reason);
	claudeVersion = check.value.claudeVersion;
	const executable = claudeExecutable(process.env);
	if (!executable) refuse('claude was not found on PATH');
	const held = await settleHolders();
	if (held) refuse(held);

	await listen();
	await clearStaleChatHosts(stateDir);
	const refusal = register();
	if (refusal) refuse(refusal);
	process.on('SIGTERM', () => onStopSignal('SIGTERM'));
	process.on('SIGINT', () => onStopSignal('SIGINT'));
	process.on('exit', () => {
		if (childRunning() && child?.pid !== undefined) signalGroup(child.pid, 'SIGKILL');
		if (asking) stopWorkspaceProcesses();
	});

	const excludedAskRules = asking ? [] : [...new Set(sessionSettingsSources(repoRoot).flatMap(excludedCommandAskRules))];
	const guard = guardHook({ port, socketDir: paths.dir, network: networkGuard });
	query = check.value.sdk.query({
		prompt: input,
		options: asking ? askOptions(executable, guard) : {
			pathToClaudeCodeExecutable: executable,
			spawnClaudeCodeProcess: spawnChild,
			cwd: repoRoot,
			env: { ...claudeEnv(process.env), DASHBOARD_HEADLESS_SESSION: '1', CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
			systemPrompt: { type: 'preset', preset: 'claude_code' },
			// `local` stays: the dashboard's own hooks live in settings.local.json (Step 0a).
			settingSources: ['user', 'project', 'local'],
			includePartialMessages: true,
			extraArgs: { 'replay-user-messages': null },
			...(args.mode === 'new' ? { sessionId } : { resume: sessionId }),
			permissionMode,
			...(model && { model }),
			hooks: { PreToolUse: [{ hooks: [guard] }] },
			// The session's commands run under Claude Code's sandbox, fixed for the whole session (sandbox.ts); the guard hook stays as a tripwire.
			sandbox: chatSandbox(paths.dir, networkFiles),
			...(excludedAskRules.length && { settings: { permissions: { ask: excludedAskRules } } }),
			// Every permission prompt, AskUserQuestion and ExitPlanMode becomes a card the user answers in the dashboard (prompts.ts).
			canUseTool: (toolName, toolInput, request) => prompts.ask(toolName, toolInput, request),
		},
	});
	writeRecord(process.pid);
	timers.push(setInterval(syncTranscript, TRANSCRIPT_MS), setInterval(watch, WATCH_MS));
	syncTranscript();
	query
		.initializationResult()
		.then((result) => {
			readInitialization(result);
			if (state === 'starting') state = 'idle';
			statusChanged();
		})
		.catch(() => undefined);

	try {
		for await (const message of query) onMessage(message);
		await end('stopped', stopping ? undefined : 'claude exited');
	} catch (err) {
		const code = child?.exitCode ?? null;
		const cleanStop = stopping || (code === 1 && lastTerminalReason !== null && ABORTED_REASONS.has(lastTerminalReason));
		if (cleanStop) await end('stopped');
		const detail = childStderr.trim().split('\n').pop() || errorMessage(err);
		await end('crashed', `claude exited${code !== null ? ` with code ${code}` : ''}: ${detail}`.slice(0, 300));
	}
}

process.on('uncaughtException', (err) => {
	console.error('[chat-host] uncaught:', err);
	void end('crashed', `the host failed: ${errorMessage(err)}`.slice(0, 300));
});
process.on('unhandledRejection', (reason) => console.error('[chat-host] unhandled rejection:', reason));
void run();
