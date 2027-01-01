// The Brainstorm workspace's downloads (the user, 2026-12-10: "i think it can download thinks to it workspace to research", "just dont push things out of its workspace"):
// data only comes IN. The URL and host guard, the redirect check, the size cap, a GET with nothing but a fixed User-Agent, a clone with no credential and no remote, and
// `run` with no outbound connection.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { DOWNLOAD_LIMITS, DOWNLOAD_USER_AGENT, cloneName, downloadName, downloadUrlProblem, privateAddress } from '../../src/domain/brainstorm-download.ts';
import { DownloadRefusal, cloneArguments, cloneEnvironment, cloneRepo, downloadFile, hopRequestOptions, lockDownClone, publicAddresses, type Hop, type HopFn } from '../../src/integrations/brainstorm-download.ts';
import { seatbeltProfile } from '../../src/integrations/brainstorm-sandbox.ts';

const base = mkdtempSync(path.join(os.tmpdir(), 'brainstorm-download-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const publicHost = async () => ['93.184.216.34'];
const answer = (status: number, parts: Uint8Array[] = [], extra: Partial<Hop> = {}): Hop => ({ status, body: (async function* () { yield* parts; })(), abort() {}, ...extra });
const refusal = (promise: Promise<unknown>, pattern: RegExp) => assert.rejects(promise, (error: Error) => error instanceof DownloadRefusal && pattern.test(error.message));

describe('the URL guard of fetch and clone-url', () => {
	test('https only, and no loopback, private, link-local or .local host', () => {
		for (const url of ['http://example.com/a', 'file:///etc/passwd', 'git://example.com/x.git', 'ssh://git@example.com/x.git', 'https://localhost/x', 'https://127.0.0.1:48100/', 'https://10.1.2.3/x', 'https://192.168.0.9/x', 'https://169.254.169.254/x', 'https://[::1]/x', 'https://printer.local/x', 'https://user:pw@example.com/x', 'https://example.com:8443/x', 'https://192.168.1.1.sslip.io/x', 'https://127.0.0.1.nip.io/', 'https://foo.localtest.me/', `https://${'a'.repeat(31)}.example.com/`, 'https://6d79207365637265746b6579.example.com/', 'https://a.b.c.d.e.example.com/', `https://example.com/${'p'.repeat(257)}`, `https://example.com/?q=${'a'.repeat(600)}`]) {
			assert.notEqual(downloadUrlProblem(url), null, url);
		}
		assert.equal(downloadUrlProblem('https://github.com/oven-sh/bun.git'), null);
		assert.equal(downloadUrlProblem('https://example.com/file.zip?v=2'), null);
	});
	test('resolved addresses are checked too: a public name that points at the LAN is refused', async () => {
		for (const address of ['127.0.0.1', '10.0.0.1', '172.16.5.5', '192.168.1.1', '169.254.1.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0.0.0.0', '64:ff9b::7f00:1', '64:ff9b::a00:1', '2002:7f00:1::', '2002:c0a8:101::', '::127.0.0.1', '::a00:1']) assert.equal(privateAddress(address), true, address);
		assert.equal(privateAddress('93.184.216.34'), false);
		assert.equal(privateAddress('2606:2800:220:1:248:1893:25c8:1946'), false);
		await refusal(publicAddresses('rebind.example.com', async () => ['93.184.216.34', '10.0.0.7']), /10\.0\.0\.7/);
	});
	test('names from a URL are plain', () => {
		assert.equal(downloadName(new URL('https://example.com/a/b/report%20v1.pdf?x=1')), 'report_v1.pdf');
		assert.equal(downloadName(new URL('https://example.com/')), 'download');
		assert.equal(cloneName(new URL('https://github.com/o/repo.git')), 'repo');
	});
});

describe('fetch is a GET that only brings data in', () => {
	test('the request is GET with the fixed User-Agent and no body, cookie or login, to the checked address', () => {
		const options = hopRequestOptions(new URL('https://example.com/a/b?x=1'), '93.184.216.34');
		assert.equal(options.method, 'GET');
		assert.equal(options.hostname, '93.184.216.34');
		assert.equal(options.servername, 'example.com');
		assert.equal(options.path, '/a/b?x=1');
		assert.deepEqual(Object.keys(options.headers ?? {}).sort(), ['Accept', 'Accept-Encoding', 'Host', 'User-Agent']);
		assert.equal((options.headers as Record<string, string>)['User-Agent'], DOWNLOAD_USER_AGENT);
		assert.equal(options.agent, false);
		// downloadFile takes a URL and a destination: it has no way to pass a method, a body or a header.
	});
	test('a successful download writes the file and a second one to the same name is refused', async () => {
		const dest = path.join(base, 'ok.txt');
		const hop: HopFn = async () => answer(200, [Buffer.from('hello '), Buffer.from('world')]);
		assert.deepEqual(await downloadFile('https://example.com/ok.txt', dest, { hop, resolve: publicHost }), { bytes: 11, finalUrl: 'https://example.com/ok.txt' });
		assert.equal(readFileSync(dest, 'utf8'), 'hello world');
		await assert.rejects(downloadFile('https://example.com/ok.txt', dest, { hop, resolve: publicHost }));
	});
	test('a redirect to a loopback, private or http host is refused, and the next hop is never made', async () => {
		for (const location of ['http://127.0.0.1:48100/api', 'https://10.0.0.5/x', 'https://printer.local/x', 'http://example.com/plain', 'file:///etc/passwd']) {
			const hops: string[] = [];
			const hop: HopFn = async (url) => {
				hops.push(url.href);
				return answer(302, [], { location });
			};
			await refusal(downloadFile('https://example.com/start', path.join(base, 'redirect.bin'), { hop, resolve: publicHost }), /redirect/);
			assert.deepEqual(hops, ['https://example.com/start'], location);
			assert.equal(existsSync(path.join(base, 'redirect.bin')), false);
		}
	});
	test('a redirect to a public name that resolves to the LAN is refused; a redirect to a public https host is followed', async () => {
		const resolve = async (host: string) => (host === 'inner.example.net' ? ['192.168.1.20'] : ['93.184.216.34']);
		const hop: HopFn = async (url) => (url.hostname === 'example.com' ? answer(301, [], { location: 'https://inner.example.net/x' }) : answer(200, [Buffer.from('x')]));
		await refusal(downloadFile('https://example.com/a', path.join(base, 'lan.bin'), { hop, resolve }), /192\.168\.1\.20/);
		const moved: HopFn = async (url) => (url.pathname === '/a' ? answer(301, [], { location: '/moved' }) : answer(200, [Buffer.from('moved')]));
		assert.equal((await downloadFile('https://example.com/a', path.join(base, 'moved.bin'), { hop: moved, resolve: publicHost })).bytes, 5);
	});
	test('too many redirects stop', async () => {
		await refusal(downloadFile('https://example.com/loop', path.join(base, 'loop.bin'), { hop: async () => answer(302, [], { location: '/loop' }), resolve: publicHost }), /redirects/);
	});
	test('the size cap stops a body over it and removes the file; a Content-Length over it is refused before a byte is read', async () => {
		const dest = path.join(base, 'big.bin');
		const chunks = [Buffer.alloc(600), Buffer.alloc(600), Buffer.alloc(600)];
		await refusal(downloadFile('https://example.com/big', dest, { maxBytes: 1000, hop: async () => answer(200, chunks), resolve: publicHost }), /over the 1000-byte limit/);
		assert.equal(existsSync(dest), false, 'no partial file is kept');
		await refusal(downloadFile('https://example.com/big2', path.join(base, 'big2.bin'), { maxBytes: 1000, hop: async () => answer(200, [], { contentLength: 5000 }), resolve: publicHost }), /5000 bytes/);
		assert.ok(DOWNLOAD_LIMITS.fileBytes === 50 * 1024 * 1024);
	});
	test('a status but 200 is refused', async () => {
		await refusal(downloadFile('https://example.com/x', path.join(base, 'x.bin'), { hop: async () => answer(404), resolve: publicHost }), /404/);
	});
});

describe('clone-url brings a repo in and leaves it no way out', () => {
	const git = '/usr/bin/git';
	test('the git arguments and environment carry no credential, no redirect, no hook, no remote protocol but https', () => {
		const args = cloneArguments('https://github.com/o/r.git', '/w/r').join(' ');
		for (const wanted of ['credential.helper=', 'http.followRedirects=false', 'protocol.allow=never', 'protocol.https.allow=always', 'core.hooksPath=/dev/null', '--depth 1', '--no-recurse-submodules', '--template=', '-- https://github.com/o/r.git /w/r']) assert.ok(args.includes(wanted), wanted);
		const env = cloneEnvironment('/empty-home', '/usr/bin');
		assert.equal(env.GIT_TERMINAL_PROMPT, '0');
		assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
		assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
		assert.equal(env.HOME, '/empty-home');
		assert.deepEqual(Object.keys(env).filter((name) => /TOKEN|KEY|PASS(?!WORD$)|AUTH|SSH_AUTH|GH_|GITHUB/.test(name) && !['GIT_ASKPASS', 'SSH_ASKPASS'].includes(name)), []);
	});
	test('a guard-refused URL starts no git', async () => {
		let asked = 0;
		for (const url of ['http://github.com/o/r.git', 'https://127.0.0.1/o/r.git', 'https://nas.local/o/r.git', 'ssh://git@github.com/o/r.git']) {
			await refusal(cloneRepo(url, path.join(base, 'never'), { sizeOf: () => { asked++; return 0; }, resolve: publicHost }), /./);
		}
		await refusal(cloneRepo('https://rebind.example.com/o/r.git', path.join(base, 'never'), { sizeOf: () => 0, resolve: async () => ['127.0.0.1'] }), /127\.0\.0\.1/);
		assert.equal(asked, 0);
		assert.equal(existsSync(path.join(base, 'never')), false);
	});
	test('a clone over the size cap is stopped and removed', async () => {
		const fake = path.join(base, 'fake-git.sh');
		writeFileSync(fake, '#!/bin/sh\nfor last; do :; done\nmkdir -p "$last"\nhead -c 3000000 /dev/zero > "$last/blob"\nsleep 30\n');
		chmodSync(fake, 0o755);
		const dest = path.join(base, 'huge');
		const started = Date.now();
		await refusal(cloneRepo('https://github.com/o/huge.git', dest, { maxBytes: 1_000_000, gitPath: fake, resolve: publicHost, sizeOf: (folder) => (existsSync(path.join(folder, 'blob')) ? readFileSync(path.join(folder, 'blob')).length : 0) }), /over the 1000000-byte limit/);
		assert.ok(Date.now() - started < 15_000, 'killed at the cap, not at the end of its sleep');
		assert.equal(existsSync(dest), false);
	});
	test('a failing git (a private repo asks for a login) fails with no prompt and no folder left', async () => {
		const fake = path.join(base, 'failing-git.sh');
		writeFileSync(fake, '#!/bin/sh\nfor last; do :; done\nmkdir -p "$last"\necho "fatal: could not read Username: terminal prompts disabled" >&2\nexit 128\n');
		chmodSync(fake, 0o755);
		await refusal(cloneRepo('https://github.com/o/private.git', path.join(base, 'private'), { gitPath: fake, resolve: publicHost, sizeOf: () => 0 }), /terminal prompts disabled/);
		assert.equal(existsSync(path.join(base, 'private')), false);
	});
	test('after the clone there is no remote and a push (or a fetch) in it fails', () => {
		const origin = path.join(base, 'origin.git');
		const work = path.join(base, 'seed');
		const env = { ...cloneEnvironment(path.join(base, 'home'), '/usr/bin:/bin'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
		mkdirSync(path.join(base, 'home'), { recursive: true });
		const run = (args: string[], cwd?: string) => spawnSync(git, args, { env, cwd, encoding: 'utf8' });
		assert.equal(run(['init', '--bare', '-b', 'main', origin]).status, 0);
		assert.equal(run(['clone', origin, work]).status, 0);
		writeFileSync(path.join(work, 'a.txt'), 'a');
		assert.equal(run(['-C', work, 'add', '.']).status, 0);
		assert.equal(run(['-C', work, 'commit', '-m', 'one']).status, 0);
		assert.equal(run(['-C', work, 'push', 'origin', 'HEAD:main']).status, 0);
		const clone = path.join(base, 'clone');
		assert.equal(run(['clone', '--depth', '1', `file://${origin}`, clone]).status, 0);
		assert.equal(run(['-C', clone, 'remote']).stdout.trim(), 'origin');
		lockDownClone(clone, git, env);
		assert.equal(run(['-C', clone, 'remote']).stdout.trim(), '', 'no remote is left');
		writeFileSync(path.join(clone, 'b.txt'), 'b');
		assert.equal(run(['-C', clone, 'add', '.']).status, 0);
		assert.equal(run(['-C', clone, 'commit', '-m', 'two']).status, 0);
		const push = run(['-C', clone, 'push']);
		assert.notEqual(push.status, 0, 'git push fails');
		// Even a remote the session adds again cannot be reached: every protocol is disallowed in the clone's own config.
		run(['-C', clone, 'remote', 'add', 'back', `file://${origin}`]);
		const forced = run(['-C', clone, 'push', 'back', 'HEAD:main']);
		assert.notEqual(forced.status, 0, 'git push to a re-added remote fails');
		assert.match(forced.stderr, /not allowed|protocol/i);
		assert.equal(run(['-C', origin, 'log', '--format=%s', 'main']).stdout.trim(), 'one', 'nothing reached the origin');
	});
});

/** Runs a program without blocking the loop (the test's own server must answer meanwhile). */
const exec = (file: string, args: string[]) => new Promise<{ status: number; stdout: string }>((resolve) => execFile(file, args, { encoding: 'utf8' }, (error, stdout) => resolve({ status: error ? ((error as { code?: number }).code ?? 1) : 0, stdout })));

describe('run has no network: an outbound connection is refused by the profile', () => {
	test.skipIf(process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'))('curl to a loopback port outside the band fails under the run profile and works without it', async () => {
		const server = http.createServer((_request, response) => response.end('reached'));
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const port = (server.address() as { port: number }).port;
		try {
			const url = `http://127.0.0.1:${port}/`;
			const open = await exec('/usr/bin/curl', ['-s', '-m', '5', url]);
			assert.equal(open.stdout, 'reached', 'the server answers without the profile');
			const profile = seatbeltProfile({ workspace: base, home: os.homedir(), readAllow: [], ports: [48200, 48201], dataDir: base, kind: 'run' });
			const fenced = await exec('/usr/bin/sandbox-exec', ['-p', profile, '/usr/bin/curl', '-s', '-m', '5', url]);
			assert.notEqual(fenced.stdout, 'reached');
			assert.notEqual(fenced.status, 0);
			const outside = await exec('/usr/bin/sandbox-exec', ['-p', profile, '/usr/bin/curl', '-s', '-m', '5', 'https://93.184.216.34/']);
			assert.notEqual(outside.status, 0, 'no outbound connection to a public address either');
		} finally {
			server.close();
		}
	});
});

describe('clone-url pins the checked address and fails closed on its size', () => {
	test('git is told to connect to the address that was checked, not to look the name up again', async () => {
		const record = path.join(base, 'git-args.txt');
		const fake = path.join(base, 'recording-git.sh');
		writeFileSync(fake, `#!/bin/sh\necho "$@" >> '${record}'\nfor last; do :; done\ncase "$*" in *clone*) mkdir -p "$last";; esac\nexit 0\n`);
		chmodSync(fake, 0o755);
		await cloneRepo('https://github.com/o/pinned.git', path.join(base, 'pinned'), { gitPath: fake, resolve: async () => ['2606:50c0:8000::154', '140.82.112.4'], sizeOf: () => 10 });
		const first = readFileSync(record, 'utf8').split('\n')[0] ?? '';
		assert.ok(first.includes('-c http.curloptResolve=github.com:443:140.82.112.4 '), first);
		assert.ok(cloneArguments('https://github.com/o/r.git', '/w/r', { host: 'github.com', address: '1.2.3.4' }).includes('http.curloptResolve=github.com:443:1.2.3.4'));
	});
	test('an IPv6-only host is pinned in brackets, as curl needs, so git never resolves the name itself', async () => {
		const record = path.join(base, 'git-args-v6.txt');
		const fake = path.join(base, 'recording-git-v6.sh');
		writeFileSync(fake, `#!/bin/sh\necho "$@" >> '${record}'\nfor last; do :; done\ncase "$*" in *clone*) mkdir -p "$last";; esac\nexit 0\n`);
		chmodSync(fake, 0o755);
		await cloneRepo('https://github.com/o/pinned6.git', path.join(base, 'pinned6'), { gitPath: fake, resolve: async () => ['2606:50c0:8000::154'], sizeOf: () => 10 });
		const first = readFileSync(record, 'utf8').split('\n')[0] ?? '';
		assert.ok(first.includes('-c http.curloptResolve=github.com:443:[2606:50c0:8000::154] '), first);
	});
	test('a resolver that returns no address refuses with a DownloadRefusal and spawns no git (so git never resolves the name itself)', async () => {
		const record = path.join(base, 'git-no-address.txt');
		const fake = path.join(base, 'no-address-git.sh');
		writeFileSync(fake, `#!/bin/sh\necho "$@" >> '${record}'\nexit 0\n`);
		chmodSync(fake, 0o755);
		const dest = path.join(base, 'no-address');
		await refusal(cloneRepo('https://github.com/o/nowhere.git', dest, { gitPath: fake, resolve: async () => [], sizeOf: () => 0 }), /does not resolve/);
		await refusal(cloneRepo('https://github.com/o/nowhere.git', dest, { gitPath: fake, resolve: async () => { throw new Error('ENOTFOUND'); }, sizeOf: () => 0 }), /does not resolve/);
		assert.equal(existsSync(record), false, 'git was never started');
		assert.equal(existsSync(dest), false, 'nothing was created');
	});
	test('a size that cannot be read counts as over the cap: the clone is killed and removed', async () => {
		const fake = path.join(base, 'unreadable-git.sh');
		writeFileSync(fake, '#!/bin/sh\nfor last; do :; done\nmkdir -p "$last"\nsleep 30\n');
		chmodSync(fake, 0o755);
		const dest = path.join(base, 'unreadable');
		const started = Date.now();
		await refusal(cloneRepo('https://github.com/o/unreadable.git', dest, { gitPath: fake, resolve: publicHost, sizeOf: (folder) => (existsSync(folder) ? null : 0) }), /over the .*limit/);
		assert.ok(Date.now() - started < 15_000);
		assert.equal(existsSync(dest), false);
		const done = path.join(base, 'unreadable-final');
		const quick = path.join(base, 'quick-git.sh');
		writeFileSync(quick, '#!/bin/sh\nfor last; do :; done\ncase "$*" in *clone*) mkdir -p "$last";; esac\nexit 0\n');
		chmodSync(quick, 0o755);
		await refusal(cloneRepo('https://github.com/o/final.git', done, { gitPath: quick, resolve: publicHost, sizeOf: () => null }), /cannot be added up/);
		assert.equal(existsSync(done), false);
	});
});
