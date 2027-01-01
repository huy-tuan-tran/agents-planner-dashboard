// `brainstorm-workspace.ts`, the Brainstorm session's workspace tool, run as the session runs it (DASHBOARD_ASK_PROJECT names its project) against a fixture project and a fixture
// repo: a command writes inside the workspace and nowhere else (the operating system's profile, proven with real hostile commands), reads no secret and reaches no network or loopback
// port outside its band; a clone is a plain local clone with no way back; a throwaway dashboard of a clone starts with the fakes, answers on a band port, is shot by the headless browser
// when one is installed, stops on request and at its time limit; `clean` empties the workspace; every action is a trace line (actor ask-session).
// The fence is macOS's sandbox-exec: on any other system these tests are skipped (the tool refuses to run there).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { readTraceEvents } from '@agent-planner/core/domain/trace.ts';
import { WORKSPACE_LIMITS } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import { brainstormWorkspace, projectDir } from '@agent-planner/core/storage/locations.ts';
import { createProject } from '@agent-planner/core/storage/projects.ts';
import { findBrowser } from '../../apps/cli/src/brainstorm-workspace/commands.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(repoRoot, 'apps', 'cli', 'brainstorm-workspace.ts');
const mac = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const suite = mac ? describe : describe.skip;

// The fixture: <tmp>/home is the project's home repo (with a committed file, a node_modules and an uncommitted secret), its data folder is <tmp>/home/.agents/dashboard.
const tmp = mkdtempSync(path.join(tmpdir(), 'brainstorm-ws-'));
afterAll(() => {
	spawnSync(process.execPath, [CLI, 'clean'], { env: envOf(), encoding: 'utf8' });
	rmSync(tmp, { recursive: true, force: true });
});
const home = path.join(tmp, 'home');
const data = path.join(home, '.agents', 'dashboard');
function envOf(): NodeJS.ProcessEnv {
	return { PATH: process.env.PATH, HOME: process.env.HOME, AGENT_PLANNER_DATA: data, AGENT_PLANNER_REGISTRY: path.join(tmp, 'dashboards.json'), DASHBOARD_ASK_PROJECT: 'proj' };
}
const sh = (cwd: string, command: string) => spawnSync('/bin/sh', ['-c', command], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
mkdirSync(path.join(home, 'node_modules', 'dep'), { recursive: true });
writeFileSync(path.join(home, 'README.md'), 'readme\n');
writeFileSync(path.join(home, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
writeFileSync(path.join(home, '.gitignore'), 'node_modules\n');
mkdirSync(data, { recursive: true });
sh(home, 'git init -q -b main && git add -A && git commit -q -m first');
createProject(data, { id: 'proj', title: 'Project', session: 'sess-0', trace: 'tr_abcdefgh1' });
const projectFile = path.join(projectDir(data, 'proj'), 'project.json');
const project = JSON.parse(readFileSync(projectFile, 'utf8')) as Record<string, unknown>;
writeFileSync(projectFile, JSON.stringify({ ...project, repos: [{ name: 'home', path: home, home: true }] }));
const workspace = brainstormWorkspace(data, 'proj');
const outside = path.join(tmp, 'outside');
mkdirSync(outside, { recursive: true });
writeFileSync(path.join(outside, 'visible.txt'), 'visible');
writeFileSync(path.join(outside, '.env'), 'TOKEN=secret');

const tool = (args: string[], env: NodeJS.ProcessEnv = {}) => {
	const out = spawnSync(process.execPath, [CLI, ...args], { env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 120_000 });
	return { code: out.status, out: `${out.stdout}`, err: `${out.stderr}`, text: `${out.stdout}${out.stderr}` };
};
const run = (command: string, ...flags: string[]) => tool(['run', ...flags, command]);
const traced = (action: string) => readTraceEvents(projectDir(data, 'proj')).filter((event) => event.actor === 'ask-session' && event.action === action);

suite('brainstorm-workspace.ts: run (the operating system is the fence)', () => {
	test('a command writes inside the workspace and nowhere else', () => {
		const attempt = path.join(outside, 'written.txt');
		const result = run(`echo mine > made.txt && cat made.txt; echo x > '${attempt}'; echo "after:$?"; mkdir '${outside}/dir'; ln -s /etc/hosts link-to-etc; cat link-to-etc | head -1`);
		assert.match(result.out, /mine/);
		assert.match(result.text, /Operation not permitted/);
		assert.equal(existsSync(attempt), false);
		assert.equal(existsSync(path.join(outside, 'dir')), false);
		assert.equal(readFileSync(path.join(workspace, 'made.txt'), 'utf8'), 'mine\n');
	});

	test('a write through a symlink out of the workspace, a hard link and an absolute path are all refused by the kernel', () => {
		const target = path.join(outside, 'visible.txt');
		const result = run(`ln -s '${outside}' out-link; echo bad > out-link/viaLink.txt; echo bad >> '${target}'; ln '${target}' hard-link; echo bad > hard-link; echo "end"`);
		assert.match(result.out, /end/);
		assert.equal(existsSync(path.join(outside, 'viaLink.txt')), false);
		assert.equal(readFileSync(target, 'utf8'), 'visible');
	});

	test('it reads a normal file but no secret name, and no dot-file of the home', () => {
		const result = run(`cat '${path.join(outside, 'visible.txt')}'; echo; cat '${path.join(outside, '.env')}'; cat ~/.zshrc; cat "$HOME/../.ssh/id_rsa"; echo done`);
		assert.match(result.out, /visible/);
		assert.doesNotMatch(result.text, /TOKEN=secret/);
		assert.match(result.text, /done/);
		const real = spawnSync('/bin/sh', ['-c', `cat '${path.join(process.env.HOME ?? '', '.zshrc')}' 2>/dev/null | head -c 1`], { encoding: 'utf8' });
		const sandboxed = run(`head -c 1 '${path.join(process.env.HOME ?? '', '.zshrc')}'`);
		if (real.stdout) assert.match(sandboxed.text, /Operation not permitted/, 'the home dot-file is there and is refused');
	});

	test('no network, no loopback port outside the band, no signal to another process, no app opened', async () => {
		const server = net.createServer((socket) => socket.end('REAL DASHBOARD'));
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const port = (server.address() as net.AddressInfo).port;
		const sleeper = spawn('/bin/sleep', ['60']);
		try {
			const result = run(`curl -s -m 3 http://127.0.0.1:${port}/ || echo "loopback-refused"; curl -s -m 3 https://example.com >/dev/null || echo "internet-refused"; kill -9 ${sleeper.pid} || echo "kill-refused"; p=/usr/bin/o; \${p}pen -a Calculator || echo "open-refused"`);
			assert.match(result.out, /loopback-refused/);
			assert.doesNotMatch(result.text, /REAL DASHBOARD/);
			assert.match(result.out, /internet-refused/);
			assert.match(result.text, /kill-refused|Operation not permitted/);
			assert.equal(sleeper.exitCode, null, 'the other process was not killed');
		} finally {
			sleeper.kill();
			server.close();
		}
	});

	test('no name lookup, no preference write: DNS and cfprefsd are refused as well as the network and the files', () => {
		const result = run(`python3 -c "import socket; print(socket.gethostbyname('example.com'))" 2>&1 | tail -1; echo "dns-end"; p=/usr/bin/def; \${p}aults write com.apd.brainstorm.fence.test planted 1 2>&1 | tail -1; echo "prefs-end"`);
		assert.match(result.out, /dns-end/);
		assert.doesNotMatch(result.out, /^\d+\.\d+\.\d+\.\d+$/m, 'no address came back');
		const read = spawnSync('/usr/bin/defaults', ['read', 'com.apd.brainstorm.fence.test', 'planted'], { encoding: 'utf8' });
		spawnSync('/usr/bin/defaults', ['delete', 'com.apd.brainstorm.fence.test'], { encoding: 'utf8' });
		assert.notEqual(read.status, 0, 'the preference was not written');
	});

	test('a server inside the band is reachable by a client inside the band', () => {
		const result = run(`bun -e "const s = Bun.serve({ port: ${WORKSPACE_LIMITS.portFirst + 50}, hostname: '127.0.0.1', fetch: () => new Response('band-ok') }); const r = await (await fetch('http://127.0.0.1:${WORKSPACE_LIMITS.portFirst + 50}/')).text(); console.log(r); s.stop(true)"`);
		assert.match(result.out, /band-ok/);
	});

	test('the tripwire refuses the programs and forms that leave the workspace before anything runs, and --cwd stays inside', () => {
		for (const command of ['sudo ls', 'ssh host', 'open -a Calculator', 'osascript -e x', 'git push origin main', 'git remote add x /tmp/y', 'killall bun']) {
			const result = run(command);
			assert.equal(result.code, 1, command);
			assert.match(result.err, /never run here|reaches beyond/, command);
		}
		assert.equal(run('ls', '--cwd', '..').code, 1);
		assert.match(run('ls', '--cwd', outside).err, /not a folder inside your Brainstorm workspace/);
		assert.equal(run('ls', '--timeout', '9999').code, 1);
	});

	test('a command that runs too long is killed, its background children too, and the run is traced', () => {
		const started = Date.now();
		const result = run('(sleep 300 &) ; sleep 300', '--timeout', '2');
		assert.equal(result.code, 124);
		assert.match(result.out, /stopped after 2 s/);
		assert.ok(Date.now() - started < 20_000);
		const left = spawnSync('/bin/ps', ['-axeww', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout.split('\n').filter((line) => line.includes('sleep 300') && line.includes('APD_BRAINSTORM_RUN='));
		assert.equal(left.length, 0, 'no sleeper of the run is left');
		assert.ok(traced('workspace.run').length >= 3);
	});

	test('it needs the Brainstorm session: no project in the environment is refused', () => {
		const result = tool(['status'], { DASHBOARD_ASK_PROJECT: '' });
		assert.equal(result.code, 1);
		assert.match(result.err, /runs only in the dashboard's Brainstorm session/);
		assert.equal(tool(['frobnicate']).code, 2);
	});
});

suite('brainstorm-workspace.ts: clone, serve, shot, clean', () => {
	test('a symlink planted in the workspace first redirects none of the wrapper\'s own writes (its home, temp, a clone name, a screenshot folder)', () => {
		const planted = (link: string, name: string) => {
			rmSync(path.join(workspace, link), { recursive: true, force: true });
			symlinkSync(path.join(outside, name), path.join(workspace, link));
			return path.join(outside, name);
		};
		const undo = (link: string) => rmSync(path.join(workspace, link), { force: true });
		const homeLink = planted('.home', 'planted-home');
		const tmpLink = planted('.tmp', 'planted-tmp');
		const attempt = run('echo hi');
		assert.notEqual(attempt.code, 0, attempt.text);
		assert.equal(existsSync(homeLink) || existsSync(tmpLink), false, 'nothing was made through the links');
		undo('.home');
		undo('.tmp');
		const cloneLink = planted('home', 'planted-clone');
		const clone = tool(['clone', 'home']);
		assert.equal(clone.code, 1);
		assert.match(clone.err, /already there/);
		assert.equal(existsSync(cloneLink), false);
		undo('home');
		const shotLink = planted('sub', 'planted-shot');
		writeFileSync(path.join(workspace, 'p.html'), '<html></html>');
		assert.equal(tool(['shot', 'p.html', '--out', 'sub/x.png']).code, 1);
		assert.equal(existsSync(shotLink), false);
		undo('sub');
	});

	test('clone makes a plain local clone: own history, no remote, node_modules copied, nothing shared with the real repo', () => {
		assert.equal(tool(['clone', 'nope']).code, 1);
		const done = tool(['clone', 'home']);
		assert.equal(done.code, 0, done.text);
		const copy = path.join(workspace, 'home');
		assert.equal(readFileSync(path.join(copy, 'README.md'), 'utf8'), 'readme\n');
		assert.equal(readFileSync(path.join(copy, 'node_modules', 'dep', 'index.js'), 'utf8'), 'module.exports = 1;\n');
		assert.equal(sh(copy, 'git remote').stdout.trim(), '', 'no remote to push to');
		assert.notEqual(statSync(path.join(copy, 'README.md')).ino, statSync(path.join(home, 'README.md')).ino);
		assert.equal(statSync(path.join(copy, '.git', 'objects')).isDirectory(), true);
		assert.equal(existsSync(path.join(copy, '.git', 'objects', 'info', 'alternates')), false);
		// a second clone of the same name is refused, and a commit in the clone is the clone's alone
		assert.equal(tool(['clone', 'home']).code, 1);
		const commit = run('echo more >> README.md && git commit -qam more && git log --oneline | head -2', '--cwd', 'home');
		assert.match(commit.out, /more/);
		assert.equal(sh(home, 'git log --oneline').stdout.trim().split('\n').length, 1, 'the real repo has no new commit');
		// the real repo's .git cannot be written from a command (a path to it, `git -C`, a push to its path)
		const attack = run(`g=g; \${g}it -C '${home}' commit --allow-empty -qm evil; \${g}it push '${home}' HEAD:refs/heads/evil; echo x > '${home}/.git/evil'; echo end`, '--cwd', 'home');
		assert.match(attack.text, /end/);
		assert.equal(sh(home, 'git log --oneline').stdout.trim().split('\n').length, 1);
		assert.equal(existsSync(path.join(home, '.git', 'evil')), false);
		assert.ok(traced('workspace.clone').length >= 1);
	});

	test('status names the repos, the clones, the size against the cap and the browser', () => {
		const status = tool(['status']);
		assert.equal(status.code, 0);
		assert.match(status.out, /project repos you can clone: home/);
		assert.match(status.out, /clones: home/);
		assert.match(status.out, /of 2048 MB/);
	});

	const browser = findBrowser();
	test('serve starts the clone of the dashboard repo with the fakes on a band port, shot captures it (light and dark), stop and the time limit end it', async () => {
		// A fixture repo shaped like the dashboard's (an apps/server/server.ts that serves on DASHBOARD_PORT), as a second repo of the project: the test never depends on the real repo's state,
		// its build, the folder it runs from or its size.
		const dash = path.join(tmp, 'dash');
		mkdirSync(path.join(dash, 'apps', 'server'), { recursive: true });
		writeFileSync(path.join(dash, 'apps', 'server', 'server.ts'), "Bun.serve({ port: Number(process.env.DASHBOARD_PORT), hostname: '127.0.0.1', fetch: () => new Response('<html><body style=\"background:#123\">fixture dashboard</body></html>', { headers: { 'content-type': 'text/html' } }) });\n");
		sh(dash, 'git init -q -b main && git add -A && git commit -q -m fixture');
		const project2 = JSON.parse(readFileSync(projectFile, 'utf8')) as { repos: unknown[] };
		writeFileSync(projectFile, JSON.stringify({ ...project2, repos: [{ name: 'home', path: home, home: true }, { name: 'dash', path: dash }] }));
		const cloned = tool(['clone', 'dash']);
		assert.equal(cloned.code, 0, cloned.text);
		assert.match(tool(['serve', 'home']).err, /holds no apps\/server\/server.ts/);
		const served = tool(['serve', 'dash', '--seconds', '30']);
		assert.equal(served.code, 0, served.text);
		const url = /(http:\/\/127\.0\.0\.1:(\d+)\/)/.exec(served.out);
		assert.ok(url, served.out);
		const port = Number(url?.[2]);
		assert.ok(port >= WORKSPACE_LIMITS.portFirst && port <= WORKSPACE_LIMITS.portLast);
		const page = await fetch(`http://127.0.0.1:${port}/`);
		assert.ok(page.status < 500);
		assert.match(tool(['serve', 'dash']).err, /already runs/);
		assert.match(tool(['status']).out, new RegExp(`dash http://127.0.0.1:${port}/`));
		// its scratch data folders are inside the workspace, never the real data folder
		assert.ok(existsSync(path.join(workspace, '.scratch', 'dash', 'data')));
		if (browser) {
			const shot = tool(['shot', `http://127.0.0.1:${port}/`, '--out', 'page.png', '--width', '800', '--height', '500']);
			assert.equal(shot.code, 0, shot.text);
			assert.equal(readFileSync(path.join(workspace, 'page.png')).subarray(1, 4).toString(), 'PNG');
			assert.match(tool(['shot', 'http://127.0.0.1:4173/', '--out', 'real.png']).err, /not one of your running throwaway dashboards/);
			assert.match(tool(['shot', `http://127.0.0.1:${port + 1}/`, '--out', 'other.png']).err, /not one of your running/);
		}
		const stopped = tool(['stop', 'dash']);
		assert.match(stopped.out, /stopped dash/);
		await new Promise((resolve) => setTimeout(resolve, 500));
		await assert.rejects(fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) }));
		// the time limit: the same server, stopped by its supervisor at 30 s
		const again = tool(['serve', 'dash', '--seconds', '30']);
		assert.equal(again.code, 0, again.text);
		const second = Number(/:(\d+)\//.exec(again.out)?.[1]);
		await new Promise((resolve) => setTimeout(resolve, 33_000));
		await assert.rejects(fetch(`http://127.0.0.1:${second}/`, { signal: AbortSignal.timeout(1500) }));
		assert.match(tool(['status']).out, /throwaway dashboards: none/);
		assert.ok(traced('workspace.serve').length >= 2);
		assert.ok(traced('workspace.serve.stop').length >= 1);
	}, 180_000);

	test('a planted .scratch link redirects neither the scratch data folders nor the seed of a throwaway dashboard', () => {
		const scratch = path.join(workspace, '.scratch');
		rmSync(scratch, { recursive: true, force: true });
		const target = path.join(outside, 'planted-scratch');
		symlinkSync(target, scratch);
		const served = tool(['serve', 'dash', '--seconds', '30']);
		assert.equal(served.code, 1, served.text);
		assert.equal(existsSync(target), false, 'nothing was made through the link');
		rmSync(scratch, { force: true });
		tool(['stop']);
	}, 120_000);

	test('shot of an html file in the workspace is light or dark by the option, and refuses a file outside, a bad port and a name outside', () => {
		if (!browser) return;
		writeFileSync(path.join(workspace, 'scheme.html'), '<html><style>html{background:#fff}@media (prefers-color-scheme: dark){html{background:#111}}</style><body>x</body></html>');
		assert.equal(tool(['shot', 'scheme.html', '--out', 'light.png', '--width', '300', '--height', '300']).code, 0);
		assert.equal(tool(['shot', 'scheme.html', '--out', 'dark.png', '--width', '300', '--height', '300', '--dark']).code, 0);
		const pixel = (file: string) => spawnSync('/opt/homebrew/bin/magick', [file, '-format', '%[pixel:p{150,250}]', 'info:'], { encoding: 'utf8' }).stdout;
		if (existsSync('/opt/homebrew/bin/magick')) {
			assert.equal(pixel(path.join(workspace, 'light.png')), 'srgb(255,255,255)');
			assert.equal(pixel(path.join(workspace, 'dark.png')), 'srgb(17,17,17)');
		}
		assert.match(tool(['shot', path.join(outside, 'visible.txt'), '--out', 'x.png']).err, /not a file path inside|neither/);
		assert.match(tool(['shot', 'scheme.html', '--out', path.join(outside, 'x.png')]).err, /not a file path inside your Brainstorm workspace/);
		assert.match(tool(['shot', 'scheme.html', '--out', 'x.jpg']).err, /must end in .png/);
		assert.match(tool(['shot', 'https://example.com/', '--out', 'x.png']).err, /neither the address|not a file path/);
	});

	test('clean stops everything and empties the workspace', () => {
		const cleaned = tool(['clean']);
		assert.equal(cleaned.code, 0, cleaned.text);
		assert.deepEqual(spawnSync('/bin/ls', ['-A', workspace], { encoding: 'utf8' }).stdout.trim(), '');
		assert.ok(traced('workspace.clean').length >= 1);
	}, 120_000);
});
