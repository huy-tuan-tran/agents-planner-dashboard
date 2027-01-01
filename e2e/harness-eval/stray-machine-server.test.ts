// A machine server an attempt left running (plan j-one-port, j-13): its record sits beside the sandbox's list file (machinePaths), and
// stopStrayServers finds it there, checks that its process runs the export's server.ts --machine, and stops it. The server comes from the
// shared startMachineServer helper, with the sandbox's list as its list; the repo stands for the harness export.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import { probeHealth, processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { machinePaths } from '@agent-planner/core/integrations/machine-server.ts';
import { startMachineServer } from '@agent-planner/test-support/machine-server.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import { sandboxPaths } from '../../apps/cli/src/addons/harness-eval/sandbox.ts';
import { stopStrayServers } from '../../apps/cli/src/addons/harness-eval/stray-servers.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'stray-machine-')));
const cleanups: (() => void)[] = [];
afterAll(() => {
	for (const cleanup of cleanups) cleanup();
	rmSync(scratch, { recursive: true, force: true });
});

test("a machine server recorded beside the sandbox's list is found and stopped", async () => {
	const sandbox = sandboxPaths(path.join(scratch, 'sandbox'));
	const server = await startMachineServer({ dashboards: ['shop'], list: sandbox.registry });
	cleanups.push(server.stop);
	const pid = defined(server.process.pid, 'the server pid');
	assert.equal((await probeHealth(server.port)).machine, true);
	writeFileSync(machinePaths({ AGENT_PLANNER_REGISTRY: sandbox.registry }).info, JSON.stringify({ pid, port: server.port, startedBy: 'hook', startedAt: '' }));
	const stopped = await stopStrayServers(sandbox, repo);
	assert.deepEqual(stopped, [{ pid, dataDir: path.dirname(sandbox.registry), stopped: true }]);
	assert.equal(processAlive(pid), false);
	assert.equal((await probeHealth(server.port)).answered, false);
});
