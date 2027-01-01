// The network view (the user's request, 2026-12-03): a second listener of the machine server, on the Mac's LAN address, that serves the
// dashboard to another device holding a secret token, 1:1 with localhost (mode `full`, the default) or its pages and reads only (`read-only`).
// Off by default and on only when the user asks: the setting names the pid and the start nonce of the machine server it was turned on for,
// so a server that starts again (a restart, a crash, also one that gets the same pid) never finds it on, and nothing restores it. This file
// holds the setting and the token, both next to the machine's list of dashboards (so a test's list keeps its own), and the address the
// listener binds: a private LAN address (10/8, 172.16/12, 192.168/16) unless the user allowed a public one. `daemon.ts network` writes them, the
// machine server reads them on its poll; what the listener serves is apps/server/src/addons/network-view/gate.ts. The rules: specs/core/routes-and-security.md,
// "The network view".

import { randomBytes } from 'node:crypto';
import { closeSync, constants as fsConstants, chmodSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import path from 'node:path';
import { dashboardsFile } from '../storage/dashboard-list.ts';
import { readFileCapped } from '../storage/fs-safe.ts';
import { objectFields } from '../storage/json-fields.ts';

/** The network view's own port unless `--port` names another. */
export const NETWORK_VIEW_DEFAULT_PORT = 4174;

/** `full`: every route localhost serves, buttons included (a click there is the user's own); `read-only`: the pages and the read routes only. */
export type NetworkViewMode = 'full' | 'read-only';

/**
 * The setting as stored: off by default; `host` null means the first private LAN address; `allowPublic` lets it bind an address that is not
 * private (`--allow-public`); on only for the machine server whose pid is `serverPid` and whose start nonce is `serverNonce`.
 */
export interface NetworkViewSetting {
	on: boolean;
	host: string | null;
	port: number;
	mode: NetworkViewMode;
	allowPublic: boolean;
	serverPid: number | null;
	serverNonce: string | null;
}

/** A running machine server as its record names it: its pid and the nonce it was started with (machine-server.ts). */
export interface MachineServerIdentity {
	pid: number | null | undefined;
	nonce: string | null | undefined;
}

const OFF: NetworkViewSetting = { on: false, host: null, port: NETWORK_VIEW_DEFAULT_PORT, mode: 'full', allowPublic: false, serverPid: null, serverNonce: null };

/** 16 random bytes, hex: the nonce a machine server is started with. */
export const SERVER_NONCE_RE = /^[0-9a-f]{32}$/;

/**
 * Whether the setting turns the view on for the machine server `server`: its pid and its start nonce both match. Another pid, or the same pid
 * with another nonce (a server started again that the OS gave the old pid), is a server from after the one it was turned on for, so off.
 */
export const networkViewOnFor = (setting: NetworkViewSetting, server: MachineServerIdentity | null): boolean =>
	setting.on && server != null && server.pid != null && setting.serverPid === server.pid && typeof server.nonce === 'string' && SERVER_NONCE_RE.test(server.nonce) && setting.serverNonce === server.nonce;
/** 32 random bytes, hex. */
const TOKEN_RE = /^[0-9a-f]{64}$/;
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** The setting file and the token file, next to the list file. */
export function networkViewPaths(env: NodeJS.ProcessEnv = process.env): { setting: string; token: string } {
	const dir = path.dirname(dashboardsFile(env));
	return { setting: path.join(dir, 'network-view.json'), token: path.join(dir, 'network-view.token') };
}

export const isNetworkPort = (port: number): boolean => Number.isInteger(port) && port >= 1024 && port <= 65535;

/**
 * Reads a private file: a regular file (never a symlink, through the capped no-follow reader) that only its owner can read or write. A file
 * another user or group may read is refused, so a token someone could have copied is never trusted. -> its text, or null.
 */
function readPrivateFile(file: string, maxBytes: number): string | null {
	try {
		if ((lstatSync(file).mode & 0o077) !== 0) return null;
	} catch {
		return null;
	}
	const read = readFileCapped(file, maxBytes);
	return read.status === 'read' ? read.text : null;
}

/** Writes a file with mode 0600 through a fresh temp file (created exclusively, never through a symlink), renamed over the target. */
function writePrivateFile(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
	const fd = openSync(temp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
	try {
		writeSync(fd, text);
	} finally {
		closeSync(fd);
	}
	try {
		chmodSync(temp, 0o600);
		renameSync(temp, file);
	} catch (err) {
		rmSync(temp, { force: true });
		throw err;
	}
}

/** The setting: off when the file is missing, unreadable, not private, or not the stored shape. */
export function readNetworkViewSetting(env: NodeJS.ProcessEnv = process.env): NetworkViewSetting {
	const text = readPrivateFile(networkViewPaths(env).setting, 4096);
	if (text === null) return OFF;
	let fields: Record<string, unknown> | null;
	try {
		fields = objectFields(JSON.parse(text));
	} catch {
		return OFF;
	}
	if (!fields || fields.on !== true) return OFF;
	const host = typeof fields.host === 'string' && IPV4_RE.test(fields.host) ? fields.host : null;
	const port = typeof fields.port === 'number' && isNetworkPort(fields.port) ? fields.port : NETWORK_VIEW_DEFAULT_PORT;
	const serverPid = typeof fields.serverPid === 'number' && Number.isInteger(fields.serverPid) && fields.serverPid > 0 ? fields.serverPid : null;
	const serverNonce = typeof fields.serverNonce === 'string' && SERVER_NONCE_RE.test(fields.serverNonce) ? fields.serverNonce : null;
	// Anything but a stored `read-only` is the default, full; anything but a stored `true` keeps public addresses refused.
	return { on: true, host, port, mode: fields.mode === 'read-only' ? 'read-only' : 'full', allowPublic: fields.allowPublic === true, serverPid, serverNonce };
}

/** The token, or null (missing, not private, or not 64 hex characters). It outlives an off, so the link the user has works when turned on again. */
export function readNetworkToken(env: NodeJS.ProcessEnv = process.env): string | null {
	const text = readPrivateFile(networkViewPaths(env).token, 256)?.trim() ?? '';
	return TOKEN_RE.test(text) ? text : null;
}

/**
 * Whether an IPv4 address is a private LAN address (RFC 1918: 10/8, 172.16/12, 192.168/16): the only kind the view binds by default. A public
 * address, a CGNAT one (100.64/10) or a VPN tunnel's may be reachable from beyond the user's own network, so each needs --allow-public.
 */
export function isPrivateLanAddress(address: string): boolean {
	if (!IPV4_RE.test(address)) return false;
	const [first, second] = address.split('.').map(Number);
	return first === 10 || (first === 172 && second !== undefined && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

/** The machine's own IPv4 addresses, the primary interface (en0) first, then the other external ones, then loopback. */
export function machineAddresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): { external: string[]; loopback: string[] } {
	const external: string[] = [];
	const loopback: string[] = [];
	const names = Object.keys(interfaces).sort((a, b) => Number(b === 'en0') - Number(a === 'en0'));
	for (const name of names) {
		for (const info of interfaces[name] ?? []) {
			if (info.family !== 'IPv4' || !IPV4_RE.test(info.address)) continue;
			// A link-local address (169.254.x.x) is no LAN another device can count on.
			if (info.address.startsWith('169.254.')) continue;
			(info.internal ? loopback : external).push(info.address);
		}
	}
	return { external, loopback };
}

/** The name of the interface (en0, utun3, lo0) that holds `address`, or null when none does. */
export function addressInterface(address: string, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string | null {
	for (const [name, infos] of Object.entries(interfaces)) if ((infos ?? []).some((info) => info.family === 'IPv4' && info.address === address)) return name;
	return null;
}

/**
 * Why `host` cannot be the network view's address, or null when it can: an IPv4 address this machine holds, and a private one unless
 * `allowPublic`. `0.0.0.0` (every interface) is never one. A loopback address is accepted (tests bind there), though no other device reaches it.
 */
export function networkHostProblem(host: string, { allowPublic = false, interfaces = networkInterfaces() }: { allowPublic?: boolean; interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]> } = {}): string | null {
	if (!IPV4_RE.test(host)) return `--host must be an IPv4 address (got ${JSON.stringify(host)})`;
	if (host === '0.0.0.0') return '--host 0.0.0.0 would listen on every interface: name one address of this machine';
	const { external, loopback } = machineAddresses(interfaces);
	if (!external.includes(host) && !loopback.includes(host)) return `--host ${host} is not an address of this machine (its LAN addresses: ${external.join(', ') || 'none'})`;
	if (!allowPublic && external.includes(host) && !isPrivateLanAddress(host)) {
		return `--host ${host} (${addressInterface(host, interfaces) ?? 'unknown interface'}) is not a private LAN address (10/8, 172.16/12, 192.168/16): a public, CGNAT or VPN address may be reachable from beyond your own network; add --allow-public to serve on it anyway`;
	}
	return null;
}

/**
 * The address the listener binds for a setting that is on: its host, or else the first private LAN address (the primary interface first), or
 * else, only with `allowPublic`, the first other one; null when the machine has none it may bind.
 */
export function networkViewAddress(setting: NetworkViewSetting, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): { host: string; port: number } | null {
	if (!setting.on) return null;
	const { external } = machineAddresses(interfaces);
	const host = setting.host ?? external.find(isPrivateLanAddress) ?? (setting.allowPublic ? external[0] : undefined);
	return host ? { host, port: setting.port } : null;
}

/** Writes a new token (0600) in place of the old one. -> the token. */
function writeNewToken(env: NodeJS.ProcessEnv): string {
	const token = randomBytes(32).toString('hex');
	writePrivateFile(networkViewPaths(env).token, `${token}\n`);
	return token;
}

/**
 * Turns the view on for the running machine server `server` (its pid and start nonce), keeping the token there is (the link the user already
 * has) or making the first one. -> the setting and the token.
 */
export function turnNetworkViewOn(options: { host: string | null; port: number; mode: NetworkViewMode; allowPublic: boolean; server: { pid: number; nonce: string } }, env: NodeJS.ProcessEnv = process.env): { setting: NetworkViewSetting; token: string } {
	if (!isNetworkPort(options.port)) throw new Error(`--port must be a port from 1024 to 65535 (got ${options.port})`);
	if (!SERVER_NONCE_RE.test(options.server.nonce)) throw new Error('the machine server has no start nonce (it was started before the network view needed one): restart it with daemon.ts restart');
	// The token first: a server that reads the setting on finds the token with it.
	const token = readNetworkToken(env) ?? writeNewToken(env);
	const setting: NetworkViewSetting = { on: true, host: options.host, port: options.port, mode: options.mode, allowPublic: options.allowPublic, serverPid: options.server.pid, serverNonce: options.server.nonce };
	writePrivateFile(networkViewPaths(env).setting, `${JSON.stringify(setting)}\n`);
	return { setting, token };
}

/** Switches the mode of a view that is on (the server reopens its listener in the new mode). -> the setting, or null when it is off. */
export function setNetworkViewMode(mode: NetworkViewMode, env: NodeJS.ProcessEnv = process.env): NetworkViewSetting | null {
	const current = readNetworkViewSetting(env);
	if (!current.on) return null;
	const setting: NetworkViewSetting = { ...current, mode };
	writePrivateFile(networkViewPaths(env).setting, `${JSON.stringify(setting)}\n`);
	return setting;
}

/** A new token: every browser holding the old one is logged out, and the old link stops working. -> the token. */
export function rotateNetworkToken(env: NodeJS.ProcessEnv = process.env): string {
	return writeNewToken(env);
}

/** Turns the view off. The token stays (rotate makes a new one). -> whether it was on before. */
export function turnNetworkViewOff(env: NodeJS.ProcessEnv = process.env): boolean {
	const wasOn = readNetworkViewSetting(env).on;
	writePrivateFile(networkViewPaths(env).setting, `${JSON.stringify(OFF)}\n`);
	return wasOn;
}

/** The address as a URL, with the token for the first visit when one is given. */
export const networkViewUrl = (address: { host: string; port: number }, token?: string): string => `http://${address.host}:${address.port}/${token ? `?token=${token}` : ''}`;
