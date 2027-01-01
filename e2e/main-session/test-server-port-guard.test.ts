// A test's server process must never take the real port 4173: server.ts exits 1 at once on it with a temp data folder (the in-process guard cases are the unit test of the same name).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { DEFAULT_PORT } from '@agent-planner/core/integrations/daemon.ts';

describe('the server process on the real port', () => {
	test('the server process exits at once on port 4173 with a temp data folder', () => {
		const server = path.join(import.meta.dir, '..', '..', 'apps', 'server', 'server.ts');
		const run = spawnSync(process.execPath, [server], { encoding: 'utf8', timeout: 15000, env: { ...process.env, DASHBOARD_PORT: String(DEFAULT_PORT) } });
		assert.equal(run.status, 1);
		assert.match(run.stderr, /real port 4173/);
	});
});
