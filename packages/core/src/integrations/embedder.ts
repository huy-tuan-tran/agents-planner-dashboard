// The embedder: one local process per data folder that turns library text into vectors, reached over a Unix socket. Who starts it, its
// socket, its protocol and its idle exit are in specs/addons/library.md, "The embedder".
//
// Who does what here:
//   - `ensureEmbedder()` starts it detached (apps/server/embedder.ts) when none answers. Only context.ts calls it.
//   - `connectEmbedder()` uses one that is already running and never starts one (the dashboard server).
//   - `serveEmbedder()` is the process side: it takes `embedder.lock`, listens and loads the model on first use.
//
// Bun creates sockets 0755, so the umask is narrowed around `listen`. A client sends nothing until the socket (and its /tmp folder, when the
// path is too long for C and Python clients) checks out as this user's own (socketProblem): /tmp is shared with every other user. A vector
// travels as base64 of its float32 bytes because that is exact and a third the size of JSON numbers.

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, rmdirSync, statSync } from 'node:fs';
import type { Stats } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { flagValue } from '../domain/cli-args.ts';
import { errorCode, errorMessage, sleepAsync, withFileLock, writeFileAtomic } from '../storage/fs-safe.ts';
import { jsonObject, listField, objectFields } from '../storage/json-fields.ts';
import { sha256 } from '../storage/library.ts';
import type { DocumentEmbedder, EmbedInput } from '../storage/library-index.ts';
import { HOME_DIR } from '../storage/locations.ts';
import { runtimeDir } from '../storage/runtime-dir.ts';
import { processAlive } from './daemon.ts';

export const EMBEDDER_IDLE_MS = 15 * 60 * 1000;
// At or over this many bytes (104 with the NUL), C and Python clients cannot reach the socket (Step 0c), so it moves to /tmp.
export const SOCKET_PATH_FALLBACK_BYTES = 103;

export const TRANSFORMERS_VERSION = '4.3.2';
const TRANSFORMERS_MODEL_ID = 'onnx-community/embeddinggemma-300m-ONNX';
export const TRANSFORMERS_MODEL = 'transformers:embeddinggemma-300m:q4';
export const OLLAMA_MODEL_NAME = 'embeddinggemma';
export const OLLAMA_MODEL = `ollama:${OLLAMA_MODEL_NAME}`;
// Loopback only, whatever OLLAMA_HOST says: the CLIs make no network requests beyond this machine.
export const OLLAMA_URL = 'http://127.0.0.1:11434';
// Without these, transformers.js fails with a bare TypeError instead of saying what is missing (Step 0c).
export const MODEL_FILES = ['onnx/model_q4.onnx', 'onnx/model_q4.onnx_data', 'tokenizer.json'];
export const MODEL_NOT_INSTALLED = 'model not installed: run `context.ts setup`';
export const RUNTIME_NOT_INSTALLED = 'the embedding runtime is not installed: run `context.ts setup`';

// EmbeddingGemma's retrieval prompts: they separate relevant from unrelated text better than bare text (Step 0c).
const QUERY_PREFIX = 'task: search result | query: ';
const documentPrefix = (title: string): string => `title: ${title.trim() || 'none'} | text: `;

const INPUTS_PER_REQUEST = 32;
const MAX_INPUTS = 256;
const MAX_TEXT_CHARS = 32_000;
const MAX_REQUEST_CHARS = MAX_INPUTS * (MAX_TEXT_CHARS + 400);
const HELLO_TIMEOUT_MS = 2000;
// The first embed of a run loads the model; a batch of 32 large chunks takes a few seconds on a laptop.
const EMBED_TIMEOUT_MS = 120_000;
const START_WAIT_MS = 15_000;
const WATCH_MS = 10_000;
const DRAIN_MS = 10_000;

export type EmbedderBackendName = 'transformers' | 'ollama' | 'fake';
const BACKEND_NAMES: readonly EmbedderBackendName[] = ['transformers', 'ollama', 'fake'];
export const isEmbedderBackendName = (value: unknown): value is EmbedderBackendName => BACKEND_NAMES.some((name) => name === value);

export type EmbedKind = 'query' | 'document';

/** Where `context.ts setup` puts the embedding runtime and the model: outside the repo, so package.json and bun.lock never change. */
export interface EmbedderCache {
	runtime: string;
	models: string;
}

export function embedderCache(env: NodeJS.ProcessEnv = process.env): EmbedderCache {
	const root = path.join(env.HOME || homedir(), '.cache', 'agent-planner');
	return { runtime: path.join(root, 'embedder'), models: path.join(root, 'models') };
}

export const transformersInstalled = (cache: EmbedderCache): boolean => existsSync(path.join(cache.runtime, 'node_modules', '@huggingface', 'transformers', 'package.json'));

/** The model files that are not on disk yet. */
export const missingModelFiles = (cache: EmbedderCache): string[] => MODEL_FILES.filter((file) => !existsSync(path.join(cache.models, TRANSFORMERS_MODEL_ID, file)));

export type EmbedderChoice = { backend: EmbedderBackendName } | { off: string };

// The pid of the test process the fake embedder serves (packages/test-support/fake-embedder.ts). Only tests set it, so `fake` is accepted
// only alongside it: a stray DASHBOARD_EMBEDDER=fake must never give real searches hashed vectors.
export const FAKE_EMBEDDER_OWNER_ENV = 'FAKE_EMBEDDER_OWNER_PID';
const fakeAllowed = (env: NodeJS.ProcessEnv): boolean => /^[1-9]\d*$/.test(env[FAKE_EMBEDDER_OWNER_ENV]?.trim() ?? '');
const FAKE_REFUSED = `DASHBOARD_EMBEDDER=fake is the tests' stand-in and needs ${FAKE_EMBEDDER_OWNER_ENV} (the test process's pid)`;

/** DASHBOARD_EMBEDDER: transformers, ollama or off (`fake` in tests only); unset means transformers once `context.ts setup` installed it. */
export function embedderChoice(env: NodeJS.ProcessEnv = process.env): EmbedderChoice {
	const value = (env.DASHBOARD_EMBEDDER ?? '').trim();
	if (value === 'off') return { off: 'DASHBOARD_EMBEDDER is off' };
	if (value === 'fake' && !fakeAllowed(env)) return { off: FAKE_REFUSED };
	if (isEmbedderBackendName(value)) return { backend: value };
	if (value) return { off: `DASHBOARD_EMBEDDER is "${value}" (it takes transformers, ollama or off)` };
	return transformersInstalled(embedderCache(env)) ? { backend: 'transformers' } : { off: 'no embedder is set up: run `context.ts setup`' };
}

/** What stops a backend before any process starts, or null. Ollama is checked only when it is asked for vectors. */
export function backendProblem(backend: EmbedderBackendName, env: NodeJS.ProcessEnv = process.env): string | null {
	if (backend !== 'transformers') return null;
	const cache = embedderCache(env);
	if (!transformersInstalled(cache)) return RUNTIME_NOT_INSTALLED;
	return missingModelFiles(cache).length ? MODEL_NOT_INSTALLED : null;
}

export interface EmbedderPaths {
	socket: string;
	lock: string;
	log: string;
	/** The 0700 folder in /tmp holding the socket when the usual path is too long, else null. */
	fallbackDir: string | null;
}

export function embedderPaths(runtime: string, uid: number = process.getuid?.() ?? 0): EmbedderPaths {
	const resolved = path.resolve(runtime);
	const primary = path.join(resolved, 'embedder.sock');
	const files = { lock: path.join(resolved, 'embedder.lock'), log: path.join(resolved, 'embedder.log') };
	if (Buffer.byteLength(primary) < SOCKET_PATH_FALLBACK_BYTES) return { socket: primary, ...files, fallbackDir: null };
	const fallbackDir = path.join('/tmp', `apd-${uid}-${sha256(resolved).slice(0, 16)}`);
	return { socket: path.join(fallbackDir, 'embedder.sock'), ...files, fallbackDir };
}

const privateDirProblem = (dir: string): string => `${dir} must be a folder of this user that only this user can open (mode 0700): remove it and try again`;
const isPrivateDir = (stat: Stats): boolean => stat.isDirectory() && stat.uid === (process.getuid?.() ?? stat.uid) && (stat.mode & 0o077) === 0;

/** Creates the fallback folder 0700, and refuses one that is a link, belongs to someone else or is open to others. */
function preparePrivateDir(dir: string): void {
	try {
		mkdirSync(dir, { mode: 0o700 });
	} catch (err) {
		if (errorCode(err) !== 'EEXIST') throw err;
	}
	if (!isPrivateDir(lstatSync(dir))) throw new Error(privateDirProblem(dir));
}

/** Where a client reaches the embedder: the socket, and the /tmp folder holding it when that is the fallback. */
export type EmbedderTarget = Pick<EmbedderPaths, 'socket' | 'fallbackDir'>;

/** What checkSocket found; `identity` names the folder and the socket file (device and inode), so a later check can tell a replacement. */
export type SocketCheck = { state: 'ok'; identity: string } | { state: 'missing' } | { state: 'refused'; reason: string };

/**
 * Whether a client may send anything to this socket: `ok`, `missing` (no folder or no socket: no embedder, and nothing to connect to), or
 * refused with the reason. The fallback folder sits in the shared /tmp, where another user of this Mac could create it, or a socket in
 * it, first and then read every chunk and query sent there. So the folder must be a real folder of this user that only this user can
 * open (0700), and on either path the socket must be a socket of this user.
 */
export function checkSocket({ socket, fallbackDir }: EmbedderTarget): SocketCheck {
	let identity = '';
	if (fallbackDir) {
		const folder = lstatSync(fallbackDir, { throwIfNoEntry: false });
		if (!folder) return { state: 'missing' };
		if (!isPrivateDir(folder)) return { state: 'refused', reason: privateDirProblem(fallbackDir) };
		identity = `${folder.dev}:${folder.ino}`;
	}
	const file = lstatSync(socket, { throwIfNoEntry: false });
	if (!file) return { state: 'missing' };
	if (!file.isSocket() || file.uid !== (process.getuid?.() ?? file.uid)) return { state: 'refused', reason: `${socket} is not a socket of this user: remove it and try again` };
	return { state: 'ok', identity: `${identity}|${file.dev}:${file.ino}` };
}

/** Why checkSocket refuses this socket, or null (nothing there yet is no problem: a request then finds no embedder). */
export function socketProblem(target: EmbedderTarget): string | null {
	const check = checkSocket(target);
	return check.state === 'refused' ? check.reason : null;
}

// embedder.lock holds "<pid> <token>": the pid for the stale check, the token so a process only ever removes its own lock.

/** The live pid holding the lock, or null when it is free or its holder is gone. */
export function lockHolder(lockFile: string): number | null {
	let text: string;
	try {
		text = readFileSync(lockFile, 'utf8');
	} catch {
		return null;
	}
	const pid = Number(text.trim().split(/\s+/)[0]);
	return Number.isInteger(pid) && pid > 0 && processAlive(pid) ? pid : null;
}

// The check and the takeover of a stale lock happen under a short mkdir lock, so two starts cannot both take over the same stale file.
function takeLock(lockFile: string, token: string): boolean {
	return withFileLock(`${lockFile}.take`, () => {
		if (lockHolder(lockFile) !== null) return false;
		writeFileAtomic(lockFile, `${token}\n`);
		return true;
	});
}

function releaseLock(lockFile: string, token: string): void {
	try {
		if (readFileSync(lockFile, 'utf8').trim() === token) rmSync(lockFile, { force: true });
	} catch {
		// already gone
	}
}

// Connection errors that mean "no embedder is listening there" (as opposed to one that answered with an error).
const GONE_CODES = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ENOTSOCK']);

/** No embedder answers on the socket, or it went away mid-request: the caller may start one and retry. */
export class EmbedderUnavailable extends Error {}

type Reply = Record<string, unknown>;

/**
 * One request, one JSON line back. Nothing is sent unless checkSocket finds the folder and the socket this user's own before the
 * connection (a missing one is no embedder: nothing to connect to), and finds the very same folder and socket file again once it is open,
 * before the payload is written.
 */
function request(target: EmbedderTarget, payload: Record<string, unknown>, timeoutMs: number): Promise<Reply> {
	const { socket } = target;
	const before = checkSocket(target);
	if (before.state === 'missing') return Promise.reject(new EmbedderUnavailable(`no embedder answers on ${socket}`));
	if (before.state === 'refused') return Promise.reject(new Error(before.reason));
	return new Promise((resolve, reject) => {
		const conn = net.createConnection(socket);
		let buffer = '';
		let settled = false;
		const settle = (outcome: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			outcome();
			conn.destroy();
		};
		const timer = setTimeout(() => settle(() => reject(new Error(`the embedder did not answer within ${timeoutMs / 1000}s`))), timeoutMs);
		conn.setEncoding('utf8');
		conn.on('connect', () => {
			// The folder or the socket may have been replaced between the first check and the connect (the embedder removes its folder
			// when it stops, and another user could make it again): the same files must still be there before anything is written.
			const after = checkSocket(target);
			if (after.state === 'ok' && after.identity === before.identity) conn.write(`${JSON.stringify(payload)}\n`);
			else if (after.state === 'refused') settle(() => reject(new Error(after.reason)));
			else settle(() => reject(new EmbedderUnavailable(after.state === 'missing' ? `the embedder went away from ${socket}` : `${socket} was replaced while connecting`)));
		});
		conn.on('data', (chunk: string) => {
			buffer += chunk;
			const end = buffer.indexOf('\n');
			if (end === -1) return;
			let parsed: Reply | null = null;
			try {
				parsed = jsonObject(JSON.parse(buffer.slice(0, end)));
			} catch {
				// handled below
			}
			settle(() => (parsed ? resolve(parsed) : reject(new Error('the embedder answered with something that is not a JSON object'))));
		});
		conn.on('error', (err) => settle(() => reject(GONE_CODES.has(errorCode(err) ?? '') ? new EmbedderUnavailable(`no embedder answers on ${socket}`) : err)));
		conn.on('close', () => settle(() => reject(new EmbedderUnavailable('the embedder closed the connection without an answer'))));
	});
}

export interface EmbedderHello {
	backend: string;
	model: string;
	pid: number;
}

/** The running embedder's backend, model and pid, or null when none answers (or socketProblem refuses the socket). */
export async function helloEmbedder(target: EmbedderTarget): Promise<EmbedderHello | null> {
	try {
		const reply = await request(target, { op: 'hello' }, HELLO_TIMEOUT_MS);
		const { backend, model, pid } = reply;
		return reply.ok === true && typeof backend === 'string' && typeof model === 'string' && typeof pid === 'number' ? { backend, model, pid } : null;
	} catch {
		return null;
	}
}

const encodeVector = (vector: Float32Array): string => Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString('base64');

function decodeVector(value: unknown): Float32Array {
	if (typeof value !== 'string') throw new Error('the embedder sent a vector that is not base64 text');
	const bytes = Buffer.from(value, 'base64');
	if (bytes.length % 4) throw new Error('the embedder sent a vector whose length is not a whole number of float32s');
	const copy = new Uint8Array(bytes.length);
	copy.set(bytes);
	return new Float32Array(copy.buffer);
}

export interface EmbedderClient extends DocumentEmbedder {
	readonly backend: string;
	readonly pid: number;
	embedQueries(texts: readonly string[]): Promise<Float32Array[]>;
}

/** Finds a live embedder again after the first one went away: its hello, or why there is none. */
type Reconnect = () => Promise<EmbedderHello | string>;

function makeClient(target: EmbedderTarget, hello: EmbedderHello, reconnect: Reconnect | null): EmbedderClient {
	let current = hello;
	async function call(payload: Record<string, unknown>): Promise<Reply> {
		try {
			return await request(target, payload, EMBED_TIMEOUT_MS);
		} catch (err) {
			// It can idle out between two requests of one run: start it again and retry once.
			if (!(err instanceof EmbedderUnavailable) || !reconnect) throw err;
			const again = await reconnect();
			if (typeof again === 'string') throw new EmbedderUnavailable(again);
			if (again.model !== hello.model) throw new Error(`the embedder came back with ${again.model}, not ${hello.model}`);
			current = again;
			return request(target, payload, EMBED_TIMEOUT_MS);
		}
	}
	async function embed(kind: EmbedKind, inputs: readonly EmbedInput[]): Promise<Float32Array[]> {
		const vectors: Float32Array[] = [];
		for (let start = 0; start < inputs.length; start += INPUTS_PER_REQUEST) {
			const batch = inputs.slice(start, start + INPUTS_PER_REQUEST);
			const reply = await call({ op: 'embed', kind, inputs: batch });
			if (reply.ok !== true) throw new Error(typeof reply.error === 'string' ? reply.error : 'the embedder refused the request');
			if (reply.model !== hello.model) throw new Error(`the embedder answered with ${String(reply.model)}, not ${hello.model}`);
			const batchVectors = listField(reply.vectors).map(decodeVector);
			if (batchVectors.length !== batch.length) throw new Error(`the embedder returned ${batchVectors.length} vectors for ${batch.length} texts`);
			vectors.push(...batchVectors);
		}
		return vectors;
	}
	return {
		backend: hello.backend,
		model: hello.model,
		get pid() {
			return current.pid;
		},
		embedDocuments: (inputs) => embed('document', inputs),
		embedQueries: (texts) => embed('query', texts.map((text) => ({ title: '', text }))),
	};
}

export type EmbedderConnection = { ok: true; client: EmbedderClient } | { ok: false; reason: string };

/** The dashboard server's way in: an embedder that is already running for this data folder, never a new one. */
export async function connectEmbedder({ env = process.env }: { env?: NodeJS.ProcessEnv } = {}): Promise<EmbedderConnection> {
	const choice = embedderChoice(env);
	if ('off' in choice) return { ok: false, reason: choice.off };
	const paths = embedderPaths(runtimeDir(env));
	const problem = socketProblem(paths);
	if (problem) return { ok: false, reason: problem };
	const hello = await helloEmbedder(paths);
	if (!hello) return { ok: false, reason: 'no embedder is running (an agent search starts one)' };
	if (hello.backend === 'fake' && !fakeAllowed(env)) return { ok: false, reason: `the running embedder is the tests' fake: ${FAKE_REFUSED}` };
	if (hello.backend !== choice.backend) return { ok: false, reason: `the running embedder is ${hello.backend}, not ${choice.backend}` };
	return { ok: true, client: makeClient(paths, hello, null) };
}

async function waitUntil(check: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	for (;;) {
		if (await check()) return true;
		if (Date.now() > deadline) return false;
		await sleepAsync(50);
	}
}

/** Asks this data folder's embedder to exit and waits until it has let go of its lock. -> whether one was running */
export async function stopEmbedder({ env = process.env, runtime = runtimeDir(env) }: { env?: NodeJS.ProcessEnv; runtime?: string } = {}): Promise<boolean> {
	const paths = embedderPaths(runtime);
	try {
		await request(paths, { op: 'stop' }, HELLO_TIMEOUT_MS);
	} catch {
		return false;
	}
	await waitUntil(() => lockHolder(paths.lock) === null, DRAIN_MS + 2000);
	return true;
}

// DASHBOARD_EMBEDDER=fake runs the tests' stand-in instead, which serves the same socket with hashed vectors and loads no model.
const embedderProgram = (backend: EmbedderBackendName): string =>
	backend === 'fake' ? path.join(HOME_DIR, 'packages', 'test-support', 'fake-embedder.ts') : path.join(HOME_DIR, 'apps', 'server', 'embedder.ts');

function startEmbedderProcess(backend: EmbedderBackendName, runtime: string, logFile: string, env: NodeJS.ProcessEnv): { exited: () => boolean } {
	const log = openSync(logFile, 'a');
	let exited = false;
	const child = spawn(process.execPath, [embedderProgram(backend), '--runtime', runtime, '--backend', backend], { cwd: HOME_DIR, env, detached: true, stdio: ['ignore', log, log] });
	child.on('exit', () => {
		exited = true;
	});
	child.on('error', () => {
		exited = true;
	});
	child.unref();
	closeSync(log);
	return { exited: () => exited };
}

/**
 * The embedder for this data folder, started detached when none answers (only context.ts calls this). A running one with another
 * backend than DASHBOARD_EMBEDDER asks for is stopped first. The client starts it again and retries once when it idles out mid-run.
 */
export async function ensureEmbedder({ env = process.env, waitMs = START_WAIT_MS }: { env?: NodeJS.ProcessEnv; waitMs?: number } = {}): Promise<EmbedderConnection> {
	const choice = embedderChoice(env);
	if ('off' in choice) return { ok: false, reason: choice.off };
	const problem = backendProblem(choice.backend, env);
	if (problem) return { ok: false, reason: problem };
	// Absolute: the process starts in HOME_DIR, so a relative DASHBOARD_HOOK_STATE_DIR would name another folder there.
	const runtime = path.resolve(runtimeDir(env));
	const paths = embedderPaths(runtime);

	const start = async (): Promise<EmbedderHello | string> => {
		const refused = socketProblem(paths);
		if (refused) return refused;
		const running = await helloEmbedder(paths);
		if (running && running.backend !== choice.backend) await stopEmbedder({ runtime });
		let started: { exited: () => boolean } | null = null;
		const deadline = Date.now() + waitMs;
		while (Date.now() < deadline) {
			// Checked on every round: the folder or the socket can appear while the embedder starts.
			const problem = socketProblem(paths);
			if (problem) return problem;
			const hello = await helloEmbedder(paths);
			if (hello?.backend === choice.backend) return hello;
			if (hello) return `the running embedder is ${hello.backend}, not ${choice.backend} (another command started it just now)`;
			// A live lock holder is starting or stopping; the lock is free again only once it has fully exited.
			if (lockHolder(paths.lock) === null) {
				if (started?.exited()) return `the embedder exited while starting (see ${paths.log})`;
				started ??= startEmbedderProcess(choice.backend, runtime, paths.log, env);
			}
			await sleepAsync(50);
		}
		return `the embedder did not start within ${waitMs / 1000}s (see ${paths.log})`;
	};

	const first = await start();
	if (typeof first === 'string') return { ok: false, reason: first };
	return { ok: true, client: makeClient(paths, first, start) };
}

/** What the embedder process runs: a named model that turns texts into vectors, loading itself on first use. */
export interface EmbedBackend {
	/** transformers, ollama, or fake (tests). */
	readonly name: string;
	/** `<backend>:<model>:<dtype>`, the model guard's name for the vectors (library-index.ts). */
	readonly model: string;
	embed(kind: EmbedKind, inputs: readonly EmbedInput[]): Promise<Float32Array[]>;
}

const promptOf = (kind: EmbedKind, input: EmbedInput): string => (kind === 'query' ? QUERY_PREFIX : documentPrefix(input.title)) + input.text;

// The slice of transformers.js this uses, checked at load: the runtime lives outside the repo and has no types here.
interface TransformersTensor {
	dims: number[];
	data: Float32Array;
}
type TransformersTokenizer = (texts: string[], options: { padding: boolean; truncation: boolean }) => unknown;
type TransformersModel = (inputs: unknown) => Promise<Record<string, unknown>>;
interface TransformersModule {
	env: { allowRemoteModels: boolean; allowLocalModels: boolean; localModelPath: string; cacheDir: string | null };
	AutoTokenizer: { from_pretrained(id: string): Promise<unknown> };
	AutoModel: { from_pretrained(id: string, options: { dtype: string }): Promise<unknown> };
}

// The loaders are classes whose from_pretrained may be inherited, so it is read as a property, not as an own field.
const propertyOf = (owner: unknown, name: string): unknown => (typeof owner === 'function' || (typeof owner === 'object' && owner !== null) ? Reflect.get(owner, name) : undefined);

function isTransformersModule(value: unknown): value is TransformersModule {
	const module = objectFields(value);
	const canLoad = (name: string) => typeof propertyOf(module?.[name], 'from_pretrained') === 'function';
	return objectFields(module?.env) !== null && canLoad('AutoTokenizer') && canLoad('AutoModel');
}

function isTensor(value: unknown): value is TransformersTensor {
	const fields = objectFields(value);
	return Array.isArray(fields?.dims) && fields?.data instanceof Float32Array;
}

/** EmbeddingGemma-300m q4 through transformers.js from `~/.cache/agent-planner/`. `allowRemote` is for `context.ts setup` only. */
export function transformersBackend({ cache = embedderCache(), allowRemote = false }: { cache?: EmbedderCache; allowRemote?: boolean } = {}): EmbedBackend {
	let loading: Promise<{ tokenizer: TransformersTokenizer; model: TransformersModel }> | null = null;
	async function load(): Promise<{ tokenizer: TransformersTokenizer; model: TransformersModel }> {
		if (!transformersInstalled(cache)) throw new Error(RUNTIME_NOT_INSTALLED);
		if (!allowRemote && missingModelFiles(cache).length) throw new Error(MODEL_NOT_INSTALLED);
		const loaded: unknown = await import(Bun.resolveSync('@huggingface/transformers', cache.runtime));
		if (!isTransformersModule(loaded)) throw new Error(`the embedding runtime in ${cache.runtime} is not @huggingface/transformers ${TRANSFORMERS_VERSION}: run \`context.ts setup\``);
		loaded.env.allowRemoteModels = allowRemote;
		loaded.env.allowLocalModels = true;
		loaded.env.localModelPath = cache.models;
		loaded.env.cacheDir = cache.models;
		const tokenizer = await loaded.AutoTokenizer.from_pretrained(TRANSFORMERS_MODEL_ID);
		const model = await loaded.AutoModel.from_pretrained(TRANSFORMERS_MODEL_ID, { dtype: 'q4' });
		if (typeof tokenizer !== 'function' || typeof model !== 'function') throw new Error('the embedding runtime loaded a tokenizer or model it cannot call');
		return { tokenizer: tokenizer as TransformersTokenizer, model: model as TransformersModel };
	}
	return {
		name: 'transformers',
		model: TRANSFORMERS_MODEL,
		async embed(kind, inputs) {
			if (!inputs.length) return [];
			// A failed load is not kept: the user may run setup while the process is up.
			loading ??= load().catch((err: unknown) => {
				loading = null;
				throw err;
			});
			const { tokenizer, model } = await loading;
			const encoded = await tokenizer(inputs.map((input) => promptOf(kind, input)), { padding: true, truncation: true });
			const output = await model(encoded);
			const tensor = output.sentence_embedding;
			if (!isTensor(tensor) || tensor.dims.length !== 2 || tensor.dims[0] !== inputs.length) throw new Error('the model returned no sentence embedding for every input');
			const dims = tensor.dims[1] ?? 0;
			return inputs.map((_, row) => tensor.data.slice(row * dims, (row + 1) * dims));
		},
	};
}

/** EmbeddingGemma through a local Ollama (`ollama pull embeddinggemma`), on the loopback address only. */
export function ollamaBackend({ url = OLLAMA_URL }: { url?: string } = {}): EmbedBackend {
	return {
		name: 'ollama',
		model: OLLAMA_MODEL,
		async embed(kind, inputs) {
			if (!inputs.length) return [];
			let response: Response;
			try {
				response = await fetch(`${url}/api/embed`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ model: OLLAMA_MODEL_NAME, input: inputs.map((input) => promptOf(kind, input)), truncate: true }),
					signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
				});
			} catch {
				throw new Error(`ollama does not answer on ${url}: start it (the Ollama app, or ollama serve)`);
			}
			if (response.status === 404) throw new Error('model not installed: run `context.ts setup --backend ollama`');
			if (!response.ok) throw new Error(`ollama answered ${response.status}: ${(await response.text()).replace(/\s+/g, ' ').slice(0, 200)}`);
			let body: Record<string, unknown> | null = null;
			try {
				body = jsonObject(await response.json());
			} catch {
				// handled below
			}
			const embeddings = listField(body?.embeddings);
			if (embeddings.length !== inputs.length || !embeddings.every((row) => Array.isArray(row) && row.every((x) => typeof x === 'number'))) {
				throw new Error('ollama returned no embedding for every input');
			}
			return embeddings.map((row) => Float32Array.from(row as number[]));
		},
	};
}

export function createBackend(name: 'transformers' | 'ollama', options: { cache?: EmbedderCache; allowRemote?: boolean } = {}): EmbedBackend {
	return name === 'ollama' ? ollamaBackend() : transformersBackend(options);
}

/** Another embedder holds the lock or answers on the socket: this start lost the race, which is not an error. */
export class EmbedderBusy extends Error {}

export interface EmbedderServer {
	readonly socket: string;
	/** Resolves with why it stopped (idle, asked to, its socket or runtime folder gone, a signal). */
	readonly done: Promise<string>;
	stop(reason: string): Promise<void>;
}

/** Listens with the umask narrowed, so the socket is 0600 from the moment it exists. */
async function listenPrivately(socket: string): Promise<net.Server> {
	const server = net.createServer();
	const listening = new Promise<void>((resolve, reject) => {
		server.once('listening', () => resolve());
		server.once('error', reject);
	});
	const previous = process.umask(0o177);
	try {
		server.listen(socket);
	} finally {
		process.umask(previous);
	}
	await listening;
	return server;
}

/** Whether something accepts connections on the socket file: 'live', 'refused' (left by a dead process) or 'missing'. */
function probeSocket(socket: string): Promise<'live' | 'refused' | 'missing'> {
	return new Promise((resolve) => {
		const conn = net.createConnection(socket);
		conn.on('connect', () => {
			conn.destroy();
			resolve('live');
		});
		conn.on('error', (err) => resolve(errorCode(err) === 'ENOENT' ? 'missing' : 'refused'));
	});
}

function inodeOf(file: string): number | null {
	try {
		return statSync(file).ino;
	} catch {
		return null;
	}
}

interface EmbedRequest {
	kind: EmbedKind;
	inputs: EmbedInput[];
}

/** The embed request in a parsed line, or why it is not one. */
function readEmbedRequest(message: Record<string, unknown>): EmbedRequest | string {
	if (message.kind !== 'query' && message.kind !== 'document') return 'kind must be query or document';
	if (!Array.isArray(message.inputs) || message.inputs.length > MAX_INPUTS) return `inputs must be a list of at most ${MAX_INPUTS}`;
	const inputs: EmbedInput[] = [];
	for (const raw of message.inputs) {
		const input = jsonObject(raw);
		const title = input?.title ?? '';
		if (!input || typeof input.text !== 'string' || typeof title !== 'string') return 'each input is {title, text}, both text';
		if (input.text.length > MAX_TEXT_CHARS || title.length > MAX_TEXT_CHARS) return `each text is at most ${MAX_TEXT_CHARS} characters`;
		inputs.push({ title, text: input.text });
	}
	return { kind: message.kind, inputs };
}

/**
 * The process side: takes embedder.lock, listens on the socket (removing a stale one left by a dead process, but only while holding the
 * lock), answers one request per connection, embeds one request at a time, and stops after `idleMs` without an embed request, or when
 * its socket or runtime folder disappears. Throws EmbedderBusy when another embedder holds the lock or answers on the socket.
 */
export async function serveEmbedder({ runtime, backend, idleMs = EMBEDDER_IDLE_MS, watchMs = WATCH_MS, log = (line: string) => console.error(line) }: { runtime: string; backend: EmbedBackend; idleMs?: number; watchMs?: number; log?: (line: string) => void }): Promise<EmbedderServer> {
	const paths = embedderPaths(runtime);
	mkdirSync(runtime, { recursive: true });
	if (paths.fallbackDir) preparePrivateDir(paths.fallbackDir);
	const token = `${process.pid} ${randomUUID()}`;
	if (!takeLock(paths.lock, token)) throw new EmbedderBusy(`another embedder (pid ${lockHolder(paths.lock) ?? '?'}) holds ${paths.lock}`);

	let server: net.Server | null = null;
	try {
		for (let attempt = 0; !server; attempt += 1) {
			try {
				server = await listenPrivately(paths.socket);
			} catch (err) {
				if (errorCode(err) !== 'EADDRINUSE' || attempt >= 2) throw err;
				const state = await probeSocket(paths.socket);
				if (state === 'live') throw new EmbedderBusy(`an embedder already answers on ${paths.socket}`);
				if (state === 'refused') rmSync(paths.socket, { force: true });
			}
		}
		// Belt and braces: the umask already made it 0600.
		chmodSync(paths.socket, 0o600);
	} catch (err) {
		releaseLock(paths.lock, token);
		throw err;
	}
	const listener = server;
	const socketInode = inodeOf(paths.socket);

	let stopping: Promise<void> | null = null;
	let resolveDone: (reason: string) => void = () => {};
	const done = new Promise<string>((resolve) => {
		resolveDone = resolve;
	});
	let inFlight = 0;
	let queue: Promise<unknown> = Promise.resolve();

	const idleTimer = setTimeout(() => void stop(`idle for ${Math.round(idleMs / 1000)}s`), idleMs);
	const watchTimer = setInterval(() => {
		if (!existsSync(runtime)) void stop('its runtime folder is gone');
		else if (inodeOf(paths.socket) !== socketInode) void stop('its socket was removed or replaced');
	}, watchMs);

	function stop(reason: string): Promise<void> {
		stopping ??= (async () => {
			clearTimeout(idleTimer);
			clearInterval(watchTimer);
			// Closing removes the socket file. Only close while the file is still ours: once it was replaced, closing would remove the
			// newer embedder's socket, so the listener is only let go of and the process exit closes it.
			if (inodeOf(paths.socket) === socketInode) listener.close();
			else listener.unref();
			await waitUntil(() => inFlight === 0, DRAIN_MS);
			releaseLock(paths.lock, token);
			if (paths.fallbackDir) {
				try {
					rmdirSync(paths.fallbackDir);
				} catch {
					// not empty, or already gone
				}
			}
			log(`embedder ${backend.model} stopped: ${reason}`);
			resolveDone(reason);
		})();
		return stopping;
	}

	async function answer(line: string): Promise<{ reply: Reply; after?: () => void }> {
		let message: Record<string, unknown> | null = null;
		try {
			message = jsonObject(JSON.parse(line));
		} catch {
			// handled below
		}
		if (!message) return { reply: { ok: false, error: 'a request is one JSON object on one line' } };
		// A hello is a status check, not use: it does not keep the embedder alive.
		if (message.op === 'hello') return { reply: { ok: true, backend: backend.name, model: backend.model, pid: process.pid } };
		if (message.op === 'stop') return { reply: { ok: true }, after: () => void stop('asked to stop') };
		if (message.op !== 'embed') return { reply: { ok: false, error: `unknown op ${JSON.stringify(message.op)} (hello, embed or stop)` } };
		const embedRequest = readEmbedRequest(message);
		if (typeof embedRequest === 'string') return { reply: { ok: false, error: embedRequest } };
		idleTimer.refresh();
		const work = queue.then(() => backend.embed(embedRequest.kind, embedRequest.inputs));
		queue = work.catch(() => undefined);
		try {
			const vectors = await work;
			if (vectors.length !== embedRequest.inputs.length) throw new Error(`the model returned ${vectors.length} vectors for ${embedRequest.inputs.length} texts`);
			return { reply: { ok: true, model: backend.model, vectors: vectors.map(encodeVector) } };
		} catch (err) {
			log(`embed failed: ${errorMessage(err)}`);
			return { reply: { ok: false, error: errorMessage(err) } };
		} finally {
			idleTimer.refresh();
		}
	}

	listener.on('connection', (conn) => {
		let buffer = '';
		let handled = false;
		let finished = false;
		// A request counts as in flight from its line until its answer is sent or the caller hangs up, whichever comes first.
		const finish = () => {
			if (!handled || finished) return;
			finished = true;
			inFlight -= 1;
		};
		const respond = (reply: Reply, after?: () => void) =>
			conn.end(`${JSON.stringify(reply)}\n`, () => {
				finish();
				after?.();
			});
		conn.setEncoding('utf8');
		conn.on('error', () => {});
		conn.on('close', finish);
		conn.on('data', (chunk: string) => {
			if (handled) return;
			buffer += chunk;
			const end = buffer.indexOf('\n');
			if (end === -1 && buffer.length <= MAX_REQUEST_CHARS) return;
			handled = true;
			inFlight += 1;
			const line = buffer.slice(0, end);
			buffer = '';
			if (end === -1) respond({ ok: false, error: 'the request is too large' });
			else void answer(line).then(({ reply, after }) => respond(reply, after));
		});
	});

	log(`embedder ${backend.model} (pid ${process.pid}) listening on ${paths.socket}`);
	return { socket: paths.socket, done, stop };
}

/**
 * The embedder process's main: `--runtime <dir> --backend <name>`, as ensureEmbedder starts it. Losing the start race exits quietly.
 * -> the exit code
 */
export async function runEmbedderMain(argv: readonly string[], backendFor: (name: EmbedderBackendName) => EmbedBackend): Promise<number> {
	const runtime = flagValue(argv, '--runtime');
	const name = flagValue(argv, '--backend');
	const stamp = (line: string) => console.error(`[${new Date().toISOString()}] ${line}`);
	if (!runtime || !isEmbedderBackendName(name)) {
		stamp('usage: embedder.ts --runtime <data folder>/.runtime --backend transformers|ollama');
		return 2;
	}
	let server: EmbedderServer;
	try {
		server = await serveEmbedder({ runtime, backend: backendFor(name), log: stamp });
	} catch (err) {
		stamp(err instanceof EmbedderBusy ? `not started: ${err.message}` : `could not start: ${errorMessage(err)}`);
		return err instanceof EmbedderBusy ? 0 : 1;
	}
	for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => void server.stop(signal));
	await server.done;
	return 0;
}
