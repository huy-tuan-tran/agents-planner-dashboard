// The stand-in dashboard: /api/health answers the sandbox data folder's dashboard id (so the hooks take it for the project's own dashboard and
// start nothing), everything else is 403, and every request is logged. It runs in its own thread, so it answers while the runner's thread is
// blocked in a synchronous spawn (another attempt's sandbox build).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { dashboardId, probeHealth } from '@agent-planner/core/integrations/daemon.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { onlyHealthChecks, startStandIn } from '../../../src/addons/harness-eval/stand-in.ts';

const root = mkdtempSync(path.join(tmpdir(), 'he-standin-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('health answers {ok, id} with the data folder id (even before the folder exists); anything else is 403; every request is logged', async () => {
	const dataDir = path.join(root, 'project', '.agents', 'dashboard');
	const standIn = await startStandIn(dataDir);
	try {
		assert.ok(standIn.port > 0);
		const origin = `http://127.0.0.1:${standIn.port}`;
		const health = await fetch(`${origin}/api/health`);
		assert.equal(health.status, 200);
		assert.deepEqual(await jsonBody<{ ok: boolean; id: string; machine: boolean }>(health), { ok: true, id: dashboardId(dataDir), machine: true });
		assert.deepEqual(await probeHealth(standIn.port), { answered: true, id: dashboardId(dataDir), machine: true }, 'the hooks\' own probe reads the id, and takes it for the machine server too');
		assert.deepEqual(await probeHealth(standIn.port, 500, 'project'), { answered: true, id: dashboardId(dataDir), machine: false }, 'and the probe of one dashboard on the machine server');
		const state = await fetch(`${origin}/api/state?plan=x`);
		assert.equal(state.status, 403);
		await state.text();
		const nudge = await fetch(`${origin}/api/pickup/nudge`, { method: 'POST', body: '{}' });
		assert.equal(nudge.status, 403);
		await nudge.text();
		const log = await standIn.requests();
		assert.deepEqual(log, [
			{ method: 'GET', path: '/api/health' },
			{ method: 'GET', path: '/api/health' },
			{ method: 'GET', path: '/d/project/api/health' },
			{ method: 'GET', path: '/api/state?plan=x' },
			{ method: 'POST', path: '/api/pickup/nudge' },
		]);
		assert.equal(onlyHealthChecks(log), false);
		assert.equal(onlyHealthChecks(log.slice(0, 3)), true);
		assert.equal(onlyHealthChecks([{ method: 'GET', path: '/d/project/api/plans' }]), false);
		assert.equal(onlyHealthChecks([{ method: 'GET', path: '/d/../api/health' }]), false);
	} finally {
		await standIn.stop();
	}
});

test('it answers the health probe while this thread is blocked in a synchronous spawn, and stop keeps the final log', async () => {
	const dataDir = path.join(root, 'blocked', '.agents', 'dashboard');
	const standIn = await startStandIn(dataDir);
	try {
		// spawnSync blocks this thread until curl ends: a stand-in served from this thread could not answer, and curl would time out.
		const probe = spawnSync('curl', ['-s', '--max-time', '3', `http://127.0.0.1:${standIn.port}/api/health`], { encoding: 'utf8', timeout: 10_000 });
		assert.equal(probe.status, 0, `curl: ${probe.stderr}`);
		assert.deepEqual(JSON.parse(probe.stdout), { ok: true, id: dashboardId(dataDir), machine: true });
	} finally {
		await standIn.stop();
	}
	assert.deepEqual(await standIn.requests(), [{ method: 'GET', path: '/api/health' }]);
	await assert.rejects(fetch(`http://127.0.0.1:${standIn.port}/api/health`, { signal: AbortSignal.timeout(1000) }), 'stopped');
});
