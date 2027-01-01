// A comment made before traces existed has no trace. Filing it into a review item (the start-up backfill, or the comment batch an edit
// rewrites) still files the item, but appends no trace event: a trace.jsonl line without a trace is one every reader drops.
// Runs the real server on a temp plan whose comments.jsonl holds one such comment.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { TRACE_FILE } from '@agent-planner/core/domain/trace.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';
import type { StatePayload } from '../../apps/server/src/types.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-legacy-trace-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('a comment made before traces existed', async () => {
	const root = mkdtempSync(path.join(tmp, 'root-'));
	const commentsPath = path.join(root, 'comments.jsonl');
	writeFileSync(commentsPath, `${JSON.stringify({ type: 'comment', id: 'c_legacy1', doc: 'notes.md', block: 0, quote: '', text: 'an old note', at: '2025-01-01T00:00:00Z' })}\n`);
	const port = await freePort();
	const origin = `http://127.0.0.1:${port}`;
	let child: ChildProcess | undefined;

	/** Every trace.jsonl line of the plan that carries no trace (the file may not exist at all). */
	const linesWithoutTrace = () => {
		const file = path.join(root, TRACE_FILE);
		if (!existsSync(file)) return [];
		return readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() && !line.includes('"trace":'));
	};
	const batches = async () => (await jsonBody<StatePayload>(await fetch(`${origin}/api/state`))).pending.filter((item) => item.kind === 'comments');

	beforeAll(async () => {
		child = spawn(process.execPath, [path.join(dashboardDir, 'apps/server/server.ts')], {
			env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_ROOT: root, DASHBOARD_COMMENTS_PATH: commentsPath, DASHBOARD_DB_PATH: path.join(root, 'dashboard.db'), DASHBOARD_PLANS_BASE: mkdtempSync(path.join(tmp, 'base-')), DASHBOARD_HOOK_STATE_DIR: mkdtempSync(path.join(tmp, 'hooks-')), DASHBOARD_DAEMON_TICK_MS: '200' },
			stdio: 'ignore',
		});
		await waitForServer(origin);
	});
	afterAll(() => child?.kill());

	test('the start-up backfill files it into a review item and writes no trace line without a trace', async () => {
		await waitFor(async () => ((await batches()).length === 1 ? true : null), 'the backfilled comment batch');
		assert.deepEqual(linesWithoutTrace(), []);
	});

	test('editing it rewrites its comment batch and writes no trace line without a trace', async () => {
		const edited = await fetch(`${origin}/api/comments/edit`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: JSON.stringify({ id: 'c_legacy1', text: 'an old note, edited' }) });
		assert.equal(edited.status, 200);
		assert.deepEqual(linesWithoutTrace(), []);
	});
});
