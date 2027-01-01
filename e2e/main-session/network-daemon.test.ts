// daemon.ts and the machine server's network view (apps/cli/daemon.ts; specs/core/routes-and-security.md, "The network view"): start --network turns
// it on once the server runs and prints the warning and the link; status shows its address and mode; network mode switches it; rotate makes a
// new link and logs the old one out; a restart comes back off and says so with the command to turn it on again; on again keeps the link; off
// and stop close it; a bad host or port, and a missing trace id, are refused.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { readMachineInfo } from '@agent-planner/core/integrations/machine-server.ts';
import { addDashboard } from '@agent-planner/core/storage/dashboard-list.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { captured } from '@agent-planner/test-support/values.ts';
import { NETWORK_COOKIE } from '../../apps/server/src/addons/network-view/gate.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'network-daemon-'));
const machinePort = await freePort();
const netPort = await freePort();
const env: NodeJS.ProcessEnv = { ...process.env, AGENT_PLANNER_REGISTRY: path.join(tmp, 'list', 'dashboards.json'), AGENT_PLANNER_SERVER_PORT: String(machinePort), DASHBOARD_NO_POLL: '1', CLAUDE_CODE_SESSION_ID: 'network-daemon-session' };
const dataDir = path.join(tmp, 'shop', '.agents', 'dashboard');
mkdirSync(path.join(dataDir, 'plans'), { recursive: true });
addDashboard({ projectDir: path.join(tmp, 'shop'), port: 4173, name: 'shop' }, env);

afterAll(() => {
	const pid = readMachineInfo(env)?.pid;
	if (pid && processAlive(pid)) process.kill(pid, 'SIGTERM');
	rmSync(tmp, { recursive: true, force: true });
});

const daemon = (...args: string[]) => spawnSync(process.execPath, [path.join(repo, 'apps', 'cli', 'daemon.ts'), ...args], { encoding: 'utf8', env: { ...env, AGENT_PLANNER_DATA: dataDir, DASHBOARD_PLANS_BASE: dataDir, DASHBOARD_HOOK_STATE_DIR: path.join(dataDir, '.runtime') } });
/** The CLI probes the machine server with 1.5 s timeouts, which a busy machine can miss: run it again until it answers as the case expects (a command that changes nothing the second time, or only rotates again). */
const daemonUntil = async (args: string[], answered: (result: ReturnType<typeof daemon>) => boolean, label: string) => {
	let last = daemon(...args);
	for (let attempt = 0; attempt < 10 && !answered(last); attempt += 1) last = daemon(...args);
	assert.ok(answered(last), `${label}: ${last.stdout}${last.stderr}`);
	return last;
};
type Status = { running: boolean; network: { on: boolean; url: string | null; mode: string | null; problem: string | null } };
const status = () => parseJson<Status>(daemon('status').stdout);
const statusUntil = (expected: (network: Status['network']) => boolean, label: string) => waitFor(() => expected(status().network), label, { attempts: 40, delayMs: 250 });
const netOrigin = `http://127.0.0.1:${netPort}`;
const linkOf = (stdout: string) => captured(new RegExp(`(${netOrigin}/\\?token=[0-9a-f]{64})`), stdout, 1);
const tokenOf = (link: string) => link.slice(link.indexOf('token=') + 'token='.length);
const healthWith = async (token: string) => (await fetch(`${netOrigin}/api/health`, { headers: { cookie: `${NETWORK_COOKIE}=${token}` } })).status;
const ON = ['--network', '--host', '127.0.0.1', '--port', String(netPort), '--trace', 'new'];

describe('daemon.ts network', () => {
	let token = '';

	test('start --network: the warning, the link, and status shows the address and the full mode', async () => {
		const started = daemon('start', ...ON);
		assert.equal(started.status, 0, started.stderr);
		assert.match(started.stdout, /warning: plain HTTP, so use it on a trusted network only; anyone with this link controls your Claude sessions/);
		assert.match(started.stdout, /network view on \(full\): /);
		assert.match(started.stdout, new RegExp(`binds 127\\.0\\.0\\.1:${netPort} on interface lo\\d* \\(loopback: no other device reaches it\\)`), 'it names the interface and the address it binds');
		assert.match(readMachineInfo(env)?.nonce ?? '', /^[0-9a-f]{32}$/, 'server.json carries the start nonce');
		token = tokenOf(linkOf(started.stdout));
		await statusUntil((network) => network.on, 'status shows it on');
		assert.deepEqual(status().network, { on: true, url: `${netOrigin}/`, mode: 'full', problem: null });
		assert.equal(await healthWith(token), 200);
		assert.ok(!daemon('status').stdout.includes(token), 'status never prints the token');
	});

	test('network mode read-only: the server reopens it read-only; a write is refused there', async () => {
		const switched = daemon('network', 'mode', 'read-only', '--trace', 'new');
		assert.equal(switched.status, 0, switched.stderr);
		await waitFor(() => status().network.mode === 'read-only' && status().network.on, 'read-only');
		const write = await fetch(`${netOrigin}/d/shop/api/comments`, { method: 'POST', headers: { cookie: `${NETWORK_COOKIE}=${token}`, origin: netOrigin, 'x-dashboard': 'shop', 'content-type': 'application/json' }, body: '{}' });
		assert.equal(write.status, 403);
		assert.equal(daemon('network', 'mode', 'sideways', '--trace', 'new').status, 2);
	});

	test('network url prints the link; rotate makes a new one and the old cookie is refused', async () => {
		const url = await daemonUntil(['network', 'url'], (result) => result.stdout.includes('?token='), 'network url prints the link');
		assert.equal(linkOf(url.stdout), `${netOrigin}/?token=${token}`);
		const rotated = await daemonUntil(['network', 'rotate', '--trace', 'new'], (result) => result.status === 0, 'rotate');
		const fresh = tokenOf(linkOf(rotated.stdout));
		assert.notEqual(fresh, token);
		await waitFor(async () => (await healthWith(token)) === 401, 'the old cookie refused');
		assert.equal(await healthWith(fresh), 200);
		token = fresh;
	});

	test('a restart comes back with it off and says how to turn it on again', async () => {
		const restarted = daemon('restart');
		assert.equal(restarted.status, 0, restarted.stderr);
		assert.match(restarted.stdout, /the network view is off now \(a server start never restores it\): turn it back on with daemon\.ts network on --trace new/);
		assert.equal(status().network.on, false);
		await assert.rejects(fetch(`${netOrigin}/api/health`));
	});

	test('network on again keeps the link the user has; off closes it', async () => {
		const on = await daemonUntil(['network', 'on', '--read-only', '--host', '127.0.0.1', '--port', String(netPort), '--trace', 'new'], (result) => result.status === 0, 'network on again');
		assert.equal(tokenOf(linkOf(on.stdout)), token);
		await statusUntil((network) => network.mode === 'read-only', 'read-only again');
		const off = daemon('network', 'off', '--trace', 'new');
		assert.equal(off.status, 0, off.stderr);
		assert.match(off.stdout, /network view off/);
		await waitFor(() => !status().network.on, 'off');
		assert.match(daemon('network', 'url').stdout, /the network view is off/);
	});

	test('stop while it is on says it is off now', () => {
		assert.equal(daemon('network', 'on', '--host', '127.0.0.1', '--port', String(netPort), '--trace', 'new').status, 0);
		const stopped = daemon('stop', '--force');
		assert.equal(stopped.status, 0, stopped.stderr);
		assert.match(stopped.stdout, /stopped the machine server\nthe network view is off now/);
	});

	test('refused: 0.0.0.0, an address not of this machine, the machine port, no running server, no trace id', () => {
		assert.equal(daemon('start').status, 0);
		const everywhere = daemon('network', 'on', '--host', '0.0.0.0', '--trace', 'new');
		assert.equal(everywhere.status, 1);
		assert.match(everywhere.stderr, /every interface/);
		assert.match(daemon('network', 'on', '--host', '203.0.113.9', '--trace', 'new').stderr, /not an address of this machine/);
		assert.match(daemon('network', 'on', '--host', '127.0.0.1', '--port', String(machinePort), '--trace', 'new').stderr, /the machine server's own port/);
		assert.equal(daemon('network', 'on', '--host', '127.0.0.1').status, 2, 'a trace id is required');
		assert.equal(daemon('stop', '--force').status, 0);
		assert.match(daemon('network', 'on', '--host', '127.0.0.1', '--port', String(netPort), '--trace', 'new').stderr, /the machine server is not running/);
	});
});
