// A test's server must never take the real port 4173: the guard refuses it before a start and in the server's own process (daemon.ts, testServerOnRealPort).
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'bun:test';
import { DEFAULT_PORT, ensureRunning, testServerOnRealPort } from '@agent-planner/core/integrations/daemon.ts';
import { ensureMachineServer } from '@agent-planner/core/integrations/machine-server.ts';

const tempData = path.join(tmpdir(), 'planner-test-data-guard');

describe('testServerOnRealPort', () => {
	test('refuses the default port for a data folder under the temp folder', () => {
		assert.match(testServerOnRealPort(DEFAULT_PORT, { AGENT_PLANNER_DATA: tempData }) ?? '', /real port 4173/);
	});

	test('allows another port, a data folder outside the temp folder, and no data folder', () => {
		assert.equal(testServerOnRealPort(48123, { AGENT_PLANNER_DATA: tempData }), null);
		assert.equal(testServerOnRealPort(DEFAULT_PORT, { AGENT_PLANNER_DATA: '/Users/someone/dashboard-data' }), null);
		assert.equal(testServerOnRealPort(DEFAULT_PORT, {}), null);
	});

	test('the test run itself is covered: its data folder is under the temp folder', () => {
		assert.ok(testServerOnRealPort(DEFAULT_PORT), 'setup.ts must give every test a temp data folder');
	});

	test('ensureRunning and ensureMachineServer throw before starting anything', async () => {
		const env = { ...process.env, DASHBOARD_PORT: String(DEFAULT_PORT), AGENT_PLANNER_SERVER_PORT: String(DEFAULT_PORT) };
		await assert.rejects(ensureRunning({ stateDir: path.join(tempData, '.runtime'), port: DEFAULT_PORT, env }), /real port 4173/);
		await assert.rejects(ensureMachineServer({ env }), /real port 4173/);
	});
});
