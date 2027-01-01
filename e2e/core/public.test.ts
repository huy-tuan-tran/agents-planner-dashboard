// The front end is one app Vite builds to fixed file names, served from an explicit map: both page shells load only that app, and the
// app is a single file, so there is nothing the map could miss. The checks on the files themselves are in apps/web/test/core/public.test.ts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { ChildProcess } from 'node:child_process';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-public-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
let child: ChildProcess | undefined;

beforeAll(async () => {
	for (const dir of ['root/pending', 'root/pickup', 'root/done', 'hk', 'base']) mkdirSync(path.join(tmp, dir), { recursive: true });
	child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], { env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: path.join(tmp, 'root'), DASHBOARD_DB_PATH: path.join(tmp, 't.db'), DASHBOARD_COMMENTS_PATH: path.join(tmp, 'c.jsonl'), DASHBOARD_PLANS_BASE: path.join(tmp, 'base'), DASHBOARD_HOOK_STATE_DIR: path.join(tmp, 'hk') }, stdio: 'ignore' });
	await waitForServer(origin);
});
afterAll(() => child?.kill());
test('the page is one built app: both shells load only /app.js and /app.css, and the app imports no other file', async () => {
	for (const route of ['/', '/plan/tera']) {
		const html = await (await fetch(`${origin}${route}`)).text();
		const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]);
		assert.deepEqual(scripts, ['/app.js'], `${route} loads only the built app`);
		assert.match(html, /<link rel="stylesheet" href="\/app\.css"/, route);
	}
	const app = await fetch(`${origin}/app.js`);
	assert.equal(app.status, 200);
	assert.match(app.headers.get('content-type') ?? '', /javascript/);
	// Parsed, not matched as text: a bundled library's comment can read like an import (KaTeX's says `from "extension"`).
	const appText = await app.text();
	assert.deepEqual(new Bun.Transpiler({ loader: 'js' }).scanImports(appText), [], 'a single file: no import the server map would have to serve');
	// The scan lists a dynamic import only when its path is a literal.
	assert.doesNotMatch(appText, /\bimport\s*\(/, 'a single file: no dynamic import');
	const styles = await fetch(`${origin}/app.css`);
	assert.equal(styles.status, 200);
	assert.match(styles.headers.get('content-type') ?? '', /text\/css/);
});
