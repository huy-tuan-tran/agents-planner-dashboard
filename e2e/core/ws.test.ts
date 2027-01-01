import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import { parseJson } from '@agent-planner/test-support/json.ts';

const serverPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/server/server.ts');
const port = await freePort();
const base = `127.0.0.1:${port}`;
const watchRoot = mkdtempSync(path.join(tmpdir(), 'dashboard-ws-watch-'));
const dataRoot = mkdtempSync(path.join(tmpdir(), 'dashboard-ws-data-'));
let child: ChildProcess | undefined;

beforeAll(async () => {
	mkdirSync(path.join(watchRoot, 'src'));
	child = spawn(process.execPath, [serverPath], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_WATCH_ROOT: watchRoot, DASHBOARD_ROOT: dataRoot, DASHBOARD_DB_PATH: path.join(dataRoot, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(dataRoot, 'c.jsonl') },
		stdio: 'ignore',
	});
	await waitForServer(`http://${base}`);
});

afterAll(() => {
	child?.kill();
	rmSync(watchRoot, { recursive: true, force: true });
	rmSync(dataRoot, { recursive: true, force: true });
});

// A frame as this test reads it: a snapshot carries the plan payload, an activity frame its entries.
type Frame = { type: string; payload?: { tasks?: unknown }; entries?: { path?: string }[] };

// Resolves with the HTTP status the handshake was refused with.
const refused = (url: string, headers: Record<string, string>) =>
	new Promise<number | undefined>((resolve, reject) => {
		const ws = new WebSocket(url, { headers });
		ws.on('unexpected-response', (_req, res) => {
			resolve(res.statusCode);
			ws.terminate();
		});
		ws.on('open', () => {
			ws.terminate();
			reject(new Error('handshake should have been refused'));
		});
		ws.on('error', () => {});
	});

test('handshake guards: missing/foreign Origin, wrong path and foreign Host are refused', async () => {
	assert.equal(await refused(`ws://${base}/ws`, {}), 403);
	assert.equal(await refused(`ws://${base}/ws`, { origin: 'http://evil.example' }), 403);
	assert.equal(await refused(`ws://${base}/other`, { origin: `http://${base}` }), 404);
	assert.equal(await refused(`ws://${base}/ws`, { origin: 'http://evil.example', host: 'evil.example' }), 404);
});

test('good handshake: snapshot first, ping->pong, junk ignored, activity pushed live', async () => {
	const messages: string[] = [];
	const ws = new WebSocket(`ws://${base}/ws`, { headers: { origin: `http://${base}` } });
	ws.on('message', (data) => messages.push(data.toString()));
	await new Promise((resolve, reject) => {
		ws.on('open', resolve);
		ws.on('error', reject);
	});
	const waitFor = async (predicate: (message: string) => boolean, label: string) => {
		for (let attempt = 0; attempt < 40; attempt += 1) {
			const hit = messages.find(predicate);
			if (hit) return hit;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw new Error(`timed out waiting for ${label}`);
	};
	const first = parseJson<Frame>(await waitFor((m) => m.startsWith('{'), 'snapshot'));
	assert.equal(first.type, 'snapshot');
	assert.ok(Array.isArray(first.payload?.tasks));

	ws.send('rm -rf /');
	ws.send(JSON.stringify({ doc: 'x', text: 'y' }));
	ws.send('ping');
	await waitFor((m) => m === 'pong', 'pong');

	writeFileSync(path.join(watchRoot, 'src', 'ws-live.ts'), 'export {}');
	const activity = parseJson<Frame>(await waitFor((m) => m.includes('"type":"activity"') && m.includes('ws-live.ts'), 'activity'));
	assert.equal(activity.entries?.[0]?.path, 'src/ws-live.ts');
	ws.close();
});

test('oversize frames close the socket (256-byte cap)', async () => {
	const ws = new WebSocket(`ws://${base}/ws`, { headers: { origin: `http://${base}` } });
	await new Promise((resolve) => ws.on('open', resolve));
	const closed = new Promise((resolve) => ws.on('close', (code) => resolve(code)));
	ws.send('x'.repeat(1000));
	assert.equal(await closed, 1009);
});
