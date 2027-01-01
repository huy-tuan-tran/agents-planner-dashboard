// The embedder process end to end: context.ts reindex --embeddings starts it detached through ensureEmbedder (the fake stand-in, with
// DASHBOARD_EMBEDDER=fake), reuses it, shares it between two commands, recovers from a killed one, replaces one of another backend, and
// refuses with the reason when none can run (an ownerless `fake`, a /tmp fallback folder others can open, included); the client starts
// it again when it went away; the real program says when the model is missing; setup's refusals. Every spawn gets a throwaway HOME, so nothing here can see ~/.cache/agent-planner/ or the real model.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { MODEL_NOT_INSTALLED, SOCKET_PATH_FALLBACK_BYTES, connectEmbedder, embedderPaths, ensureEmbedder, helloEmbedder, lockHolder, stopEmbedder } from '@agent-planner/core/integrations/embedder.ts';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { libraryPaths } from '@agent-planner/core/storage/library.ts';
import { embedText, keywordSearch, openLibraryIndex, storedModel } from '@agent-planner/core/storage/library-index.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { FAKE_EMBEDDER_MODEL, FAKE_EMBEDDER_OWNER_ENV, fakeVector } from '@agent-planner/test-support/fake-embedder.ts';
import type { FakeCall } from '@agent-planner/test-support/fake-embedder.ts';
import { parseJsonLines } from '@agent-planner/test-support/json.ts';
import { defined, failed, succeeded } from '@agent-planner/test-support/values.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const contextCli = path.join(repoRoot, 'apps', 'cli', 'context.ts');
const scratch = mkdtempSync(path.join(tmpdir(), 'library-embedder-e2e-'));
const runtimes: string[] = [];
afterAll(async () => {
	for (const runtime of runtimes) {
		const { lock, fallbackDir } = embedderPaths(runtime);
		const pid = lockHolder(lock);
		await stopEmbedder({ runtime });
		if (pid) {
			if (lockHolder(lock) === pid) process.kill(pid, 'SIGKILL');
			// It removes its own fallback folder just after letting go of the lock: wait until it exits, so the two removals do not race.
			await waitFor(() => !processAlive(pid), 'the embedder exiting');
		}
		if (fallbackDir) rmSync(fallbackDir, { recursive: true, force: true });
	}
	rmSync(scratch, { recursive: true, force: true });
});
let folders = 0;

/**
 * A fresh data folder with two items, a throwaway HOME, and context.ts bound to them (DASHBOARD_EMBEDDER=fake unless `embedder` says);
 * `long` makes its socket path long enough for the /tmp fallback.
 */
function freshLibrary({ embedder = 'fake', long = false }: { embedder?: string | null; long?: boolean } = {}) {
	const base = path.join(scratch, `data-${(folders += 1)}${long ? `-${'x'.repeat(SOCKET_PATH_FALLBACK_BYTES)}` : ''}`);
	const home = path.join(scratch, `home-${folders}`);
	mkdirSync(home, { recursive: true });
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	const runtime = path.join(base, '.runtime');
	runtimes.push(runtime);
	const fakeLog = path.join(scratch, `fake-${folders}.jsonl`);
	const env: NodeJS.ProcessEnv = { ...process.env, AGENT_PLANNER_DATA: base, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'embedder-session', HOME: home, FAKE_EMBEDDER_LOG: fakeLog, [FAKE_EMBEDDER_OWNER_ENV]: String(process.pid), DASHBOARD_LIBRARY_WORKER: 'off' };
	if (embedder === null) delete env.DASHBOARD_EMBEDDER;
	else env.DASHBOARD_EMBEDDER = embedder;
	const run = (...args: string[]) => spawnSync(process.execPath, [contextCli, ...args], { encoding: 'utf8', env });
	const ok = (...args: string[]) => {
		const result = run(...args);
		assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
		return result.stdout;
	};
	/** The same command as a child process that runs alongside others. */
	const runAsync = (...args: string[]) =>
		new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
			const child = spawn(process.execPath, [contextCli, ...args], { env });
			let stdout = '';
			let stderr = '';
			child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
			child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
			child.on('close', (status) => resolve({ status, stdout, stderr }));
		});
	// Seeded with the embedder off: a note's overlap check would otherwise start it, and these tests watch the first start.
	const seed = (...args: string[]) => assert.equal(spawnSync(process.execPath, [contextCli, ...args], { encoding: 'utf8', env: { ...env, DASHBOARD_EMBEDDER: 'off' } }).status, 0);
	seed('note', 'Retries use exponential backoff with jitter.', '--title', 'Retry policy', '--summary', 'How jobs retry', '--trace', 'new');
	seed('note', 'Deploys go out on Tuesdays after the freeze.', '--title', 'Deploy day', '--trace', 'new');
	const paths = embedderPaths(runtime);
	const logLines = () => (existsSync(paths.log) ? readFileSync(paths.log, 'utf8') : '');
	const fakeCalls = () => (existsSync(fakeLog) ? parseJsonLines<FakeCall>(readFileSync(fakeLog, 'utf8')) : []);
	return { base, home, env, runtime, paths, run, ok, runAsync, logLines, fakeCalls, library: libraryPaths(base) };
}

const embedderPid = (lock: string) => defined(lockHolder(lock), 'a live embedder holding the lock');

describe('reindex --embeddings', () => {
	test('starts the embedder detached, once, and embeds every chunk (its context inside the vector) under its model', () => {
		const { ok, paths, library, fakeCalls } = freshLibrary();
		assert.match(ok('reindex', '--embeddings'), /^reindexed 2 items, 4 chunks; embedded 4 chunks with fake:hashed-words:f32$/m);
		const pid = embedderPid(paths.lock);
		assert.equal(statSync(paths.socket).mode & 0o777, 0o600);
		if (paths.fallbackDir) assert.equal(statSync(paths.fallbackDir).mode & 0o777, 0o700);

		const db = openLibraryIndex(library);
		assert.equal(storedModel(db), FAKE_EMBEDDER_MODEL);
		const chunk = defined(db.query<{ id: string; context: string; text: string }, []>("SELECT id, context, text FROM chunks WHERE item LIKE '%retry-policy' ORDER BY ord DESC LIMIT 1").get(), 'a body chunk');
		const stored = defined(db.query<{ data: Uint8Array }, [string]>('SELECT data FROM vectors WHERE chunk = ?').get(chunk.id), 'its vector');
		assert.deepEqual([...new Float32Array(stored.data.slice().buffer)], [...fakeVector(embedText(chunk.context, chunk.text))]);
		assert.equal(db.query<{ n: number }, []>('SELECT count(*) AS n FROM vectors').get()?.n, 4);
		db.close();

		assert.match(ok('reindex', '--embeddings'), /embedded 4 chunks/, 'every vector is dropped and made again');
		assert.equal(embedderPid(paths.lock), pid, 'by the same embedder, still running after each command');
		assert.deepEqual(fakeCalls().map((call) => [call.kind, call.inputs.length]), [['document', 2], ['document', 2], ['document', 2], ['document', 2]]);
	});

	test('refuses with the reason when no embedder can run, and starts nothing', () => {
		const off = freshLibrary({ embedder: 'off' });
		const refused = off.run('reindex', '--embeddings');
		assert.deepEqual([refused.status, refused.stderr.trim()], [1, 'semantic off: DASHBOARD_EMBEDDER is off']);
		const db = openLibraryIndex(off.library);
		assert.ok(keywordSearch(db, 'backoff').length > 0, 'the keyword index is untouched');
		db.close();

		const unset = freshLibrary({ embedder: null });
		assert.equal(unset.run('reindex', '--embeddings').stderr.trim(), 'semantic off: no embedder is set up: run `context.ts setup`');

		const noRuntime = freshLibrary({ embedder: 'transformers' });
		assert.equal(noRuntime.run('reindex', '--embeddings').stderr.trim(), 'semantic off: the embedding runtime is not installed: run `context.ts setup`');

		const noModel = freshLibrary({ embedder: 'transformers' });
		const runtimePackage = path.join(noModel.home, '.cache', 'agent-planner', 'embedder', 'node_modules', '@huggingface', 'transformers');
		mkdirSync(runtimePackage, { recursive: true });
		writeFileSync(path.join(runtimePackage, 'package.json'), '{"name":"@huggingface/transformers"}\n');
		assert.equal(noModel.run('reindex', '--embeddings').stderr.trim(), `semantic off: ${MODEL_NOT_INSTALLED}`);

		// The tests' stand-in only alongside the pid of the test it serves: a stray DASHBOARD_EMBEDDER=fake gets no hashed vectors.
		const ownerless = freshLibrary();
		delete ownerless.env[FAKE_EMBEDDER_OWNER_ENV];
		assert.equal(ownerless.run('reindex', '--embeddings').stderr.trim(), "semantic off: DASHBOARD_EMBEDDER=fake is the tests' stand-in and needs FAKE_EMBEDDER_OWNER_PID (the test process's pid)");

		for (const library of [off, unset, noRuntime, noModel, ownerless]) assert.deepEqual([existsSync(library.paths.lock), existsSync(library.paths.log)], [false, false]);
	});

	test('a fallback folder in /tmp that others can open (another user made it first) is refused, and nothing starts or is sent', () => {
		const lib = freshLibrary({ long: true });
		const fallbackDir = defined(lib.paths.fallbackDir, 'a fallback folder');
		mkdirSync(fallbackDir);
		chmodSync(fallbackDir, 0o755);
		const refused = lib.run('reindex', '--embeddings');
		assert.deepEqual([refused.status, refused.stderr.trim()], [1, `semantic off: ${fallbackDir} must be a folder of this user that only this user can open (mode 0700): remove it and try again`]);
		assert.deepEqual([existsSync(lib.paths.lock), existsSync(lib.paths.log), existsSync(lib.paths.socket)], [false, false, false]);
		chmodSync(fallbackDir, 0o700);
		assert.match(lib.ok('reindex', '--embeddings'), /embedded 4 chunks/, 'a private folder of this user is used');
	});

	test('two commands at once share one embedder', async () => {
		const { runAsync, paths, logLines } = freshLibrary();
		const results = await Promise.all([runAsync('reindex', '--embeddings'), runAsync('reindex', '--embeddings')]);
		for (const result of results) assert.equal(result.status, 0, result.stderr);
		embedderPid(paths.lock);
		assert.equal(logLines().match(/listening on/g)?.length, 1, logLines());
	});

	test('a killed embedder leaves its socket and lock behind; the next command starts a new one over them', async () => {
		const { ok, paths } = freshLibrary();
		ok('reindex', '--embeddings');
		const pid = embedderPid(paths.lock);
		process.kill(pid, 'SIGKILL');
		await waitFor(() => !processAlive(pid), 'the killed embedder gone');
		assert.deepEqual([existsSync(paths.socket), existsSync(paths.lock)], [true, true]);
		assert.match(ok('reindex', '--embeddings'), /embedded 4 chunks/);
		assert.notEqual(embedderPid(paths.lock), pid);
	});

	test('a running embedder of another backend is stopped and replaced by the one DASHBOARD_EMBEDDER names', async () => {
		const { ok, paths, runtime, env } = freshLibrary();
		const other = spawn(process.execPath, [path.join(repoRoot, 'packages', 'test-support', 'fake-embedder.ts'), '--runtime', runtime, '--backend', 'ollama'], { env, detached: true, stdio: 'ignore' });
		other.unref();
		const before = await waitFor(() => helloEmbedder(paths), 'the other backend answering');
		assert.equal(before.backend, 'ollama');
		ok('reindex', '--embeddings');
		const after = defined(await helloEmbedder(paths), 'an embedder');
		assert.deepEqual([after.backend, after.pid === before.pid, processAlive(before.pid)], ['fake', false, false]);
	});
});

describe('the fake embedder never outlives its test', () => {
	const fakeProgram = path.join(repoRoot, 'packages', 'test-support', 'fake-embedder.ts');
	const startFake = (runtime: string, owner: number) => spawn(process.execPath, [fakeProgram, '--runtime', runtime, '--backend', 'fake'], { env: { ...process.env, [FAKE_EMBEDDER_OWNER_ENV]: String(owner) }, stdio: 'ignore' });
	const exited = (child: ReturnType<typeof spawn>) => new Promise<number | null>((resolve) => (child.exitCode !== null ? resolve(child.exitCode) : child.once('exit', (code) => resolve(code))));

	test('it stops once the test process it names is gone (a killed run, which never reaches its cleanup)', async () => {
		const runtime = path.join(scratch, 'owner-gone', '.runtime');
		runtimes.push(runtime);
		const owner = spawn('sleep', ['30'], { stdio: 'ignore' });
		const fake = startFake(runtime, defined(owner.pid, 'the owner pid'));
		try {
			await waitFor(() => helloEmbedder(embedderPaths(runtime)), 'the fake answering');
			owner.kill('SIGKILL');
			assert.equal(await exited(fake), 0);
			assert.equal(lockHolder(embedderPaths(runtime).lock), null);
		} finally {
			owner.kill('SIGKILL');
			fake.kill('SIGKILL');
		}
	});

	test('it stops once its runtime folder is removed, and refuses to start without an owner', async () => {
		const runtime = path.join(scratch, 'folder-gone', '.runtime');
		runtimes.push(runtime);
		const fake = startFake(runtime, process.pid);
		try {
			await waitFor(() => helloEmbedder(embedderPaths(runtime)), 'the fake answering');
			rmSync(path.dirname(runtime), { recursive: true, force: true });
			assert.equal(await exited(fake), 0);
		} finally {
			fake.kill('SIGKILL');
		}
		const env: NodeJS.ProcessEnv = { ...process.env };
		delete env[FAKE_EMBEDDER_OWNER_ENV];
		const ownerless = spawnSync(process.execPath, [fakeProgram, '--runtime', path.join(scratch, 'ownerless', '.runtime'), '--backend', 'fake'], { encoding: 'utf8', env, timeout: 10_000 });
		assert.equal(ownerless.status, 2);
		assert.match(ownerless.stderr, /FAKE_EMBEDDER_OWNER_PID/);
	});
});

describe('the client', () => {
	test('starts the embedder again and retries once when it went away between two requests', async () => {
		const { env, runtime } = freshLibrary();
		const client = succeeded(await ensureEmbedder({ env })).client;
		const first = client.pid;
		assert.equal((await client.embedQueries(['before'])).length, 1);
		assert.equal(await stopEmbedder({ runtime }), true);
		assert.deepEqual([...defined((await client.embedQueries(['after']))[0], 'a vector')], [...fakeVector('after')]);
		assert.notEqual(client.pid, first);
	});
});

describe('the real embedder program', () => {
	test('starts without a model, and answers an embed request with what to install', async () => {
		const { home, runtime, paths } = freshLibrary({ embedder: 'transformers' });
		const runtimePackage = path.join(home, '.cache', 'agent-planner', 'embedder', 'node_modules', '@huggingface', 'transformers');
		mkdirSync(runtimePackage, { recursive: true });
		writeFileSync(path.join(runtimePackage, 'package.json'), '{"name":"@huggingface/transformers"}\n');
		const program = spawn(process.execPath, [path.join(repoRoot, 'apps', 'server', 'embedder.ts'), '--runtime', runtime, '--backend', 'transformers'], { env: { ...process.env, HOME: home }, stdio: 'ignore' });
		try {
			const hello = await waitFor(() => helloEmbedder(paths), 'the embedder answering');
			assert.deepEqual([hello.backend, hello.model, hello.pid], ['transformers', 'transformers:embeddinggemma-300m:q4', program.pid]);
			const client = succeeded(await connectEmbedder({ env: { DASHBOARD_EMBEDDER: 'transformers', DASHBOARD_HOOK_STATE_DIR: runtime } })).client;
			await assert.rejects(client.embedQueries(['q']), { message: MODEL_NOT_INSTALLED });
		} finally {
			await stopEmbedder({ runtime });
		}
		const usage = spawnSync(process.execPath, [path.join(repoRoot, 'apps', 'server', 'embedder.ts'), '--runtime', runtime, '--backend', 'nope'], { encoding: 'utf8' });
		assert.equal(usage.status, 2);
		assert.equal(failed(await connectEmbedder({ env: { DASHBOARD_EMBEDDER: 'transformers', DASHBOARD_HOOK_STATE_DIR: runtime } })).reason.startsWith('no embedder is running'), true);
	});
});

describe('setup', () => {
	test('runs without a data folder, refuses an unknown backend, and says when ollama is missing', () => {
		const outside = path.join(scratch, 'no-project');
		mkdirSync(outside, { recursive: true });
		const env: NodeJS.ProcessEnv = { ...process.env, HOME: path.join(scratch, 'setup-home'), PATH: '/usr/bin:/bin' };
		delete env.AGENT_PLANNER_DATA;
		delete env.DASHBOARD_PLANS_BASE;
		const setup = (...args: string[]) => spawnSync(process.execPath, [contextCli, 'setup', ...args], { encoding: 'utf8', env, cwd: outside });
		const unknown = setup('--backend', 'voyage');
		assert.deepEqual([unknown.status, unknown.stderr.trim()], [2, 'usage: context.ts setup [--backend transformers|ollama]']);
		const ollama = setup('--backend', 'ollama');
		assert.equal(ollama.status, 1);
		assert.match(ollama.stderr, /setup failed: ollama is not installed/);
	});
});
