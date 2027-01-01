import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';
import type { ActivityEntry, FileActivity } from '../../apps/server/src/types.ts';

// A file change as the feed sends it.
type FileEntry = ActivityEntry & FileActivity;
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const serverPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/server/server.ts');
const port = await freePort();
const watchRoot = mkdtempSync(path.join(tmpdir(), 'dashboard-watch-'));
const dataRoot = mkdtempSync(path.join(tmpdir(), 'dashboard-data-'));
let child: ChildProcess | undefined;

beforeAll(async () => {
	mkdirSync(path.join(watchRoot, 'src'));
	child = spawn(process.execPath, [serverPath], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_WATCH_ROOT: watchRoot, DASHBOARD_ROOT: dataRoot, DASHBOARD_DB_PATH: path.join(dataRoot, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(dataRoot, 'c.jsonl') },
		stdio: 'ignore',
	});
	await waitForServer(`http://127.0.0.1:${port}`);
});

afterAll(() => {
	child?.kill();
	rmSync(watchRoot, { recursive: true, force: true });
	rmSync(dataRoot, { recursive: true, force: true });
});

test('a file change in the watched tree arrives over SSE as an activity event, ignored paths do not', async () => {
	const received = await new Promise<FileEntry[]>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('no activity event within 3s')), 3000);
		const req = get(`http://127.0.0.1:${port}/events`, (res) => {
			let buffer = '';
			let triggered = false;
			res.on('data', (chunk) => {
				buffer += chunk;
				if (!triggered) {
					triggered = true;
					mkdirSync(path.join(watchRoot, 'node_modules'), { recursive: true });
					writeFileSync(path.join(watchRoot, 'node_modules', 'ignored.js'), 'x');
					writeFileSync(path.join(watchRoot, 'src', 'live.ts'), 'export {}');
				}
				const match = /event: activity\ndata: (.*)\n\n/.exec(buffer);
				if (match) {
					clearTimeout(timer);
					req.destroy();
					resolve(parseJson<FileEntry[]>(defined(match[1], 'the event data')));
				}
			});
		});
		req.on('error', () => {});
	});
	assert.equal(received[0]?.path, 'src/live.ts');
	assert.equal(received[0]?.kind, 'changed');
});
