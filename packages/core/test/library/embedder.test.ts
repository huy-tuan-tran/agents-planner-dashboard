// The embedder in process (packages/core/src/integrations/embedder.ts): which backend DASHBOARD_EMBEDDER picks (`fake` only with its
// owner pid), the socket path and its /tmp fallback (a client sends nothing to a folder or socket that is not this user's own), the
// server (a 0600 socket, the lock, stale sockets and locks, the idle exit, the watchdog, the protocol), connecting without starting,
// and the two backends' failure paths. The fake backend from test-support stands in for the model; starting the
// process (ensureEmbedder) is covered end to end in e2e/library/embedder.test.ts.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import {
	EmbedderBusy,
	FAKE_EMBEDDER_OWNER_ENV,
	MODEL_FILES,
	MODEL_NOT_INSTALLED,
	OLLAMA_MODEL,
	RUNTIME_NOT_INSTALLED,
	SOCKET_PATH_FALLBACK_BYTES,
	backendProblem,
	checkSocket,
	connectEmbedder,
	embedderChoice,
	embedderPaths,
	helloEmbedder,
	lockHolder,
	ollamaBackend,
	serveEmbedder,
	stopEmbedder,
	transformersBackend,
} from '@agent-planner/core/integrations/embedder.ts';
import type { EmbedBackend, EmbedderServer } from '@agent-planner/core/integrations/embedder.ts';
import { cosine } from '@agent-planner/core/storage/library-vectors.ts';
import { FAKE_EMBEDDER_MODEL, fakeBackend, fakeVector } from '@agent-planner/test-support/fake-embedder.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { sleep } from '@agent-planner/test-support/timing.ts';
import { defined, failed, succeeded } from '@agent-planner/test-support/values.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'library-embedder-'));
const servers: EmbedderServer[] = [];
const runtimes: string[] = [];
afterAll(async () => {
	await Promise.all(servers.map((server) => server.stop('test over')));
	for (const runtime of runtimes) {
		const { fallbackDir } = embedderPaths(runtime);
		if (fallbackDir) rmSync(fallbackDir, { recursive: true, force: true });
	}
	rmSync(scratch, { recursive: true, force: true });
});
let folders = 0;

/** A runtime folder; `long` makes its socket path long enough for the /tmp fallback whatever the temp folder is. */
function freshRuntime({ long = false } = {}): string {
	const runtime = path.join(scratch, `runtime-${(folders += 1)}${long ? `-${'x'.repeat(SOCKET_PATH_FALLBACK_BYTES)}` : ''}`);
	mkdirSync(runtime, { recursive: true });
	runtimes.push(runtime);
	return runtime;
}

async function serve(runtime: string, backend: EmbedBackend = fakeBackend(), options: { idleMs?: number; watchMs?: number } = {}): Promise<EmbedderServer> {
	const server = await serveEmbedder({ runtime, backend, log: () => {}, ...options });
	servers.push(server);
	return server;
}

/** The env that points connectEmbedder at `runtime` (the runtime folder override every runtime file honours); `fake` needs its owner pid. */
const envFor = (runtime: string, backend = 'fake'): NodeJS.ProcessEnv => ({ DASHBOARD_EMBEDDER: backend, DASHBOARD_HOOK_STATE_DIR: runtime, [FAKE_EMBEDDER_OWNER_ENV]: String(process.pid) });

/** A listener that answers every request as an embedder's hello would, counting the requests it was sent. */
async function impostor(socket: string): Promise<{ requests: () => number; close: () => Promise<void> }> {
	let requests = 0;
	const server = net.createServer((conn) => {
		conn.on('data', () => {
			requests += 1;
			conn.end(`${JSON.stringify({ ok: true, backend: 'fake', model: FAKE_EMBEDDER_MODEL, pid: process.pid })}\n`);
		});
	});
	await new Promise<void>((resolve) => server.listen(socket, resolve));
	return { requests: () => requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

interface RawReply {
	ok: boolean;
	error?: string;
}

/** Sends one raw line and reads the one line back. */
function rawRequest(socket: string, line: string): Promise<RawReply> {
	return new Promise((resolve, reject) => {
		const conn = net.createConnection(socket);
		let buffer = '';
		conn.setEncoding('utf8');
		conn.on('connect', () => conn.write(`${line}\n`));
		conn.on('data', (chunk: string) => {
			buffer += chunk;
			if (buffer.includes('\n')) {
				conn.destroy();
				resolve(parseJson<RawReply>(buffer.slice(0, buffer.indexOf('\n'))));
			}
		});
		conn.on('error', reject);
	});
}

/** What a client finds on the socket: 'live', or the connection error code. */
function probe(socket: string): Promise<string> {
	return new Promise((resolve) => {
		const conn = net.createConnection(socket);
		conn.on('connect', () => {
			conn.destroy();
			resolve('live');
		});
		conn.on('error', (err: NodeJS.ErrnoException) => resolve(err.code ?? 'error'));
	});
}

const settledWithin = async (done: Promise<string>, ms: number): Promise<string | null> => Promise.race([done, sleep(ms).then(() => null)]);

/** A cache folder holding the runtime's package.json and, when asked, the model files (empty: only their presence is checked). */
function fakeCache({ runtime = true, model = false }: { runtime?: boolean; model?: boolean }): { home: string; cache: { runtime: string; models: string } } {
	const home = path.join(scratch, `home-${(folders += 1)}`);
	const cache = { runtime: path.join(home, '.cache', 'agent-planner', 'embedder'), models: path.join(home, '.cache', 'agent-planner', 'models') };
	if (runtime) {
		const pkg = path.join(cache.runtime, 'node_modules', '@huggingface', 'transformers');
		mkdirSync(pkg, { recursive: true });
		writeFileSync(path.join(pkg, 'package.json'), '{"name":"@huggingface/transformers","version":"4.3.2"}\n');
	}
	if (model) {
		for (const file of MODEL_FILES) {
			const target = path.join(cache.models, 'onnx-community', 'embeddinggemma-300m-ONNX', file);
			mkdirSync(path.dirname(target), { recursive: true });
			writeFileSync(target, '');
		}
	}
	return { home, cache };
}

describe('choosing a backend', () => {
	test('DASHBOARD_EMBEDDER names it or turns it off; unset means transformers once its runtime is installed, else off', () => {
		const nothing = fakeCache({ runtime: false });
		const installed = fakeCache({ runtime: true });
		assert.deepEqual(embedderChoice({ DASHBOARD_EMBEDDER: 'off' }), { off: 'DASHBOARD_EMBEDDER is off' });
		for (const backend of ['transformers', 'ollama']) assert.deepEqual(embedderChoice({ DASHBOARD_EMBEDDER: backend, HOME: nothing.home }), { backend });
		assert.deepEqual(embedderChoice({ DASHBOARD_EMBEDDER: 'fake', [FAKE_EMBEDDER_OWNER_ENV]: String(process.pid) }), { backend: 'fake' });
		assert.deepEqual(embedderChoice({ DASHBOARD_EMBEDDER: 'voyage' }), { off: 'DASHBOARD_EMBEDDER is "voyage" (it takes transformers, ollama or off)' });
		assert.deepEqual(embedderChoice({ HOME: nothing.home }), { off: 'no embedder is set up: run `context.ts setup`' });
		assert.deepEqual(embedderChoice({ HOME: installed.home }), { backend: 'transformers' });
	});

	test('fake, the tests\' stand-in, is off unless its owner pid is set too, so it never serves a real search', () => {
		const refused = { off: "DASHBOARD_EMBEDDER=fake is the tests' stand-in and needs FAKE_EMBEDDER_OWNER_PID (the test process's pid)" };
		assert.deepEqual(embedderChoice({ DASHBOARD_EMBEDDER: 'fake' }), refused);
		for (const owner of ['', ' ', '0', 'abc', '-5']) assert.deepEqual(embedderChoice({ DASHBOARD_EMBEDDER: 'fake', [FAKE_EMBEDDER_OWNER_ENV]: owner }), refused, `owner "${owner}"`);
	});

	test('transformers needs its runtime and the three model files before any process starts; ollama and fake are checked on use', () => {
		assert.equal(backendProblem('transformers', { HOME: fakeCache({ runtime: false }).home }), RUNTIME_NOT_INSTALLED);
		assert.equal(backendProblem('transformers', { HOME: fakeCache({ runtime: true }).home }), MODEL_NOT_INSTALLED);
		assert.equal(MODEL_NOT_INSTALLED, 'model not installed: run `context.ts setup`');
		assert.equal(backendProblem('transformers', { HOME: fakeCache({ runtime: true, model: true }).home }), null);
		assert.equal(backendProblem('ollama', { HOME: fakeCache({ runtime: false }).home }), null);
		assert.equal(backendProblem('fake', {}), null);
	});
});

describe('the socket path', () => {
	const runtimeFor = (socketBytes: number, filler = 'a') => `/${filler.repeat(socketBytes - '/embedder.sock'.length - 1)}`;

	test('the data folder socket up to 102 bytes; from 103 bytes (104 with the NUL) a private folder in /tmp keyed by the runtime folder', () => {
		const short = embedderPaths(runtimeFor(SOCKET_PATH_FALLBACK_BYTES - 1), 501);
		assert.equal(Buffer.byteLength(short.socket), 102);
		assert.deepEqual([short.socket, short.fallbackDir], [path.join(runtimeFor(102), 'embedder.sock'), null]);

		const long = embedderPaths(runtimeFor(SOCKET_PATH_FALLBACK_BYTES), 501);
		const fallbackDir = defined(long.fallbackDir, 'the fallback folder');
		assert.match(fallbackDir, /^\/tmp\/apd-501-[0-9a-f]{16}$/);
		assert.equal(long.socket, path.join(fallbackDir, 'embedder.sock'));
		assert.deepEqual([long.lock, long.log], [path.join(runtimeFor(103), 'embedder.lock'), path.join(runtimeFor(103), 'embedder.log')], 'the lock and the log stay in the runtime folder');
		assert.equal(embedderPaths(runtimeFor(103), 501).socket, long.socket, 'the same folder gives the same socket');
		assert.notEqual(embedderPaths(runtimeFor(103, 'b'), 501).socket, long.socket);
	});

	test('the limit counts bytes, not characters', () => {
		const accented = `/${'ệ'.repeat(30)}`;
		assert.ok(path.join(accented, 'embedder.sock').length < SOCKET_PATH_FALLBACK_BYTES);
		assert.notEqual(embedderPaths(accented, 501).fallbackDir, null);
	});
});

describe('the server', () => {
	test('a 0600 socket in a 0700 folder, the umask restored, and hello names the backend, the model and the pid', async () => {
		const runtime = freshRuntime({ long: true });
		const umask = process.umask();
		const server = await serve(runtime);
		assert.equal(process.umask(), umask);
		assert.equal(statSync(server.socket).mode & 0o777, 0o600);
		const fallbackDir = defined(embedderPaths(runtime).fallbackDir, 'the fallback folder');
		assert.equal(statSync(fallbackDir).mode & 0o777, 0o700);
		assert.deepEqual(await helloEmbedder(embedderPaths(runtime)), { backend: 'fake', model: FAKE_EMBEDDER_MODEL, pid: process.pid });
		assert.equal(lockHolder(embedderPaths(runtime).lock), process.pid);

		await server.stop('test');
		assert.equal(await server.done, 'test');
		assert.deepEqual([existsSync(server.socket), existsSync(embedderPaths(runtime).lock)], [false, false], 'the socket and the lock go with it');
		assert.equal(existsSync(fallbackDir), false, 'and the empty fallback folder');
	});

	test('a fallback folder that others can open is refused', async () => {
		const runtime = freshRuntime({ long: true });
		const fallbackDir = defined(embedderPaths(runtime).fallbackDir, 'a fallback folder');
		mkdirSync(fallbackDir, { mode: 0o755 });
		await assert.rejects(serve(runtime), /only this user can open/);
		rmSync(fallbackDir, { recursive: true });
	});

	test('vectors come back exact, in batches of 32, documents and queries alike', async () => {
		const runtime = freshRuntime();
		const backend = fakeBackend();
		await serve(runtime, backend);
		const client = succeeded(await connectEmbedder({ env: envFor(runtime) })).client;
		assert.equal(client.model, FAKE_EMBEDDER_MODEL);
		const inputs = Array.from({ length: 70 }, (_, n) => ({ title: `T${n}`, text: `chunk number ${n} about retries` }));
		const vectors = await client.embedDocuments(inputs);
		assert.deepEqual(backend.calls.map((call) => [call.kind, call.inputs.length]), [['document', 32], ['document', 32], ['document', 6]]);
		assert.deepEqual([...defined(vectors[69], 'the last vector')], [...fakeVector('chunk number 69 about retries')]);
		const [query] = await client.embedQueries(['how do retries work']);
		assert.deepEqual(backend.calls.at(-1), { kind: 'query', inputs: [{ title: '', text: 'how do retries work' }] });
		assert.ok(cosine(defined(query, 'the query vector'), defined(vectors[0], 'a document vector')) > 0.3, 'shared words are close');
	});

	test('a second start loses to the lock, and to a live socket when the lock is gone', async () => {
		const runtime = freshRuntime();
		const first = await serve(runtime);
		await assert.rejects(serve(runtime), (err: unknown) => err instanceof EmbedderBusy && /holds/.test(err.message));
		rmSync(embedderPaths(runtime).lock);
		await assert.rejects(serve(runtime), (err: unknown) => err instanceof EmbedderBusy && /already answers/.test(err.message));
		assert.equal(existsSync(embedderPaths(runtime).lock), false, 'the loser lets go of the lock it took');
		assert.equal(await probe(first.socket), 'live', 'and leaves the running socket alone');
	});

	test('a stale socket and a stale lock left by a dead process are taken over', async () => {
		const runtime = freshRuntime();
		const paths = embedderPaths(runtime);
		if (paths.fallbackDir) mkdirSync(paths.fallbackDir, { mode: 0o700 });
		// A socket file nobody listens on: a listener's file kept through a hard link while the listener closes.
		const dead = net.createServer();
		await new Promise<void>((resolve) => dead.listen(paths.socket, resolve));
		linkSync(paths.socket, `${paths.socket}.keep`);
		await new Promise<void>((resolve) => dead.close(() => resolve()));
		renameSync(`${paths.socket}.keep`, paths.socket);
		assert.equal(await probe(paths.socket), 'ECONNREFUSED');
		writeFileSync(paths.lock, '99999999 a-dead-embedder\n');

		const server = await serve(runtime);
		assert.equal(await probe(server.socket), 'live');
		assert.match(readFileSync(paths.lock, 'utf8'), new RegExp(`^${process.pid} `));
	});

	test('it stops after the idle time; an embed request keeps it alive, a hello does not', async () => {
		const runtime = freshRuntime();
		const server = await serve(runtime, fakeBackend(), { idleMs: 600 });
		const client = succeeded(await connectEmbedder({ env: envFor(runtime) })).client;
		for (const deadline = Date.now() + 1500; Date.now() < deadline; ) {
			await client.embedQueries(['keep alive']);
			await sleep(100);
		}
		assert.equal(await settledWithin(server.done, 0), null, 'still up after embedding for longer than the idle time');
		let stopped: string | null = null;
		for (const deadline = Date.now() + 5000; !stopped && Date.now() < deadline; ) {
			await helloEmbedder(embedderPaths(runtime));
			stopped = await settledWithin(server.done, 100);
		}
		assert.match(defined(stopped, 'an idle stop while only hellos came'), /^idle/);
		assert.equal(existsSync(server.socket), false);
	});

	test('it stops when its socket is replaced, without removing the newer one, and when its runtime folder is gone', async () => {
		const runtime = freshRuntime();
		const server = await serve(runtime, fakeBackend(), { watchMs: 50 });
		rmSync(server.socket);
		const newer = net.createServer();
		await new Promise<void>((resolve) => newer.listen(server.socket, resolve));
		assert.match(defined(await settledWithin(server.done, 3000), 'a stop'), /removed or replaced/);
		assert.equal(await probe(server.socket), 'live', 'the newer socket is still there');
		await new Promise<void>((resolve) => newer.close(() => resolve()));

		const other = freshRuntime();
		const second = await serve(other, fakeBackend(), { watchMs: 50 });
		rmSync(other, { recursive: true });
		assert.match(defined(await settledWithin(second.done, 3000), 'a stop'), /runtime folder is gone/);
		assert.equal(existsSync(second.socket), false);
	});

	test('a bad request gets an error answer, and a stop request stops it', async () => {
		const runtime = freshRuntime();
		const server = await serve(runtime);
		const errorOf = async (line: string) => defined((await rawRequest(server.socket, line)).error, `an error for ${line.slice(0, 40)}`);
		assert.match(await errorOf('not json'), /one JSON object/);
		assert.match(await errorOf('{"op":"dance"}'), /unknown op/);
		assert.match(await errorOf('{"op":"embed","kind":"poem","inputs":[]}'), /kind must be/);
		assert.match(await errorOf(JSON.stringify({ op: 'embed', kind: 'query', inputs: Array.from({ length: 257 }, () => ({ text: 'x' })) })), /at most 256/);
		assert.match(await errorOf(JSON.stringify({ op: 'embed', kind: 'query', inputs: [{ text: 'x'.repeat(32_001) }] })), /at most 32000 characters/);
		assert.match(await errorOf(JSON.stringify({ op: 'embed', kind: 'query', inputs: [{ text: 7 }] })), /both text/);
		assert.deepEqual(await rawRequest(server.socket, '{"op":"stop"}'), { ok: true });
		assert.equal(await server.done, 'asked to stop');
	});

	test('a backend failure is the answer, and the next request loads again', async () => {
		const runtime = freshRuntime();
		let failures = 1;
		const flaky: EmbedBackend = {
			name: 'fake',
			model: FAKE_EMBEDDER_MODEL,
			async embed(_kind, inputs) {
				if (failures-- > 0) throw new Error(MODEL_NOT_INSTALLED);
				return inputs.map((input) => fakeVector(input.text));
			},
		};
		await serve(runtime, flaky);
		const client = succeeded(await connectEmbedder({ env: envFor(runtime) })).client;
		await assert.rejects(client.embedQueries(['first']), { message: MODEL_NOT_INSTALLED });
		assert.equal((await client.embedQueries(['second'])).length, 1);
	});
});

describe('connecting without starting (the dashboard server)', () => {
	test('off, nothing running and another backend each give the reason; a running one of the chosen backend gives a client', async () => {
		const runtime = freshRuntime();
		assert.equal(failed(await connectEmbedder({ env: envFor(runtime, 'off') })).reason, 'DASHBOARD_EMBEDDER is off');
		assert.match(failed(await connectEmbedder({ env: envFor(runtime) })).reason, /no embedder is running/);
		assert.equal(existsSync(embedderPaths(runtime).lock), false, 'it starts nothing');
		await serve(runtime, fakeBackend({ name: 'ollama' }));
		assert.equal(failed(await connectEmbedder({ env: envFor(runtime) })).reason, 'the running embedder is ollama, not fake');
		assert.equal(succeeded(await connectEmbedder({ env: envFor(runtime, 'ollama') })).client.backend, 'ollama');
	});

	test('a fallback folder others can open is refused, and nothing is sent to the socket in it', async () => {
		const runtime = freshRuntime({ long: true });
		const paths = embedderPaths(runtime);
		const fallbackDir = defined(paths.fallbackDir, 'a fallback folder');
		// What another user would do: make the folder first, open to others, and listen in it.
		mkdirSync(fallbackDir);
		chmodSync(fallbackDir, 0o755);
		const listener = await impostor(paths.socket);
		try {
			const refused = `${fallbackDir} must be a folder of this user that only this user can open (mode 0700): remove it and try again`;
			assert.equal(failed(await connectEmbedder({ env: envFor(runtime) })).reason, refused);
			assert.equal(await helloEmbedder(paths), null);
			assert.equal(await stopEmbedder({ runtime }), false);
			assert.equal(listener.requests(), 0, 'no hello and no stop reached the socket');
			chmodSync(fallbackDir, 0o700);
			assert.equal(succeeded(await connectEmbedder({ env: envFor(runtime) })).client.backend, 'fake', 'a private folder of this user is fine');
			assert.equal(listener.requests(), 1);
		} finally {
			await listener.close();
		}
	});

	test('no folder means no embedder and no connection; the folder is checked again once the connection opens, before anything is written', async () => {
		const runtime = freshRuntime({ long: true });
		const paths = embedderPaths(runtime);
		const fallbackDir = defined(paths.fallbackDir, 'a fallback folder');
		assert.equal(checkSocket(paths).state, 'missing');
		assert.equal(await helloEmbedder(paths), null);
		mkdirSync(fallbackDir, { mode: 0o700 });
		const listener = await impostor(paths.socket);
		const other = await impostor(path.join(fallbackDir, 'other.sock'));
		try {
			assert.equal(checkSocket(paths).state, 'ok');
			// The socket is replaced by another after the first check but before the connect event: the payload must not go out, even
			// though the new one is a socket of this user too.
			const replaced = helloEmbedder(paths);
			renameSync(path.join(fallbackDir, 'other.sock'), paths.socket);
			assert.equal(await replaced, null);
			assert.equal(listener.requests() + other.requests(), 0);
			// The folder is opened to others between the two checks: refused the same way.
			const opened = helloEmbedder(paths);
			chmodSync(fallbackDir, 0o755);
			assert.equal(await opened, null);
			assert.equal(listener.requests() + other.requests(), 0);
		} finally {
			await listener.close();
			await other.close();
		}
	});

	test('a socket path that is not a socket is refused with the reason, on the data folder path too', async () => {
		const runtime = freshRuntime();
		const paths = embedderPaths(runtime);
		if (paths.fallbackDir) mkdirSync(paths.fallbackDir, { mode: 0o700 });
		writeFileSync(paths.socket, 'not a socket');
		assert.equal(failed(await connectEmbedder({ env: envFor(runtime) })).reason, `${paths.socket} is not a socket of this user: remove it and try again`);
		assert.equal(await helloEmbedder(paths), null);
		rmSync(paths.socket);
		symlinkSync(path.join(scratch, 'elsewhere.sock'), paths.socket);
		assert.match(failed(await connectEmbedder({ env: envFor(runtime) })).reason, /is not a socket of this user/, 'a link is not followed');
	});

	test('a running fake is refused without its owner pid, whatever DASHBOARD_EMBEDDER names', async () => {
		const runtime = freshRuntime();
		await serve(runtime, fakeBackend());
		const ownerless = { DASHBOARD_EMBEDDER: 'fake', DASHBOARD_HOOK_STATE_DIR: runtime };
		const needsOwner = "DASHBOARD_EMBEDDER=fake is the tests' stand-in and needs FAKE_EMBEDDER_OWNER_PID (the test process's pid)";
		assert.equal(failed(await connectEmbedder({ env: ownerless })).reason, needsOwner);
		assert.equal(failed(await connectEmbedder({ env: { ...ownerless, DASHBOARD_EMBEDDER: 'transformers' } })).reason, `the running embedder is the tests' fake: ${needsOwner}`);
		assert.equal(succeeded(await connectEmbedder({ env: envFor(runtime) })).client.backend, 'fake');
	});
});

describe('the backends', () => {
	test('transformers says what to install before it imports anything', async () => {
		const query = [{ title: '', text: 'q' }];
		await assert.rejects(transformersBackend({ cache: fakeCache({ runtime: false }).cache }).embed('query', query), { message: RUNTIME_NOT_INSTALLED });
		await assert.rejects(transformersBackend({ cache: fakeCache({ runtime: true }).cache }).embed('query', query), { message: 'model not installed: run `context.ts setup`' });
	});

	test("ollama gets EmbeddingGemma's prefixes, and each failure says what to do", async () => {
		const port = await freePort();
		let status = 200;
		const bodies: unknown[] = [];
		const fake = Bun.serve({
			port,
			hostname: '127.0.0.1',
			async fetch(req) {
				const body = parseJson<{ input: string[] }>(await req.text());
				bodies.push(body);
				return status === 200 ? Response.json({ embeddings: body.input.map((_, n) => [n, 1, 0]) }) : new Response('{"error":"nope"}', { status });
			},
		});
		try {
			const backend = ollamaBackend({ url: `http://127.0.0.1:${port}` });
			assert.equal(backend.model, OLLAMA_MODEL);
			const vectors = await backend.embed('document', [
				{ title: 'Retry policy', text: 'Backoff.' },
				{ title: '', text: 'No title.' },
			]);
			assert.deepEqual(vectors.map((vector) => [...vector]), [[0, 1, 0], [1, 1, 0]]);
			await backend.embed('query', [{ title: '', text: 'how do jobs retry' }]);
			assert.deepEqual(bodies, [
				{ model: 'embeddinggemma', input: ['title: Retry policy | text: Backoff.', 'title: none | text: No title.'], truncate: true },
				{ model: 'embeddinggemma', input: ['task: search result | query: how do jobs retry'], truncate: true },
			]);
			status = 404;
			await assert.rejects(backend.embed('query', [{ title: '', text: 'q' }]), { message: 'model not installed: run `context.ts setup --backend ollama`' });
			status = 500;
			await assert.rejects(backend.embed('query', [{ title: '', text: 'q' }]), /ollama answered 500/);
		} finally {
			await fake.stop(true);
		}
		await assert.rejects(ollamaBackend({ url: `http://127.0.0.1:${port}` }).embed('query', [{ title: '', text: 'q' }]), /ollama does not answer/);
	});
});
