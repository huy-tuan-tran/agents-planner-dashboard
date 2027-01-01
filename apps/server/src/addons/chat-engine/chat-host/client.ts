// The server's side of the chat hosts: starting one (detached, so it outlives a dashboard restart), one socket connection per running host
// that mirrors its rows and status, and the reconnect to every live host when the server starts. A host is found by its owner (a root plan or a
// project); a plan's host started before hosts had owners is still reached on its old socket. Files and protocol: protocol.ts.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatHostAccepts, chatHostKey, chatHostSocket, clearStaleChatHosts, legacyChatHostKey, socketAccepts } from '@agent-planner/core/integrations/daemon.ts';
import { sleepAsync } from '@agent-planner/core/storage/fs-safe.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import { processRunning, readRegistry } from '@agent-planner/core/storage/sessions.ts';
import type { MainSessionOwner } from '@agent-planner/core/types/sessions.ts';
import { DEFAULT_KEEP_ROWS } from '../../../chat-rows.ts';
import type { ChatPrompt, ChatPromptAnswer, ChatPromptDecision, ChatRow } from '../../../types.ts';
import { ENDED_STATES, JsonLineReader, MAX_EVENT_LINE, askHostKey, chatHostPaths, encodeLine, readChatHostRecordAt, type ChatDeliveryState, type ChatImageBlock, type ChatHostStatus, type ChatPermissionMode, type HostCommand, type HostReply } from './protocol.ts';

const HOST_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'host.ts');
const REQUEST_MS = 15000;

/**
 * The server's copy of one host's rows. It keeps the host's own `rev` stamps (the page asks `since=<rev>` against them), drops a draft when
 * its final row arrives with `replaces`, and starts over when the epoch changes (another host run).
 */
export class ChatRowMirror {
	#epoch = '';
	#rev = 0;
	readonly #rows = new Map<string, ChatRow>();

	get epoch(): string {
		return this.#epoch;
	}

	get rev(): number {
		return this.#rev;
	}

	apply(epoch: string, reset: boolean, rows: readonly ChatRow[]): void {
		if (reset || epoch !== this.#epoch) {
			this.#rows.clear();
			this.#epoch = epoch;
			this.#rev = 0;
		}
		for (const row of rows) {
			if (row.replaces) this.#rows.delete(row.replaces);
			this.#rows.set(row.id, row);
			this.#rev = Math.max(this.#rev, row.rev);
		}
		for (const oldest of this.#rows.keys()) {
			if (this.#rows.size <= DEFAULT_KEEP_ROWS) break;
			this.#rows.delete(oldest);
		}
	}

	since(rev: number): ChatRow[] {
		return [...this.#rows.values()].filter((row) => row.rev > rev);
	}

	rows(): ChatRow[] {
		return [...this.#rows.values()];
	}
}

/** What a connection tells its listener: new rows (already in its mirror), the open prompt cards, a new status, or that the host went away. */
export type ChatHostUpdate = { type: 'rows'; epoch: string; rows: ChatRow[] } | { type: 'prompts'; epoch: string; prompts: ChatPrompt[] } | { type: 'status'; status: ChatHostStatus } | { type: 'closed' };

/** The outcome of a delivery as the routes report it: delivered, queued, or failed with why; `traced` when the host wrote its chat.send line. */
export type ChatDelivery = ({ state: Exclude<ChatDeliveryState, 'failed'>; uuid: string } | { state: 'failed'; error: string }) & { traced?: true };

type Command = HostCommand extends infer Each ? (Each extends { id: string } ? Omit<Each, 'id'> : never) : never;

const isChatRow = (value: unknown): value is ChatRow => {
	const fields = objectFields(value);
	return typeof fields?.id === 'string' && typeof fields.rev === 'number' && typeof fields.kind === 'string';
};

// The host is this server's own child on an owner-only socket, but its lines are still read field by field.
function replyOf(id: string, fields: Record<string, unknown>): HostReply {
	const traced = fields.traced === true ? { traced: true as const } : {};
	if (fields.ok !== true) return { type: 'reply', id, ok: false, error: typeof fields.error === 'string' ? fields.error : 'the chat host refused', ...((fields.code === 'settled' || fields.code === 'invalid') && { code: fields.code }), ...traced };
	const delivery = objectFields(fields.delivery);
	const state = delivery?.state === 'delivered' || delivery?.state === 'queued' ? delivery.state : null;
	return state && typeof delivery?.uuid === 'string' ? { type: 'reply', id, ok: true, delivery: { state, uuid: delivery.uuid }, ...traced } : { type: 'reply', id, ok: true, ...traced };
}

/** One socket connection to a running host. `hostKey` is the key the host goes by (its owner key, or a legacy host's plan id). */
export class ChatHostConnection {
	readonly owner: MainSessionOwner;
	readonly hostKey: string;
	readonly mirror = new ChatRowMirror();
	status: ChatHostStatus | null = null;
	/** The host's open prompt cards, as it last sent them. */
	prompts: ChatPrompt[] = [];
	readonly closed: Promise<void>;
	readonly #socket: net.Socket;
	readonly #pending = new Map<string, (reply: HostReply) => void>();
	readonly #listeners = new Set<(update: ChatHostUpdate) => void>();
	#isClosed = false;

	private constructor(owner: MainSessionOwner, hostKey: string, socket: net.Socket) {
		this.owner = owner;
		this.hostKey = hostKey;
		this.#socket = socket;
		socket.setEncoding('utf8');
		const reader = new JsonLineReader(MAX_EVENT_LINE);
		socket.on('data', (chunk: string) => {
			try {
				for (const value of reader.push(chunk)) this.#onEvent(value);
			} catch {
				socket.destroy();
			}
		});
		this.closed = new Promise((resolve) => {
			const finish = () => {
				if (this.#isClosed) return;
				this.#isClosed = true;
				this.prompts = [];
				for (const settle of this.#pending.values()) settle({ type: 'reply', id: '', ok: false, error: 'the chat host went away' });
				this.#pending.clear();
				this.#emit({ type: 'closed' });
				resolve();
			};
			socket.once('close', finish);
			socket.once('error', finish);
		});
	}

	/**
	 * Connects to the owner's host and asks for the rows and status (`hello`): its own socket first, then (a plan's) the socket of a host started
	 * before hosts had owners. null when nothing listens on either.
	 */
	static async connect(stateDir: string, owner: MainSessionOwner, timeoutMs = 2000): Promise<ChatHostConnection | null> {
		const own = await ChatHostConnection.#connectAt(stateDir, owner, chatHostKey(owner), timeoutMs);
		const legacy = legacyChatHostKey(owner);
		return own ?? (legacy === null ? null : ChatHostConnection.#connectAt(stateDir, owner, legacy, timeoutMs));
	}

	/** Connects to the project's Brainstorm session (askHostKey); null when nothing listens. */
	static connectAsk(stateDir: string, projectId: string, timeoutMs = 2000): Promise<ChatHostConnection | null> {
		return ChatHostConnection.#connectAt(stateDir, { kind: 'project', id: projectId }, askHostKey(projectId), timeoutMs);
	}

	static #connectAt(stateDir: string, owner: MainSessionOwner, hostKey: string, timeoutMs: number): Promise<ChatHostConnection | null> {
		return new Promise((resolve) => {
			const socket = net.connect({ path: chatHostSocket(stateDir, hostKey) });
			const timer = setTimeout(() => {
				socket.destroy();
				resolve(null);
			}, timeoutMs);
			socket.once('connect', () => {
				clearTimeout(timer);
				const connection = new ChatHostConnection(owner, hostKey, socket);
				connection.#send({ type: 'hello', since: 0, epoch: '' });
				resolve(connection);
			});
			socket.once('error', () => {
				clearTimeout(timer);
				resolve(null);
			});
		});
	}

	get isClosed(): boolean {
		return this.#isClosed;
	}

	onUpdate(listener: (update: ChatHostUpdate) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Waits for a status that passes `check` (the current one counts), or null after `timeoutMs` or when the host goes away first. */
	waitForStatus(check: (status: ChatHostStatus) => boolean, timeoutMs: number): Promise<ChatHostStatus | null> {
		if (this.status && check(this.status)) return Promise.resolve(this.status);
		return new Promise((resolve) => {
			const timer = setTimeout(() => done(null), timeoutMs);
			const stopListening = this.onUpdate((update) => {
				if (update.type === 'status' && check(update.status)) done(update.status);
				else if (update.type === 'closed') done(null);
			});
			function done(status: ChatHostStatus | null) {
				clearTimeout(timer);
				stopListening();
				resolve(status);
			}
		});
	}

	request(command: Command, timeoutMs = REQUEST_MS): Promise<HostReply> {
		if (this.#isClosed) return Promise.resolve({ type: 'reply', id: '', ok: false, error: 'the chat host went away' });
		const id = randomBytes(8).toString('hex');
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.#pending.delete(id);
				resolve({ type: 'reply', id, ok: false, error: 'the chat host did not answer' });
			}, timeoutMs);
			this.#pending.set(id, (reply) => {
				clearTimeout(timer);
				resolve(reply);
			});
			this.#send({ ...command, id } as HostCommand);
		});
	}

	/**
	 * Sends a message (and images, as image blocks) to the session; it keeps its newlines. Delivered means `claude` replayed it within `confirmMs`.
	 * With `tracePlan` (the plan it was sent from), the host writes the message's chat.send line itself (protocol.ts).
	 */
	async deliver(text: string, confirmMs = 6000, images: readonly ChatImageBlock[] = [], tracePlan?: string): Promise<ChatDelivery> {
		const reply = await this.request({ type: 'deliver', text, confirmMs, ...(images.length && { images: [...images] }), ...(tracePlan && { tracePlan }) }, confirmMs + REQUEST_MS);
		const traced = reply.traced ? { traced: true as const } : {};
		if (!reply.ok) return { state: 'failed', error: reply.error, ...traced };
		return reply.delivery ? { ...reply.delivery, ...traced } : { state: 'failed', error: 'the chat host gave no delivery', ...traced };
	}

	interrupt(): Promise<HostReply> {
		return this.request({ type: 'interrupt' });
	}

	setMode(mode: ChatPermissionMode): Promise<HostReply> {
		return this.request({ type: 'set-mode', mode });
	}

	setModel(model: string): Promise<HostReply> {
		return this.request({ type: 'set-model', model });
	}

	setEffort(effort: string): Promise<HostReply> {
		return this.request({ type: 'set-effort', effort });
	}

	/**
	 * Answers one card of this host run (the host and epoch are the ones this connection knows); the host checks it against the input it
	 * captured.
	 */
	answerPrompt(answer: { promptId: string; decision: ChatPromptDecision; answers?: Record<string, ChatPromptAnswer>; feedback?: string }): Promise<HostReply> {
		return this.request({ type: 'prompt-answer', ...answer, plan: this.hostKey, epoch: this.status?.epoch ?? this.mirror.epoch });
	}

	/** Asks the host to stop and waits until it has gone (its child exits first), or `timeoutMs`. -> whether it went. */
	async stop(timeoutMs = 15000): Promise<boolean> {
		const reply = await this.request({ type: 'stop' });
		if (!reply.ok) return this.#isClosed;
		const gone = await Promise.race([this.closed.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs))]);
		return gone;
	}

	close(): void {
		this.#socket.destroy();
	}

	#send(command: HostCommand): void {
		if (!this.#socket.destroyed) this.#socket.write(encodeLine(command));
	}

	#emit(update: ChatHostUpdate): void {
		for (const listener of this.#listeners) listener(update);
	}

	#onEvent(value: unknown): void {
		const fields = objectFields(value);
		if (fields?.type === 'reply' && typeof fields.id === 'string') {
			const settle = this.#pending.get(fields.id);
			this.#pending.delete(fields.id);
			settle?.(replyOf(fields.id, fields));
		} else if (fields?.type === 'rows' && typeof fields.epoch === 'string' && Array.isArray(fields.rows)) {
			const rows = fields.rows.filter(isChatRow);
			this.mirror.apply(fields.epoch, fields.reset === true, rows);
			this.#emit({ type: 'rows', epoch: fields.epoch, rows });
		} else if (fields?.type === 'prompts' && typeof fields.epoch === 'string' && Array.isArray(fields.prompts)) {
			this.prompts = fields.prompts.filter((card): card is ChatPrompt => typeof objectFields(card)?.id === 'string');
			this.#emit({ type: 'prompts', epoch: fields.epoch, prompts: this.prompts });
		} else if (fields?.type === 'status' && objectFields(fields.status)) {
			this.status = fields.status as ChatHostStatus;
			this.#emit({ type: 'status', status: this.status });
		}
	}
}

/** What a start asks for. The session id comes from the server (new) or the registry (resume), never from a request. */
export interface ChatHostStart {
	stateDir: string;
	owner: MainSessionOwner;
	sessionId: string;
	mode: 'new' | 'resume';
	permissionMode?: ChatPermissionMode;
	model?: string;
	/** The Brainstorm session's reasoning effort (`--effort`, one of ask-settings.ts's levels; the host checks it again). */
	effort?: string;
	/** The host's environment: the server's own (the host passes only the allowlist on to `claude`). */
	env?: NodeJS.ProcessEnv;
	/** How long `claude` gets to start and answer its initialize. */
	readyMs?: number;
	/** The project's Brainstorm session instead of its main session (`--ask`: owner a project, mode new, no permission mode). */
	ask?: true;
}

export type ChatHostStarted = { ok: true; connection: ChatHostConnection; status: ChatHostStatus } | { ok: false; error: string };

/**
 * Starts the owner's host detached and waits until its `claude` has initialized (or the host refused, with the reason it recorded). The host
 * re-checks everything under the registry lock; this only refuses an owner whose host already runs (a plan's legacy host included).
 */
export async function startChatHost({ stateDir, owner, sessionId, mode, permissionMode, model, effort, env = process.env, readyMs = 30000, ask }: ChatHostStart): Promise<ChatHostStarted> {
	if (ask && (owner.kind !== 'project' || mode !== 'new' || permissionMode)) return { ok: false, error: 'a Brainstorm session is a new session of a project' };
	const hostKey = ask ? askHostKey(owner.id) : chatHostKey(owner);
	const paths = chatHostPaths(stateDir, hostKey);
	if (ask ? await socketAccepts(paths.socket) : await chatHostAccepts(stateDir, owner)) return { ok: false, error: ask ? 'the Brainstorm session of this project already runs' : `a chat session already runs for this ${owner.kind}` };
	mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
	const log = openSync(paths.log, 'a', 0o600);
	const hostArgs = [HOST_SCRIPT, '--owner', chatHostKey(owner), ...(ask ? ['--ask'] : []), '--session', sessionId, '--mode', mode, ...(permissionMode ? ['--permission-mode', permissionMode] : []), ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])];
	const host = spawn(process.execPath, hostArgs, { cwd: HOME_DIR, env: { ...env }, detached: true, stdio: ['ignore', log, log] });
	host.unref();
	closeSync(log);
	let exited = false;
	host.once('exit', () => {
		exited = true;
	});
	const deadline = Date.now() + readyMs;
	while (Date.now() < deadline) {
		const connection = ask ? await ChatHostConnection.connectAsk(stateDir, owner.id, 500) : await ChatHostConnection.connect(stateDir, owner, 500);
		if (connection) {
			const ready = await connection.waitForStatus((status) => status.state !== 'starting', Math.max(0, deadline - Date.now()));
			if (ready && !ENDED_STATES.includes(ready.state)) return { ok: true, connection, status: ready };
			connection.close();
			return { ok: false, error: ready?.reason ?? readChatHostRecordAt(stateDir, hostKey)?.reason ?? 'the chat session did not start in time' };
		}
		if (exited) return { ok: false, error: readChatHostRecordAt(stateDir, hostKey)?.reason ?? `the chat host exited (see ${paths.log})` };
		await sleepAsync(50);
	}
	return { ok: false, error: `the chat host did not come up in time (see ${paths.log})` };
}

/** The owners in the registry whose chat host runs: each chat entry whose host pid runs. Stale pids are cleared first (their socket refuses). */
export async function liveChatHostOwners(stateDir: string): Promise<MainSessionOwner[]> {
	await clearStaleChatHosts(stateDir);
	const registry = readRegistry(stateDir);
	const running = (kind: MainSessionOwner['kind'], entries: typeof registry.plans): MainSessionOwner[] => Object.entries(entries).flatMap(([id, entry]) => (entry.engine === 'chat' && entry.hostPid != null && processRunning(entry.hostPid) ? [{ kind, id }] : []));
	return [...running('plan', registry.plans), ...running('project', registry.projects)];
}

/** Calls for each update of any host the pool holds, with the owner of that host. */
export type ChatPoolListener = (owner: MainSessionOwner, update: ChatHostUpdate) => void;

/**
 * The server's connections, one per running host, keyed by owner. `reconnect()` at server start finds every live host; a connection that
 * drops while its host still runs is retried a few times, so a host's restart of its socket or a short stall does not lose it.
 */
export class ChatHostPool {
	readonly #stateDir: string;
	readonly #listener: ChatPoolListener;
	readonly #connections = new Map<string, ChatHostConnection>();
	readonly #connecting = new Map<string, Promise<ChatHostConnection | undefined>>();
	readonly #env: () => NodeJS.ProcessEnv;
	/** The Brainstorm sessions' connections by project id: kept apart from the main sessions', their updates never reach the listener. */
	readonly #ask = new Map<string, ChatHostConnection>();

	/** `env`: the environment a host started from this pool gets (its dashboard's, apps/server/src/context.ts dashboardEnv). */
	constructor(stateDir: string, listener: ChatPoolListener, env: () => NodeJS.ProcessEnv = () => process.env) {
		this.#stateDir = stateDir;
		this.#listener = listener;
		this.#env = env;
	}

	get(owner: MainSessionOwner): ChatHostConnection | undefined {
		const connection = this.#connections.get(chatHostKey(owner));
		return connection && !connection.isClosed ? connection : undefined;
	}

	/** Connects to every live host the server holds no connection to. -> the owners connected. */
	async reconnect(): Promise<MainSessionOwner[]> {
		const connected: MainSessionOwner[] = [];
		for (const owner of await liveChatHostOwners(this.#stateDir)) {
			if (this.get(owner)) continue;
			const connection = await ChatHostConnection.connect(this.#stateDir, owner);
			if (connection) {
				this.#adopt(connection);
				connected.push(owner);
			}
		}
		return connected;
	}

	/**
	 * The connection to the owner's host, connecting first when the registry names a running host the pool does not hold yet (one started
	 * while this server was down). It waits for the host's first status, so the connection knows the host run (its epoch).
	 */
	ensure(owner: MainSessionOwner): Promise<ChatHostConnection | undefined> {
		const held = this.get(owner);
		if (held) return Promise.resolve(held);
		const key = chatHostKey(owner);
		const pending = this.#connecting.get(key);
		if (pending) return pending;
		const connecting = this.#connect(owner).finally(() => this.#connecting.delete(key));
		this.#connecting.set(key, connecting);
		return connecting;
	}

	async #connect(owner: MainSessionOwner): Promise<ChatHostConnection | undefined> {
		const registry = readRegistry(this.#stateDir);
		const entry = (owner.kind === 'plan' ? registry.plans : registry.projects)[owner.id];
		if (entry?.engine !== 'chat' || entry.hostPid == null || !processRunning(entry.hostPid)) return undefined;
		const connection = await ChatHostConnection.connect(this.#stateDir, owner);
		if (!connection) return undefined;
		this.#adopt(connection);
		await connection.waitForStatus(() => true, 2000);
		return connection.isClosed ? undefined : connection;
	}

	async start(request: Omit<ChatHostStart, 'stateDir'>): Promise<ChatHostStarted> {
		const started = await startChatHost({ env: this.#env(), ...request, stateDir: this.#stateDir });
		if (started.ok) this.#adopt(started.connection);
		return started;
	}

	closeAll(): void {
		for (const connection of [...this.#connections.values(), ...this.#ask.values()]) connection.close();
		this.#connections.clear();
		this.#ask.clear();
	}

	/**
	 * The connection to the project's Brainstorm session, connecting when its host runs and the pool holds none (one started before this server ran).
	 * It waits for the host's first status, so the connection knows the host run (its epoch).
	 */
	async ask(projectId: string): Promise<ChatHostConnection | undefined> {
		const held = this.#ask.get(projectId);
		if (held && !held.isClosed) return held;
		this.#ask.delete(projectId);
		const record = readChatHostRecordAt(this.#stateDir, askHostKey(projectId));
		if (!record?.pid || !processRunning(record.pid)) return undefined;
		const connection = await ChatHostConnection.connectAsk(this.#stateDir, projectId);
		if (!connection) return undefined;
		await connection.waitForStatus(() => true, 2000);
		if (connection.isClosed) return undefined;
		this.#ask.set(projectId, connection);
		return connection;
	}

	/** Starts the project's Brainstorm session (a new session each time) and keeps its connection. */
	async startAsk(projectId: string, sessionId: string, choice: { model?: string; effort?: string } = {}): Promise<ChatHostStarted> {
		const started = await startChatHost({ env: this.#env(), owner: { kind: 'project', id: projectId }, sessionId, mode: 'new', ask: true, stateDir: this.#stateDir, ...(choice.model && { model: choice.model }), ...(choice.effort && { effort: choice.effort }) });
		if (started.ok) this.#ask.set(projectId, started.connection);
		return started;
	}

	#adopt(connection: ChatHostConnection): void {
		const { owner } = connection;
		const key = chatHostKey(owner);
		this.#connections.get(key)?.close();
		this.#connections.set(key, connection);
		// The hello's rows and status may already be in; the listener gets them now and every update after.
		if (connection.status) this.#listener(owner, { type: 'status', status: connection.status });
		if (connection.mirror.rows().length) this.#listener(owner, { type: 'rows', epoch: connection.mirror.epoch, rows: connection.mirror.rows() });
		if (connection.prompts.length) this.#listener(owner, { type: 'prompts', epoch: connection.mirror.epoch, prompts: connection.prompts });
		connection.onUpdate((update) => {
			this.#listener(owner, update);
			if (update.type === 'closed' && this.#connections.get(key) === connection) void this.#retry(connection);
		});
	}

	async #retry(lost: ChatHostConnection): Promise<void> {
		const key = chatHostKey(lost.owner);
		for (let attempt = 0; attempt < 5; attempt += 1) {
			await sleepAsync(200 * 2 ** attempt);
			if (this.#connections.get(key) !== lost) return;
			const record = readChatHostRecordAt(this.#stateDir, lost.hostKey);
			if (!record?.pid || !processRunning(record.pid)) break;
			const connection = await ChatHostConnection.connect(this.#stateDir, lost.owner);
			if (connection) return this.#adopt(connection);
		}
		if (this.#connections.get(key) === lost) this.#connections.delete(key);
	}
}
