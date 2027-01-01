// The network view's setting and token (packages/core/src/integrations/network-view.ts): off by default, on only for the machine server it was
// turned on for, by its pid and its start nonce both (so a restart is off, also one that reuses the pid), both files 0600 next to the list and
// read only when private and not a symlink, the token kept across an off and replaced by rotate, and an address that is one of this machine's,
// never 0.0.0.0, and private (10/8, 172.16/12, 192.168/16) unless --allow-public.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import type { NetworkInterfaceInfo } from 'node:os';
import { NETWORK_VIEW_DEFAULT_PORT, addressInterface, isPrivateLanAddress, machineAddresses, networkHostProblem, networkViewAddress, networkViewOnFor, networkViewPaths, networkViewUrl, readNetworkToken, readNetworkViewSetting, rotateNetworkToken, setNetworkViewMode, turnNetworkViewOff, turnNetworkViewOn } from '@agent-planner/core/integrations/network-view.ts';

const root = mkdtempSync(path.join(tmpdir(), 'network-view-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let machines = 0;
/** A machine of its own: a list file in a fresh folder. */
const machineEnv = (): NodeJS.ProcessEnv => ({ AGENT_PLANNER_REGISTRY: path.join(root, `m${(machines += 1)}`, 'dashboards.json') });

const nic = (address: string, internal = false): NetworkInterfaceInfo => ({ address, family: 'IPv4', internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null });
const ipv6: NetworkInterfaceInfo = { address: 'fe80::1', family: 'IPv6', internal: false, netmask: 'ffff:ffff:ffff:ffff::', mac: '00:00:00:00:00:00', cidr: null, scopeid: 0 };
const interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = { lo0: [nic('127.0.0.1', true)], en1: [nic('10.0.0.7')], en0: [nic('192.168.1.20'), ipv6], bridge0: [nic('169.254.3.3')] };
/** A machine on a VPN and a public address: utun (CGNAT), en5 (public), en1 (private, the only one). */
const mixed: NodeJS.Dict<NetworkInterfaceInfo[]> = { lo0: [nic('127.0.0.1', true)], en0: [nic('203.0.113.9')], utun3: [nic('100.64.1.2')], en1: [nic('172.20.0.4')] };
const SERVER = { pid: 1111, nonce: 'f'.repeat(32) };
const on = (fields: Partial<{ host: string | null; port: number; allowPublic: boolean }> = {}) => ({ on: true, host: null, port: 4174, mode: 'full' as const, allowPublic: false, serverPid: 1, serverNonce: SERVER.nonce, ...fields });

describe('the network view setting', () => {
	test('off by default, on only for the server pid it names, and a server that starts again finds it off', () => {
		const env = machineEnv();
		assert.deepEqual(readNetworkViewSetting(env), { on: false, host: null, port: NETWORK_VIEW_DEFAULT_PORT, mode: 'full', allowPublic: false, serverPid: null, serverNonce: null });
		const { setting } = turnNetworkViewOn({ host: null, port: 4180, mode: 'full', allowPublic: false, server: SERVER }, env);
		assert.deepEqual(readNetworkViewSetting(env), setting);
		assert.equal(networkViewOnFor(setting, SERVER), true);
		assert.equal(networkViewOnFor(setting, { pid: 2222, nonce: SERVER.nonce }), false, 'a restarted server (another pid) is off');
		assert.equal(networkViewOnFor(setting, null), false);
		assert.equal(turnNetworkViewOff(env), true);
		assert.equal(networkViewOnFor(readNetworkViewSetting(env), SERVER), false);
		assert.equal(turnNetworkViewOff(env), false, 'already off');
	});

	test('a server that reuses the pid but started again (another nonce), or has no nonce, finds it off', () => {
		const env = machineEnv();
		const { setting } = turnNetworkViewOn({ host: null, port: 4180, mode: 'full', allowPublic: false, server: SERVER }, env);
		assert.equal(networkViewOnFor(setting, { pid: SERVER.pid, nonce: 'e'.repeat(32) }), false, 'the same pid, another start');
		assert.equal(networkViewOnFor(setting, { pid: SERVER.pid, nonce: null }), false, 'a server with no nonce');
		writeFileSync(networkViewPaths(env).setting, JSON.stringify({ on: true, port: 4180, serverPid: SERVER.pid, mode: 'full' }), { mode: 0o600 });
		assert.equal(networkViewOnFor(readNetworkViewSetting(env), SERVER), false, 'a setting from before the nonce is off');
		assert.throws(() => turnNetworkViewOn({ host: null, port: 4180, mode: 'full', allowPublic: false, server: { pid: 1, nonce: 'short' } }, env), /nonce/);
	});

	test('full is the default mode, read-only only when asked', () => {
		const env = machineEnv();
		assert.equal(turnNetworkViewOn({ host: null, port: 4180, mode: 'read-only', allowPublic: false, server: { pid: 1, nonce: SERVER.nonce } }, env).setting.mode, 'read-only');
		assert.equal(readNetworkViewSetting(env).mode, 'read-only');
		writeFileSync(networkViewPaths(env).setting, JSON.stringify({ on: true, port: 4180, serverPid: 1, mode: 'anything' }), { mode: 0o600 });
		assert.equal(readNetworkViewSetting(env).mode, 'full');
	});

	test('both files are 0600 beside the list; the token is 32 random bytes, kept across an off and changed by rotate', () => {
		const env = machineEnv();
		const { token } = turnNetworkViewOn({ host: null, port: 4180, mode: 'full', allowPublic: false, server: { pid: 1, nonce: SERVER.nonce } }, env);
		const paths = networkViewPaths(env);
		assert.equal(path.dirname(paths.setting), path.dirname(env.AGENT_PLANNER_REGISTRY ?? ''));
		for (const file of [paths.setting, paths.token]) assert.equal(statSync(file).mode & 0o777, 0o600, file);
		assert.match(token, /^[0-9a-f]{64}$/);
		turnNetworkViewOff(env);
		assert.equal(readNetworkToken(env), token, 'off keeps the token');
		assert.equal(turnNetworkViewOn({ host: null, port: 4180, mode: 'full', allowPublic: false, server: { pid: 2, nonce: SERVER.nonce } }, env).token, token, 'on again: the link the user has still works');
		const rotated = rotateNetworkToken(env);
		assert.notEqual(rotated, token);
		assert.equal(readNetworkToken(env), rotated);
		assert.equal(statSync(paths.token).mode & 0o777, 0o600);
	});

	test('a setting or token that others may read, or a symlink, is not trusted', () => {
		const env = machineEnv();
		const { token } = turnNetworkViewOn({ host: null, port: 4180, mode: 'full', allowPublic: false, server: { pid: 1, nonce: SERVER.nonce } }, env);
		const paths = networkViewPaths(env);
		chmodSync(paths.token, 0o644);
		assert.equal(readNetworkToken(env), null);
		chmodSync(paths.token, 0o600);
		assert.equal(readNetworkToken(env), token);
		chmodSync(paths.setting, 0o640);
		assert.equal(readNetworkViewSetting(env).on, false);
		const elsewhere = path.join(root, 'elsewhere-token');
		writeFileSync(elsewhere, `${'a'.repeat(64)}\n`, { mode: 0o600 });
		rmSync(paths.token);
		symlinkSync(elsewhere, paths.token);
		assert.equal(readNetworkToken(env), null, 'a symlinked token is refused');
	});

	test('a token file of the wrong shape is no token', () => {
		const env = machineEnv();
		turnNetworkViewOn({ host: null, port: 4180, mode: 'full', allowPublic: false, server: { pid: 1, nonce: SERVER.nonce } }, env);
		writeFileSync(networkViewPaths(env).token, 'short\n', { mode: 0o600 });
		assert.equal(readNetworkToken(env), null);
	});

	test('the mode can be switched while on, and not while off', () => {
		const env = machineEnv();
		assert.equal(setNetworkViewMode('read-only', env), null);
		turnNetworkViewOn({ host: null, port: 4180, mode: 'full', allowPublic: false, server: { pid: 7, nonce: SERVER.nonce } }, env);
		assert.deepEqual(setNetworkViewMode('read-only', env), { on: true, host: null, port: 4180, mode: 'read-only', allowPublic: false, serverPid: 7, serverNonce: SERVER.nonce });
		assert.equal(readNetworkViewSetting(env).mode, 'read-only');
	});

	test('a bad port is refused', () => {
		assert.throws(() => turnNetworkViewOn({ host: null, port: 80, mode: 'full', allowPublic: false, server: SERVER }, machineEnv()), /--port must be a port from 1024 to 65535/);
	});
});

describe('the address', () => {
	test("the primary interface first, then the other LAN ones; no link-local, no IPv6", () => {
		assert.deepEqual(machineAddresses(interfaces), { external: ['192.168.1.20', '10.0.0.7'], loopback: ['127.0.0.1'] });
		assert.deepEqual(networkViewAddress(on(), interfaces), { host: '192.168.1.20', port: 4174 });
		assert.deepEqual(networkViewAddress(on({ host: '10.0.0.7', port: 4175 }), interfaces), { host: '10.0.0.7', port: 4175 });
		assert.equal(networkViewAddress({ ...on(), on: false }, interfaces), null);
		assert.equal(networkViewAddress(on(), { lo0: [nic('127.0.0.1', true)] }), null, 'no LAN address');
	});

	test('private means 10/8, 172.16/12 and 192.168/16; public, CGNAT and VPN addresses are not', () => {
		for (const ip of ['10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.254', '192.168.0.1']) assert.equal(isPrivateLanAddress(ip), true, ip);
		for (const ip of ['172.15.0.1', '172.32.0.1', '192.169.0.1', '100.64.0.1', '100.127.0.1', '8.8.8.8', '203.0.113.9', '11.0.0.1', '127.0.0.1']) assert.equal(isPrivateLanAddress(ip), false, ip);
	});

	test('with no host the first private address is bound, even when a public one comes first; only public ones need --allow-public', () => {
		assert.deepEqual(networkViewAddress(on(), mixed), { host: '172.20.0.4', port: 4174 }, 'never en0\'s public address by default');
		const noPrivate = { lo0: [nic('127.0.0.1', true)], en0: [nic('203.0.113.9')], utun3: [nic('100.64.1.2')] };
		assert.equal(networkViewAddress(on(), noPrivate), null);
		assert.deepEqual(networkViewAddress(on({ allowPublic: true }), noPrivate), { host: '203.0.113.9', port: 4174 });
	});

	test('a public, CGNAT or VPN address of this machine is refused without --allow-public, and named with its interface', () => {
		for (const host of ['203.0.113.9', '100.64.1.2']) {
			assert.match(networkHostProblem(host, { interfaces: mixed }) ?? '', /not a private LAN address.*--allow-public/, host);
			assert.equal(networkHostProblem(host, { interfaces: mixed, allowPublic: true }), null, host);
		}
		assert.equal(networkHostProblem('172.20.0.4', { interfaces: mixed }), null);
		assert.equal(addressInterface('100.64.1.2', mixed), 'utun3');
		assert.equal(addressInterface('172.20.0.4', mixed), 'en1');
		assert.equal(addressInterface('127.0.0.1', mixed), 'lo0');
		assert.equal(addressInterface('10.9.9.9', mixed), null);
	});

	test('--host must be one of this machine\'s IPv4 addresses, never 0.0.0.0', () => {
		assert.equal(networkHostProblem('192.168.1.20', { interfaces }), null);
		assert.equal(networkHostProblem('127.0.0.1', { interfaces }), null);
		assert.match(networkHostProblem('0.0.0.0', { interfaces, allowPublic: true }) ?? '', /every interface/);
		assert.match(networkHostProblem('192.168.1.99', { interfaces }) ?? '', /not an address of this machine/);
		assert.match(networkHostProblem('example.com', { interfaces }) ?? '', /IPv4 address/);
		assert.match(networkHostProblem('169.254.3.3', { interfaces }) ?? '', /not an address of this machine/);
	});

	test('the URL carries the token only when given', () => {
		assert.equal(networkViewUrl({ host: '192.168.1.20', port: 4174 }), 'http://192.168.1.20:4174/');
		assert.equal(networkViewUrl({ host: '192.168.1.20', port: 4174 }, 'ab'), 'http://192.168.1.20:4174/?token=ab');
	});
});
