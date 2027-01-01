// The engine of the Brainstorm workspace's two download commands (the user, 2026-12-10: "i think it can download thinks to it workspace to research", "just dont push things
// out of its workspace": data only comes IN; apps/cli/src/brainstorm-workspace/downloads.ts, specs/addons/chat-engine.md, "The Brainstorm workspace"):
//   - downloadFile: one https GET, no body, no cookie, no credential, one fixed User-Agent; every hop (the first URL and each redirect) passes downloadUrlProblem, and the host is
//     resolved here, every address must be public, and the connection goes to that address (so a name that resolves to the LAN or the dashboard is refused, and a rebinding
//     between the check and the connect cannot happen); a size cap and a time limit stop it, and a partial file is deleted.
//   - cloneRepo: a shallow, single-branch `git clone` of a public repo over https with no credential at all (no helper, no prompt, no global config, an empty HOME), no redirect
//     followed, no hook or submodule, and afterwards no remote: the clone cannot fetch or push, whatever the session does in it.
// Both run in the workspace command (outside Claude Code's sandbox and the workspace's Seatbelt profile, which has no network): they are the only network this session has but
// WebSearch and WebFetch, and they only read.

import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { DOWNLOAD_LIMITS, DOWNLOAD_USER_AGENT, downloadUrlProblem, privateAddress } from '../domain/brainstorm-download.ts';
import { errorMessage } from '../storage/fs-safe.ts';

export class DownloadRefusal extends Error {}

/** One answer of the server: the status, its Location, and the body as a stream of chunks. */
export interface Hop {
	status: number;
	location?: string;
	contentLength?: number;
	body: AsyncIterable<Uint8Array>;
	abort(): void;
}
export type HopFn = (url: URL, address: string, signal: AbortSignal) => Promise<Hop>;
export type ResolveFn = (host: string) => Promise<string[]>;

/** The request a fetch sends, as data (a test reads it): GET, the one fixed User-Agent, no body, no cookie, no connection reuse, the TLS name of the URL's own host. */
export function hopRequestOptions(url: URL, address: string): https.RequestOptions {
	return { method: 'GET', hostname: address, servername: url.hostname, port: url.port || 443, path: `${url.pathname}${url.search}`, headers: { Host: url.host, 'User-Agent': DOWNLOAD_USER_AGENT, Accept: '*/*', 'Accept-Encoding': 'identity' }, agent: false };
}

export const resolveHost: ResolveFn = async (host) => (await lookup(host, { all: true })).map((entry) => entry.address);

/** Every address of a host, all public, or the refusal. */
export async function publicAddresses(host: string, resolve: ResolveFn = resolveHost): Promise<string[]> {
	let found: string[];
	try {
		found = await resolve(host);
	} catch {
		throw new DownloadRefusal(`the host "${host}" does not resolve`);
	}
	if (found.length === 0) throw new DownloadRefusal(`the host "${host}" does not resolve`);
	const bad = found.find(privateAddress);
	if (bad) throw new DownloadRefusal(`the host "${host}" resolves to ${bad}, a loopback, private or link-local address (no reaching the dashboard or the LAN)`);
	return found;
}

const defaultHop: HopFn = (url, address, signal) =>
	new Promise((resolve, reject) => {
		const request = https.request(hopRequestOptions(url, address), (response) => {
			const length = Number(response.headers['content-length']);
			resolve({ status: response.statusCode ?? 0, location: response.headers.location, ...(Number.isFinite(length) && { contentLength: length }), body: response, abort: () => response.destroy() });
		});
		request.on('error', reject);
		signal.addEventListener('abort', () => request.destroy(new Error('time limit')), { once: true });
		request.end();
	});

export interface DownloadOptions {
	maxBytes?: number;
	seconds?: number;
	hop?: HopFn;
	resolve?: ResolveFn;
}

/**
 * Downloads one https URL to `dest` (created exclusively: it must not exist, and a link there is never followed). Returns the bytes written. Throws DownloadRefusal with the
 * reason: a URL or redirect the guard refuses, a status but 200, a body over the cap, the time limit; the partial file is removed.
 */
export async function downloadFile(urlText: string, dest: string, options: DownloadOptions = {}): Promise<{ bytes: number; finalUrl: string }> {
	const max = options.maxBytes ?? DOWNLOAD_LIMITS.fileBytes;
	const hop = options.hop ?? defaultHop;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), (options.seconds ?? DOWNLOAD_LIMITS.fetchSeconds) * 1000);
	try {
		let url: URL;
		try {
			url = new URL(urlText);
		} catch {
			throw new DownloadRefusal('the URL is not a valid absolute URL');
		}
		for (let followed = 0; followed <= DOWNLOAD_LIMITS.redirectsMax; followed++) {
			const problem = downloadUrlProblem(url.href);
			if (problem) throw new DownloadRefusal(followed === 0 ? problem : `a redirect to ${url.host} is refused: ${problem}`);
			const addresses = await publicAddresses(url.hostname, options.resolve);
			let answer: Hop;
			try {
				answer = await hop(url, addresses[0] ?? '', controller.signal);
			} catch (error) {
				throw new DownloadRefusal(controller.signal.aborted ? 'the download hit its time limit' : `the request failed: ${errorMessage(error)}`);
			}
			if ([301, 302, 303, 307, 308].includes(answer.status)) {
				answer.abort();
				if (!answer.location) throw new DownloadRefusal(`a redirect (${answer.status}) with no Location`);
				try {
					url = new URL(answer.location, url);
				} catch {
					throw new DownloadRefusal('a redirect to a URL that does not parse');
				}
				continue;
			}
			if (answer.status !== 200) {
				answer.abort();
				throw new DownloadRefusal(`the server answered ${answer.status}`);
			}
			if (answer.contentLength !== undefined && answer.contentLength > max) {
				answer.abort();
				throw new DownloadRefusal(`the file is ${answer.contentLength} bytes, over the ${max}-byte limit`);
			}
			const fd = openSync(dest, 'wx', 0o644);
			let total = 0;
			try {
				for await (const chunk of answer.body) {
					total += chunk.length;
					if (total > max) throw new DownloadRefusal(`the file is over the ${max}-byte limit: stopped, nothing kept`);
					writeSync(fd, chunk);
				}
				if (controller.signal.aborted) throw new DownloadRefusal('the download hit its time limit');
			} catch (error) {
				answer.abort();
				closeSync(fd);
				unlinkSync(dest);
				throw error instanceof DownloadRefusal ? error : new DownloadRefusal(controller.signal.aborted ? 'the download hit its time limit' : `the download failed: ${errorMessage(error)}`);
			}
			closeSync(fd);
			return { bytes: total, finalUrl: url.href };
		}
		throw new DownloadRefusal(`more than ${DOWNLOAD_LIMITS.redirectsMax} redirects`);
	} finally {
		clearTimeout(timer);
	}
}

/** The git arguments of a clone: https only, no credential helper, no redirect, no hook, no template, no submodule, no tag, one commit of one branch. */
export function cloneArguments(url: string, dest: string, pin?: { host: string; address: string }): string[] {
	return [...(pin ? ['-c', `http.curloptResolve=${pin.host}:443:${pin.address}`] : []), '-c', 'credential.helper=', '-c', 'core.askPass=', '-c', 'http.followRedirects=false', '-c', 'http.cookieFile=', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'clone', '--depth', '1', '--single-branch', '--no-tags', '--no-recurse-submodules', '--template=', '--', url, dest];
}

/** The environment of the clone's git: nothing of the session's or the user's (no HOME config, no askpass, no prompt, no system config, no proxy, no ssh). */
export function cloneEnvironment(home: string, searchPath: string): Record<string, string> {
	return { PATH: searchPath, HOME: home, LANG: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/usr/bin/false', SSH_ASKPASS: '/usr/bin/false', GCM_INTERACTIVE: 'never' };
}

/** Leaves a clone no way out: its remote removed and every protocol disallowed in its own config, so a later fetch or push in it fails. Throws DownloadRefusal. */
export function lockDownClone(dest: string, git: string, env: Record<string, string>): void {
	for (const args of [['-C', dest, 'remote', 'remove', 'origin'], ['-C', dest, 'config', '--local', 'protocol.allow', 'never']]) {
		const done = spawnSync(git, args, { env, encoding: 'utf8' });
		if (done.status !== 0) throw new DownloadRefusal(`the clone's remote could not be removed: ${done.stderr.trim().slice(0, 200)}`);
	}
}

export interface CloneOptions {
	maxBytes?: number;
	seconds?: number;
	gitPath?: string;
	searchPath?: string;
	resolve?: ResolveFn;
	/** The bytes the folder holds so far (the workspace's own counter). */
	sizeOf: (folder: string) => number | null;
}

/**
 * A shallow clone of a public https repo into `dest` (which must not exist). The folder is watched while git runs and the process group is killed at the cap or the time limit; on
 * any failure the folder is removed. On success the remote is removed and every protocol is disallowed in the clone's own config, so no fetch or push can leave it. Returns the bytes.
 */
export async function cloneRepo(urlText: string, dest: string, options: CloneOptions): Promise<{ bytes: number }> {
	const problem = downloadUrlProblem(urlText);
	if (problem) throw new DownloadRefusal(problem);
	const host = new URL(urlText).hostname;
	const addresses = await publicAddresses(host, options.resolve);
	// git connects to the address checked here (curl's resolve list), so the name cannot point somewhere else when git looks it up.
	// An IPv4 address is preferred; an IPv6 one is bracketed as curl's resolve list needs. No checked address refuses, so git never resolves the name itself.
	const ipv4 = addresses.find((address) => !address.includes(':'));
	const chosen = ipv4 ?? addresses[0];
	if (!chosen) throw new DownloadRefusal(`${host} has no checked public address to connect to`);
	const pin = { host, address: ipv4 ? chosen : `[${chosen}]` };
	const max = options.maxBytes ?? DOWNLOAD_LIMITS.cloneBytes;
	const git = options.gitPath ?? '/usr/bin/git';
	const searchPath = options.searchPath ?? '/usr/bin:/bin';
	const home = mkdtempSync(path.join(os.tmpdir(), 'brainstorm-clone-home-'));
	const env = cloneEnvironment(home, searchPath);
	const cleanup = () => rmSync(dest, { recursive: true, force: true });
	try {
		const reason = await new Promise<string | null>((resolve) => {
			const child = spawn(git, cloneArguments(urlText, dest, pin), { env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
			let stderr = '';
			child.stderr.on('data', (chunk: Buffer) => {
				if (stderr.length < 2000) stderr += chunk.toString('utf8');
			});
			let killed: string | null = null;
			const kill = (why: string) => {
				killed = why;
				try {
					if (child.pid) process.kill(-child.pid, 'SIGKILL');
				} catch {
					// gone
				}
			};
			const timer = setTimeout(() => kill('the clone hit its time limit'), (options.seconds ?? DOWNLOAD_LIMITS.cloneSeconds) * 1000);
			const watch = setInterval(() => {
				const size = options.sizeOf(dest);
				// A size that cannot be read counts as over the cap (once the folder exists), never as under it.
				if (size === null ? existsSync(dest) : size > max) kill(`the clone is over the ${max}-byte limit: stopped, nothing kept`);
			}, 400);
			child.on('error', (error) => {
				clearTimeout(timer);
				clearInterval(watch);
				resolve(`git could not start: ${error.message}`);
			});
			child.on('close', (code) => {
				clearTimeout(timer);
				clearInterval(watch);
				resolve(killed ?? (code === 0 ? null : `git clone failed (${stderr.replace(/\s+/g, ' ').trim().slice(0, 300) || `exit ${code}`}); a private repo, one that needs a login, or a redirect fails here by design`));
			});
		});
		if (reason) throw new DownloadRefusal(reason);
		const size = options.sizeOf(dest);
		if (size === null || size > max) throw new DownloadRefusal(size === null ? 'the clone size cannot be added up, so it counts as over the limit: nothing kept' : `the clone is over the ${max}-byte limit: nothing kept`);
		// Data only comes in: no remote, and no protocol at all for any later fetch or push in this clone.
		lockDownClone(dest, git, env);
		return { bytes: size };
	} catch (error) {
		cleanup();
		throw error;
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}
