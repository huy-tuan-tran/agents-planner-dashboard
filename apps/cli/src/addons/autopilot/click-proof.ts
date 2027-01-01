// merge.ts --approved asks the dashboard server whether the user pressed Complete on a review card (POST /api/pending/click-proof), instead of reading the owner's
// trace.jsonl: that file is in the data folder, so a session with a shell could append an `item.complete` line of actor `user` and approve its own merge. The server
// answers from memory that only its click route writes, for the card's owner (real folder) and the card's words at the click (a digest), once.
//
// Finding the server is the weak point: a session can write the files and variables that name its port. So this call ignores DASHBOARD_PORT (`clickProofTarget`),
// and before it trusts an answer it checks that the process listening on that port is a dashboard server (`listenerProblem`: lsof, then the process's command line).
// No answer, or a listener that is not one, is "not clicked": the approval fails closed. What a same-user shell can still do is in specs/addons/autopilot.md.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';
import { DEFAULT_PORT, readDaemonInfo } from '@agent-planner/core/integrations/daemon.ts';
import { listedEntryOf, machinePort } from '@agent-planner/core/integrations/machine-server.ts';
import type { ServerTarget } from '../../server-target.ts';

/** The click of `card`: `clicked` (with the lease `token`), or `unknown` with why the server could not say. `changed`: the card's words differ from the click's; `used`: a merge already used it; `inUse`: another merge holds it now. */
export type ClickProof = { clicked: boolean; changed?: boolean; used?: boolean; inUse?: boolean; token?: string; released?: boolean } | { clicked: false; unknown: string };

export interface ProofQuestion {
	page: { plan: string } | { project: string };
	/** The card's owner folder (the one merge.ts read the card from). */
	root: string;
	card: string;
	/** approvalDigest of the card as merge.ts read it. */
	digest: string;
	/** `check` (the default) leases the click and returns a token; `consume` spends it and `release` gives it back, both with the token. */
	action?: 'check' | 'consume' | 'release';
	token?: string;
}

/** The fixed places the click proof looks for the server, so a session's variables never move it. `env` is the tests' seam only: merge-cli never passes one. */
export function clickProofTarget(dataDir: string, env: NodeJS.ProcessEnv = {}): ServerTarget {
	const entry = listedEntryOf(dataDir, env);
	if (entry) return { port: machinePort(env), prefix: `/d/${entry.name}`, header: entry.name };
	return { port: readDaemonInfo(path.join(dataDir, '.runtime'))?.port ?? DEFAULT_PORT, prefix: '', header: '1' };
}

export type RunCommand = (command: string, args: string[]) => { status: number | null; stdout: string };
const runCommand: RunCommand = (command, args) => {
	const result = spawnSync(command, args, { encoding: 'utf8', timeout: 5000 });
	return { status: result.status, stdout: result.stdout ?? '' };
};

/** This install's server script, symlinks followed: the one file a dashboard server of this install runs. */
const serverScript = (): string => realpathSync(path.join(HOME_DIR, 'apps', 'server', 'server.ts'));

/**
 * Why the process listening on `port` is not this install's dashboard server, or null: `lsof` names the listening pid(s) and, for each, argv[1] of its command line
 * (the script `bun` runs; a relative one is resolved against the process's cwd) must resolve to exactly this install's `apps/server/server.ts`. A tripwire against the
 * cheap spoof (a stand-in on a port the session picked), not a proof: a same-user session can run the real server.ts under another data folder, or fake a command line.
 */
export function listenerProblem(port: number, run: RunCommand = runCommand, script: () => string = serverScript): string | null {
	const listing = run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp']);
	if (listing.status !== 0) return `no process listens on port ${port}, or lsof could not look`;
	const pids = listing.stdout.split('\n').flatMap((line) => (/^p\d+$/.test(line) ? [line.slice(1)] : []));
	if (!pids.length) return `no process listens on port ${port}`;
	const notServer = (pid: string) => `the process listening on port ${port} (pid ${pid}) is not this install's dashboard server`;
	let expected: string;
	try {
		expected = script();
	} catch {
		return 'this install has no apps/server/server.ts to compare the listener with';
	}
	for (const pid of pids) {
		const command = run('ps', ['-ww', '-o', 'command=', '-p', pid]);
		const argv = command.stdout.trim().split(/\s+/);
		const script1 = argv[1];
		if (command.status !== 0 || script1 === undefined) return notServer(pid);
		let resolved = script1;
		if (!path.isAbsolute(script1)) {
			const cwd = run('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']).stdout.split('\n').find((line) => line.startsWith('n'));
			if (!cwd) return notServer(pid);
			resolved = path.join(cwd.slice(1), script1);
		}
		try {
			resolved = realpathSync(resolved);
		} catch {
			return notServer(pid);
		}
		if (resolved !== expected) return notServer(pid);
	}
	return null;
}

export function askClickProof(target: ServerTarget, question: ProofQuestion, { timeoutMs = 5000, checkListener = listenerProblem }: { timeoutMs?: number; checkListener?: (port: number) => string | null } = {}): Promise<ClickProof> {
	const payload = JSON.stringify({ ...question.page, id: question.card, root: question.root, digest: question.digest, ...(question.action && { action: question.action }), ...(question.token && { token: question.token }) });
	const host = `127.0.0.1:${target.port}`;
	const down = (why: string): ClickProof => ({ clicked: false, unknown: `the dashboard server could not confirm the user's click (${why}): start it with daemon.ts up and run merge.ts again` });
	const spoofed = checkListener(target.port);
	if (spoofed) return Promise.resolve(down(spoofed));
	return new Promise((resolve) => {
		const req = http.request(
			{ host: '127.0.0.1', port: target.port, path: `${target.prefix}/api/pending/click-proof`, method: 'POST', timeout: timeoutMs, headers: { host, origin: `http://${host}`, 'x-dashboard': target.header, 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } },
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('end', () => {
					try {
						const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { clicked?: unknown; changed?: unknown; used?: unknown; inUse?: unknown; token?: unknown; released?: unknown };
						if (res.statusCode === 200 && (typeof parsed.clicked === 'boolean' || typeof parsed.released === 'boolean')) resolve({ clicked: parsed.clicked === true, ...(parsed.changed === true && { changed: true }), ...(parsed.used === true && { used: true }), ...(parsed.inUse === true && { inUse: true }), ...(typeof parsed.token === 'string' && { token: parsed.token }), ...(typeof parsed.released === 'boolean' && { released: parsed.released }) });
						else resolve(down(`answer ${res.statusCode ?? 0}`));
					} catch {
						resolve(down('no JSON answer'));
					}
				});
			},
		);
		req.on('timeout', () => req.destroy(new Error('timeout')));
		req.on('error', (err: NodeJS.ErrnoException) => resolve(down(err.code === 'ECONNREFUSED' ? 'not running' : err.message)));
		req.end(payload);
	});
}

// `bun click-proof.ts '<json>'`: merge.ts spends (`action: consume`) or gives back (`release`) its lease with it, because its record callback is synchronous. Exit 0 only when
// the server took it, and it says so on stdout.
if (import.meta.main) {
	const input = JSON.parse(process.argv[2] ?? '{}') as { target: ServerTarget; question: ProofQuestion };
	const proof = await askClickProof(input.target, input.question);
	const done = input.question.action === 'release' ? 'released' in proof && proof.released === true : proof.clicked;
	if (!done) console.error('unknown' in proof ? proof.unknown : `the server did not take it (${JSON.stringify(proof)})`);
	process.exit(done ? 0 : 1);
}
