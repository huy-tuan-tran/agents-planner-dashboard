// Hardening tests: malformed requests, headers, SSE cap, static HEAD, startup without node_modules / public/dist or on a taken port, and the POST guard
// on every route in packages/test-support/post-routes.ts. Each block spawns its own server on a throwaway port.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer as createNetServer } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import { POST_ROUTES } from '@agent-planner/test-support/post-routes.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import type { ChildProcess } from 'node:child_process';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tempDirs: string[] = [];
const children: ChildProcess[] = [];
afterAll(() => {
	for (const child of children) child.kill();
	for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

async function startServer({ serverPath = path.join(dashboardDir, 'apps/server/server.ts'), env = {} }: { serverPath?: string; env?: Record<string, string> } = {}) {
	const port = await freePort();
	const root = mkdtempSync(path.join(tmpdir(), 'dashboard-hard-'));
	tempDirs.push(root);
	const child = spawn(process.execPath, [serverPath], {
		env: {
			...process.env,
			DASHBOARD_PORT: String(port),
			DASHBOARD_ROOT: root,
			DASHBOARD_COMMENTS_PATH: path.join(root, 'comments.jsonl'),
			DASHBOARD_DB_PATH: path.join(root, 'test.db'),
			DASHBOARD_NO_POLL: '1',
			...env,
		},
		stdio: 'ignore',
	});
	children.push(child);
	const base = `http://127.0.0.1:${port}`;
	await waitForServer(base, { ready: async (res) => res.ok });
	return { port, base, root, child };
}

type TestServer = Awaited<ReturnType<typeof startServer>>;

const rawRequest = (port: number, requestLine: string) =>
	new Promise<string>((resolve, reject) => {
		const socket = connect(port, '127.0.0.1', () => socket.write(`${requestLine} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
		let data = '';
		socket.on('data', (chunk) => (data += chunk));
		socket.on('end', () => resolve(data));
		socket.on('error', reject);
	});

describe('request handler', () => {
	let server: TestServer;
	beforeAll(async () => {
		server = await startServer();
	});

	test('malformed targets get 400 with no stack, and the server keeps answering', async () => {
		for (const target of ['GET //[', 'GET /%zz', 'GET //evil.example/x']) {
			const reply = await rawRequest(server.port, target);
			assert.match(reply, /^HTTP\/1\.1 400 /, target);
			assert.doesNotMatch(reply, /at |node:|\.ts/, 'no stack trace leaked');
		}
		assert.equal((await fetch(`${server.base}/api/state`)).status, 200);
	});

	test('every response carries the security headers', async () => {
		for (const route of ['/', '/api/state', '/style.css', '/nope']) {
			const res = await fetch(server.base + route);
			await res.arrayBuffer();
			assert.equal(res.headers.get('x-content-type-options'), 'nosniff', route);
			assert.equal(res.headers.get('x-frame-options'), 'DENY', route);
			assert.equal(res.headers.get('referrer-policy'), 'no-referrer', route);
			const csp = res.headers.get('content-security-policy') ?? '';
			assert.match(csp, /default-src 'self'/);
			assert.match(csp, /script-src 'self'(;|$)/);
			assert.match(csp, /frame-ancestors 'none'/);
		}
		const bad = await rawRequest(server.port, 'GET //[');
		assert.match(bad, /content-security-policy/i);
	});

	test('icon sheet route is gone and the CSP allows no external CDN', async () => {
		assert.equal((await fetch(`${server.base}/icon-sheet.html`)).status, 404);
		const csp = (await fetch(`${server.base}/`)).headers.get('content-security-policy') ?? '';
		assert.doesNotMatch(csp, /skymavis/i);
	});

	test('GET /api/health answers without a plan, so the daemon can tell a server is up', async () => {
		const res = await fetch(`${server.base}/api/health`);
		assert.equal(res.status, 200);
		const health = await jsonBody<{ ok: boolean; id: string }>(res);
		assert.equal(health.ok, true);
		assert.match(health.id, /^[0-9a-f]{16}$/, 'the dashboard id tells this server from another repo\'s on the same port');
	});

	test('HEAD on static routes returns headers and no body', async () => {
		for (const route of ['/', '/app.js', '/app.css', '/style.css']) {
			const res = await fetch(server.base + route, { method: 'HEAD' });
			assert.equal(res.status, 200, route);
			assert.match(res.headers.get('content-type') ?? '', /text\//);
			assert.equal((await res.text()).length, 0, route);
		}
	});

	test('the removed worker routes are gone', async () => {
		assert.equal((await fetch(`${server.base}/api/worker-log?dispatch=x`)).status, 404);
		assert.equal((await fetch(`${server.base}/api/state`).then((res) => jsonBody<{ live: Record<string, unknown> }>(res))).live.workers, undefined, 'the payload carries no workers');
	});

	test('Origin on localhost with a 127.0.0.1 Host is refused for writes', async () => {
		const res = await fetch(`${server.base}/api/comments`, {
			method: 'POST',
			headers: { origin: `http://localhost:${server.port}`, 'x-dashboard': '1', 'content-type': 'application/json' },
			body: JSON.stringify({ doc: 'x', text: 'x' }),
		});
		assert.equal(res.status, 403);
	});

	test('/api/pending/move: oversize body is 413, wrong Host is 400', async () => {
		const headers = { origin: server.base, 'x-dashboard': '1', 'content-type': 'application/json' };
		const big = await fetch(`${server.base}/api/pending/move`, { method: 'POST', headers, body: JSON.stringify({ id: 'a'.repeat(20 * 1024) }) });
		assert.equal(big.status, 413);
		const status = await new Promise((resolve, reject) => {
			const req = request({ host: '127.0.0.1', port: server.port, path: '/api/pending/move', method: 'POST', headers: { ...headers, host: 'evil.example' } }, (res) => {
				res.resume();
				resolve(res.statusCode);
			});
			req.on('error', reject);
			req.end('{}');
		});
		assert.equal(status, 400);
	});

	test('event streams are capped at 20, then 503', async () => {
		// Each accepted stream is read once (its first frame is written on connect), so the server has registered it before the next one opens;
		// the streams open one at a time until the first refusal, and none is closed until the count is taken.
		const controllers: AbortController[] = [];
		const statuses: number[] = [];
		try {
			for (let index = 0; index < 22; index += 1) {
				const controller = new AbortController();
				controllers.push(controller);
				const res = await fetch(`${server.base}/events`, { signal: controller.signal });
				statuses.push(res.status);
				if (res.status === 200) await res.body?.getReader().read();
			}
		} finally {
			for (const controller of controllers) controller.abort();
		}
		assert.equal(statuses.filter((status) => status === 200).length, 20, `statuses: ${statuses.join(',')}`);
		assert.deepEqual(statuses.slice(20), [503, 503]);
	});
});

describe('pending move failures', () => {
	const runningAsRoot = process.getuid?.() === 0;
	test.skipIf(runningAsRoot)('a pickup folder that cannot be written gives 500 JSON, and the server survives', async () => {
		const server = await startServer();
		const id = '20260101-question-stuck-item';
		writeFileSync(path.join(server.root, 'pending', `${id}.md`), '---\nkind: question\ntitle: Stuck\n---\nBody\n');
		const pickup = path.join(server.root, 'pickup');
		const { chmodSync } = await import('node:fs');
		chmodSync(pickup, 0o555);
		try {
			const res = await fetch(`${server.base}/api/pending/move`, {
				method: 'POST',
				headers: { origin: server.base, 'x-dashboard': '1', 'content-type': 'application/json' },
				body: JSON.stringify({ id }),
			});
			assert.equal(res.status, 500);
			assert.deepEqual(Object.keys(await jsonBody<object>(res)), ['error']);
			assert.ok(existsSync(path.join(server.root, 'pending', `${id}.md`)), 'item stays in pending');
			assert.equal((await fetch(`${server.base}/api/state`)).status, 200);
		} finally {
			chmodSync(pickup, 0o755);
		}
	});
});

describe('startup without optional pieces', () => {
	test('server starts from a copy with no node_modules and no public/dist', async () => {
		const copy = mkdtempSync(path.join(tmpdir(), 'dashboard-copy-'));
		tempDirs.push(copy);
		const target = path.join(copy, 'a', 'b', 'dash');
		mkdirSync(target, { recursive: true });
		// The server finds @agent-planner/core through the tsconfig paths, so the copy needs no installed workspace links.
		const withoutInstallOrBuild = (src: string) => !src.includes(`${path.sep}node_modules`) && !src.includes(`${path.sep}dist`);
		for (const entry of ['tsconfig.base.json', 'apps/server', 'packages/core', 'apps/web/public']) cpSync(path.join(dashboardDir, entry), path.join(target, entry), { recursive: true, filter: withoutInstallOrBuild });
		assert.ok(!existsSync(path.join(target, 'node_modules')) && !existsSync(path.join(target, 'apps', 'server', 'node_modules')));
		assert.ok(!existsSync(path.join(target, 'apps', 'web', 'public', 'dist')));
		const server = await startServer({ serverPath: path.join(target, 'apps/server/server.ts') });
		for (const route of ['/', '/plan/tera']) {
			const page = await fetch(`${server.base}${route}`);
			assert.equal(page.status, 200, route);
			assert.match(await page.text(), /not built yet[\s\S]*bun run build/, `${route}: the page says how to build it`);
		}
		const dist = await fetch(`${server.base}/app.js`);
		assert.equal(dist.status, 500, 'missing build is a clean 500, not a crash');
		assert.equal((await fetch(`${server.base}/api/state`)).status, 200);
	});

	test('a port another process holds: the server says so and exits 1 instead of living on with no port', async () => {
		const holder = createNetServer();
		await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
		const address = holder.address();
		const port = address !== null && typeof address === 'object' ? address.port : 0;
		const root = mkdtempSync(path.join(tmpdir(), 'dashboard-taken-'));
		tempDirs.push(root);
		try {
			const child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
				env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: path.join(root, 'comments.jsonl'), DASHBOARD_DB_PATH: path.join(root, 'test.db'), DASHBOARD_NO_POLL: '1' },
				stdio: ['ignore', 'ignore', 'pipe'],
			});
			children.push(child);
			let stderr = '';
			child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
			const code = await Promise.race([new Promise<number | null>((resolve) => child.on('exit', resolve)), new Promise<'running'>((resolve) => setTimeout(() => resolve('running'), 10_000))]);
			assert.equal(code, 1, `the server should exit 1, got ${String(code)}; stderr: ${stderr}`);
			assert.match(stderr, new RegExp(`cannot listen on 127\\.0\\.0\\.1:${port}`));
		} finally {
			holder.close();
		}
	}, 20_000);
});

describe('the POST guard, on every POST route', () => {
	let server: TestServer;
	beforeAll(async () => {
		server = await startServer();
	});

	test('a missing x-dashboard header and a foreign Origin are refused (403), and a non-JSON content type is refused (415)', async () => {
		const post = (route: string, headers: Record<string, string>) => fetch(`${server.base}${route}`, { method: 'POST', headers, body: '{}' });
		for (const route of POST_ROUTES) {
			assert.equal((await post(route, { origin: server.base, 'content-type': 'application/json' })).status, 403, `${route}: no x-dashboard header`);
			assert.equal((await post(route, { origin: 'http://evil.example', 'x-dashboard': '1', 'content-type': 'application/json' })).status, 403, `${route}: foreign origin`);
			assert.equal((await post(route, { origin: server.base, 'x-dashboard': '1', 'content-type': 'text/plain' })).status, 415, `${route}: wrong content type`);
		}
	});
});
