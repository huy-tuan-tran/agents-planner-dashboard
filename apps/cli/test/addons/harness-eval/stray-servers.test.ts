// stray-servers.ts: which data folders an attempt's sandbox has, which command lines count as the export's own server, and that a pid a
// daemon.json names is never stopped unless it runs that server. Stopping a real server is in e2e/harness-eval/run-stray-server.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { sandboxPaths } from '../../../src/addons/harness-eval/sandbox.ts';
import { runsExportServer, sandboxDataFolders, stopStrayServers } from '../../../src/addons/harness-eval/stray-servers.ts';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'stray-servers-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const exportDir = path.join(scratch, 'cache', 'harness', 'abc123');
const twoRepos = { repos: [{ name: 'workspace', home: true, files: 'files/workspace' }, { name: 'fe', home: false, files: 'files/fe' }], cwd: 'fe', init: 'project' as const, project: 'demo' };

function writeDaemonInfo(dataDir: string, pid: number): void {
	mkdirSync(path.join(dataDir, '.runtime'), { recursive: true });
	writeFileSync(path.join(dataDir, '.runtime', 'daemon.json'), JSON.stringify({ pid, port: 1, startedBy: 'hook' }));
}

describe('sandboxDataFolders', () => {
	test('a 1.2 sandbox has the project data folder only', () => {
		const sandbox = sandboxPaths(path.join(scratch, 'one'));
		assert.deepEqual(sandboxDataFolders(sandbox), [path.join(scratch, 'one', 'project', '.agents', 'dashboard')]);
	});

	test('a 1.3 sandbox has the home data folder and each repo\'s own, once each', () => {
		const root = path.join(scratch, 'two');
		const folders = sandboxDataFolders(sandboxPaths(root, twoRepos));
		assert.deepEqual(folders, [path.join(root, 'repos', 'workspace', '.agents', 'dashboard'), path.join(root, 'repos', 'fe', '.agents', 'dashboard')]);
	});
});

describe('runsExportServer', () => {
	const script = path.join(exportDir, 'apps', 'server', 'server.ts');

	test('bun running the export\'s server.ts counts, and so does its machine server', () => {
		assert.ok(runsExportServer(`/opt/bun/bin/bun ${script}\n`, exportDir));
		assert.ok(runsExportServer(`/opt/bun/bin/bun ${script} --machine`, exportDir));
	});

	test('another checkout\'s server, a longer path and an argument after it do not count', () => {
		assert.ok(!runsExportServer('/opt/bun/bin/bun /Users/me/agent-planner-dashboard/apps/server/server.ts', exportDir));
		assert.ok(!runsExportServer(`/opt/bun/bin/bun ${script}.bak`, exportDir));
		assert.ok(!runsExportServer(`/opt/bun/bin/bun ${script} --other`, exportDir));
		assert.ok(!runsExportServer('', exportDir));
	});
});

describe('stopStrayServers', () => {
	test('a pid that runs something else is left alone, however the daemon.json or the machine record names it', async () => {
		const sandbox = sandboxPaths(path.join(scratch, 'decoy'), twoRepos);
		writeDaemonInfo(sandbox.dataDir, process.pid);
		mkdirSync(path.dirname(sandbox.registry), { recursive: true });
		writeFileSync(path.join(path.dirname(sandbox.registry), 'server.json'), JSON.stringify({ pid: process.pid, port: 1, startedBy: 'hook' }));
		assert.deepEqual(await stopStrayServers(sandbox, exportDir), []);
		assert.ok(processAlive(process.pid));
	});

	test('a daemon.json reached through a symlink out of the sandbox is not read', async () => {
		const sandbox = sandboxPaths(path.join(scratch, 'linked'), twoRepos);
		const outside = path.join(scratch, 'elsewhere', '.runtime');
		writeDaemonInfo(path.dirname(outside), process.pid);
		mkdirSync(sandbox.dataDir, { recursive: true });
		symlinkSync(outside, path.join(sandbox.dataDir, '.runtime'));
		assert.deepEqual(await stopStrayServers(sandbox, exportDir), []);
	});

	test('no record, a dead pid or a record that is not JSON finds nothing', async () => {
		const sandbox = sandboxPaths(path.join(scratch, 'empty'), twoRepos);
		assert.deepEqual(await stopStrayServers(sandbox, exportDir), []);
		writeDaemonInfo(sandbox.dataDir, 2 ** 22 + 12345);
		mkdirSync(path.join(sandbox.repos?.paths.fe ?? '', '.agents', 'dashboard', '.runtime'), { recursive: true });
		writeFileSync(path.join(sandbox.repos?.paths.fe ?? '', '.agents', 'dashboard', '.runtime', 'daemon.json'), 'not json');
		assert.deepEqual(await stopStrayServers(sandbox, exportDir), []);
	});
});
