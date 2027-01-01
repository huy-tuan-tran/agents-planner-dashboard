// The subcommands of `brainstorm-workspace.ts` (specs/addons/chat-engine.md, "The Brainstorm workspace"): status, clone, run, serve, stop, shot, clean. Each is checked here
// again whatever the chat host's policy let through, and everything it starts runs under the Seatbelt profile (sandboxed.ts).

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { appendTraceEvent, newTraceId } from '@agent-planner/core/domain/trace.ts';
import { WORKSPACE_LIMITS, WORKSPACE_NAME_RE, WORKSPACE_SCRATCH_FOLDER, runCommandRefusal } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import { machinePort } from '@agent-planner/core/integrations/machine-server.ts';
import { processAlive, readServerRecords, runtimeFolderOf, reapMarked, serverRecordFile, stopServers, workspaceBytes, workspaceMarkerEntry, writeServerRecord, type ServerRecord } from '@agent-planner/core/integrations/brainstorm-servers.ts';
import { brainstormWorkspaceCheck } from '@agent-planner/core/storage/brainstorm-workspace.ts';
import { projectRepos } from '@agent-planner/core/storage/project-repos.ts';
import { commandEnv, loopbackBand, prepareWorkspace, requireSandbox, runSandboxed, sandboxedFs, toolPath, writeProfile } from './sandboxed.ts';
import { Refusal, requireRoom, trace, type World } from './world.ts';

const runId = (): string => randomBytes(8).toString('hex');
/** Whether anything is at the path, a dangling symlink included (existsSync follows links, so it says no to one: a git clone or a copy would then write through it). */
const present = (file: string): boolean => {
	try {
		lstatSync(file);
		return true;
	} catch {
		return false;
	}
};
const kilobytes = (bytes: number): number => Math.round(bytes / 1024 / 1024);

/** A folder of the workspace (real path inside it, no link on the way), or the refusal. */
function folderInWorkspace(world: World, folder: string, what: string): string {
	const target = path.resolve(world.workspace, folder);
	if (target === world.workspace) return target;
	const where = brainstormWorkspaceCheck(target, world.workspace);
	if (where.state !== 'inside') throw new Refusal(`${what} "${folder}" is not a folder inside your Brainstorm workspace${where.state === 'symlink' ? ' (a link on the way leads elsewhere)' : ''}`);
	try {
		if (!statSync(target).isDirectory()) throw new Refusal(`${what} "${folder}" is not a folder`);
	} catch (error) {
		if (error instanceof Refusal) throw error;
		throw new Refusal(`${what} "${folder}" does not exist`);
	}
	return where.real;
}

/** A file path of the workspace that may not exist yet (an output): inside it by a path with no link on the way. */
function fileInWorkspace(world: World, file: string, what: string): string {
	const target = path.resolve(world.workspace, file);
	if (file.includes('\0') || brainstormWorkspaceCheck(target, world.workspace).state !== 'inside') throw new Refusal(`${what} "${file}" is not a file path inside your Brainstorm workspace`);
	return target;
}

const intOption = (value: string | undefined, fallback: number, min: number, max: number, name: string): number => {
	if (value === undefined) return fallback;
	const number = Number(value);
	if (!Number.isInteger(number) || number < min || number > max) throw new Refusal(`${name} must be a whole number from ${min} to ${max}`);
	return number;
};

// ---------------------------------------------------------------------------------------------------------------------------------- status

export function statusCommand(world: World): string {
	const used = workspaceBytes(world.workspace);
	const clones = existsSync(world.workspace) ? readdirSync(world.workspace, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(path.join(world.workspace, entry.name, '.git'))).map((entry) => entry.name) : [];
	const servers = readServerRecords(world.workspace).map((record) => `${record.name} http://127.0.0.1:${record.port}/ (stops in ${Math.max(0, Math.round((Date.parse(record.expiresAt) - Date.now()) / 60000))} min)`);
	const browser = findBrowser();
	return [
		`workspace: ${world.workspace}`,
		`size: ${used === null ? 'unknown' : `${kilobytes(used)} MB`} of ${kilobytes(WORKSPACE_LIMITS.totalBytes)} MB`,
		`project repos you can clone: ${projectRepos(world.projectId, world.base).map((repo) => repo.name).join(', ') || 'none'}`,
		`clones: ${clones.join(', ') || 'none'}`,
		`throwaway dashboards: ${servers.join('; ') || 'none'}`,
		`headless browser: ${browser ? browser.label : 'none found on this machine (no screenshots)'}`,
	].join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------------------- clone

/** Every `node_modules` folder of a repo down to three folders deep, not inside another one. */
function nodeModulesOf(repo: string): string[] {
	const found: string[] = [];
	const walk = (folder: string, depth: number) => {
		let entries;
		try {
			entries = readdirSync(folder, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.name === '.git') continue;
			const where = path.join(folder, entry.name);
			if (entry.name === 'node_modules') found.push(where);
			else if (depth < 3) walk(where, depth + 1);
		}
	};
	walk(repo, 0);
	return found;
}

/** The git folders a repo's history lives in when its `.git` is a file (a linked worktree: its own folder and the common one): read by the clone, and only by it. */
function gitFoldersOf(repo: string): string[] {
	const asked = spawnSync('/usr/bin/git', ['-C', repo, 'rev-parse', '--absolute-git-dir', '--git-common-dir'], { encoding: 'utf8', env: { PATH: toolPath().PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
	if (asked.status !== 0) return [];
	return asked.stdout.split('\n').map((line) => line.trim()).filter((line) => path.isAbsolute(line));
}

export async function cloneCommand(world: World, name: string): Promise<string> {
	const repo = projectRepos(world.projectId, world.base).find((candidate) => candidate.name === name);
	if (!repo) throw new Refusal(`"${name}" is not a repo of this project (${projectRepos(world.projectId, world.base).map((candidate) => candidate.name).join(', ') || 'none'})`);
	if (!WORKSPACE_NAME_RE.test(name)) throw new Refusal(`"${name}" is not a plain folder name`);
	const destination = path.join(world.workspace, name);
	if (present(destination)) throw new Refusal(`${destination} is already there: delete it first (run 'rm -rf ${name}')`);
	const source = realpathSync(repo.path);
	if (!existsSync(path.join(source, '.git'))) throw new Refusal(`${repo.path} is not a git repo`);
	const modules = nodeModulesOf(source);
	const estimate = [path.join(source, '.git'), ...modules].reduce((sum, folder) => sum + (workspaceBytes(folder) ?? 0), 0);
	requireRoom(world, estimate);
	// Nothing of the session may run while the clone is made (a running throwaway dashboard could plant a link at the destination between the check and the write): they stop first,
	// and the clone itself runs under the write profile (with read access to this one repo), like every other write the wrapper makes in the workspace.
	stopServers(world.workspace);
	reapMarked(workspaceMarkerEntry(world.workspace));
	// A plain local clone: its own objects (no hard link and no alternate to the real repo), its own config with no remote, no hooks, and no `git worktree add`, which would write inside the real repo's .git.
	const cloneId = runId();
	const cloned = await runSandboxed({ argv: ['/usr/bin/env', 'git', 'clone', '--quiet', '--no-hardlinks', '--no-local', '--template=', '--', source, destination], cwd: world.workspace, env: commandEnv(world, { GIT_CONFIG_GLOBAL: '/dev/null' }, cloneId), seconds: 300, profile: writeProfile(world, 'run', [], [source, ...gitFoldersOf(source)], 'clone'), runId: cloneId });
	if (cloned.code !== 0) {
		await sandboxedFs(world, '/bin/rm', ['-rf', destination]);
		throw new Refusal(`the clone failed: ${cloned.output.trim().slice(0, 400)}`);
	}
	// The one step after the clone that edits the clone's config runs under the profile too.
	const unlink = runId();
	await runSandboxed({ argv: ['/usr/bin/env', 'git', '-C', destination, 'remote', 'remove', 'origin'], cwd: world.workspace, env: commandEnv(world, {}, unlink), seconds: 30, profile: writeProfile(world, 'run', []), runId: unlink });
	let copied = 0;
	await prepareWorkspace(world);
	for (const modulesFolder of modules) {
		const target = path.join(destination, path.relative(source, modulesFolder));
		// copy-on-write on APFS: the files cost no space until the clone changes them. Under the sandbox profile like every other write here, so a link the clone's own tree holds cannot redirect it.
		await sandboxedFs(world, '/bin/mkdir', ['-p', path.dirname(target)]);
		const copy = await sandboxedFs(world, '/bin/cp', ['-cR', modulesFolder, target], 600, [modulesFolder]);
		if (copy.code !== 0) await sandboxedFs(world, '/bin/cp', ['-R', modulesFolder, target], 600, [modulesFolder]);
		copied++;
	}
	trace(world, 'clone', name, `${copied} node_modules`);
	return `cloned ${repo.name} to ${destination} (own .git, no remote${copied ? `, ${copied} node_modules folder${copied > 1 ? 's' : ''} copied` : ''}); never pushed or merged`;
}

// ---------------------------------------------------------------------------------------------------------------------------------- run

export async function runCommand(world: World, command: string, options: { cwd?: string; timeout?: string }): Promise<{ output: string; code: number }> {
	const refusal = runCommandRefusal(command);
	if (refusal) throw new Refusal(refusal);
	const cwd = folderInWorkspace(world, options.cwd ?? '.', '--cwd');
	const seconds = intOption(options.timeout, WORKSPACE_LIMITS.runSecondsDefault, 1, WORKSPACE_LIMITS.runSecondsMax, '--timeout');
	requireRoom(world);
	await prepareWorkspace(world);
	const id = runId();
	const result = await runSandboxed({ argv: ['/bin/sh', '-c', command], cwd, env: commandEnv(world, {}, id), seconds, profile: writeProfile(world, 'run', loopbackBand()), runId: id });
	trace(world, 'run', command.slice(0, 100), `exit ${result.code}${result.timedOut ? ' timed out' : ''} in ${path.relative(world.workspace, cwd) || '.'}`);
	const tail = result.timedOut ? `\n[stopped after ${seconds} s]` : '';
	const cut = result.truncated ? `\n[output cut at ${WORKSPACE_LIMITS.runOutputBytes} bytes]` : '';
	return { output: `${result.output}${cut}${tail}`, code: result.timedOut ? 124 : (result.code ?? 1) };
}

// ---------------------------------------------------------------------------------------------------------------------------------- serve, stop

const portFree = (port: number): Promise<boolean> =>
	new Promise((resolve) => {
		const probe = net.createServer();
		probe.once('error', () => resolve(false));
		probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
	});

/** The first port of the band that is free, not another dashboard's of this workspace and never the machine server's or the one this process's environment names. */
async function pickPort(world: World): Promise<number> {
	const taken = new Set<number>([machinePort(), Number(process.env.DASHBOARD_PORT) || 0, ...readServerRecords(world.workspace).map((record) => record.port)]);
	for (let port = WORKSPACE_LIMITS.portFirst; port <= WORKSPACE_LIMITS.portLast; port++) if (!taken.has(port) && (await portFree(port))) return port;
	throw new Refusal('no free loopback port in the workspace band');
}

/** The scratch environment of a clone's dashboard: its data folder, registry, hook state and Claude projects inside the workspace, the fakes of the clone's own test-support folder, a port of the band. */
function dashboardEnv(world: World, cloneDir: string, name: string, port: number): Record<string, string> {
	const scratch = path.join(world.workspace, WORKSPACE_SCRATCH_FOLDER, name);
	const support = path.join(cloneDir, 'packages', 'test-support');
	return {
		AGENT_PLANNER_HOME: cloneDir,
		AGENT_PLANNER_DATA: path.join(scratch, 'data'),
		AGENT_PLANNER_REGISTRY: path.join(scratch, 'dashboards.json'),
		DASHBOARD_PORT: String(port),
		DASHBOARD_HOOK_STATE_DIR: path.join(scratch, 'hooks'),
		CLAUDE_PROJECTS_DIR: path.join(scratch, 'projects'),
		CLAUDE_CONFIG_DIR: path.join(scratch, 'claude'),
		...(existsSync(path.join(support, 'fake-orca.ts')) ? { DASHBOARD_ORCA_BIN: path.join(support, 'fake-orca.ts') } : {}),
		...(existsSync(path.join(support, 'fake-tmux.ts')) ? { DASHBOARD_TMUX_BIN: path.join(support, 'fake-tmux.ts') } : {}),
		...(existsSync(path.join(support, 'fake-claude-cli.mjs')) ? { DASHBOARD_CLAUDE_BIN: path.join(support, 'fake-claude-cli.mjs') } : {}),
	};
}

async function waitForServer(port: number, ms: number): Promise<boolean> {
	const until = Date.now() + ms;
	while (Date.now() < until) {
		try {
			const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
			if (response.status < 500) return true;
		} catch {
			// not up yet
		}
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	return false;
}

export async function serveCommand(world: World, name: string, options: { seconds?: string; script: string }): Promise<string> {
	requireSandbox();
	if (!WORKSPACE_NAME_RE.test(name)) throw new Refusal(`"${name}" is not a plain folder name`);
	const cloneDir = folderInWorkspace(world, name, 'the clone');
	if (!existsSync(path.join(cloneDir, 'apps', 'server', 'server.ts'))) throw new Refusal(`${name} holds no apps/server/server.ts: serve starts a clone of the dashboard repo only`);
	const seconds = intOption(options.seconds, WORKSPACE_LIMITS.serverSecondsDefault, 30, WORKSPACE_LIMITS.serverSecondsMax, '--seconds');
	requireRoom(world);
	const running = readServerRecords(world.workspace);
	if (running.some((record) => record.name === name)) throw new Refusal(`${name} already runs on port ${running.find((record) => record.name === name)?.port}: stop it first`);
	if (running.length >= WORKSPACE_LIMITS.serversMax) throw new Refusal(`${running.length} throwaway dashboards already run (${running.map((record) => record.name).join(', ')}; at most ${WORKSPACE_LIMITS.serversMax}): stop one first`);
	const port = await pickPort(world);
	const scratch = path.join(world.workspace, WORKSPACE_SCRATCH_FOLDER, name);
	await prepareWorkspace(world, ['data', 'hooks', 'projects', 'claude'].map((folder) => path.join(scratch, folder)));
	const env = dashboardEnv(world, cloneDir, name, port);
	const profile = writeProfile(world, 'run', loopbackBand());
	if (!existsSync(path.join(scratch, 'data', 'projects', 'demo'))) {
		// A demo project and plan, through the clone's own CLIs and the fakes, so the pages have something to show.
		for (const argv of [['apps/cli/projects.ts', 'create', 'demo', 'Demo project', '--trace', 'new', '--session', 'brainstorm-seed'], ['apps/cli/plans.ts', 'create', 'alpha', 'Plan alpha', '--trace', 'new', '--session', 'brainstorm-seed'], ['apps/cli/projects.ts', 'add', 'demo', 'alpha', '--trace', 'new', '--session', 'brainstorm-seed']]) {
			const id = runId();
			await runSandboxed({ argv: [process.execPath, ...argv], cwd: cloneDir, env: commandEnv(world, env, id), seconds: 60, profile, runId: id });
		}
	}
	const params = path.join(world.runtime, 'servers', `${name}.params.json`);
	mkdirSync(path.dirname(params), { recursive: true, mode: 0o700 });
	writeFileSync(params, JSON.stringify({ workspace: world.workspace, root: world.root, projectId: world.projectId, session: world.session, name, port, seconds, cwd: cloneDir, profile, env: commandEnv(world, env), argv: [process.execPath, path.join(cloneDir, 'apps', 'server', 'server.ts')] }), { mode: 0o600 });
	const supervisor = spawn(process.execPath, [options.script, '_supervise', params], { detached: true, stdio: 'ignore', env: { PATH: toolPath().PATH, HOME: os.homedir(), DASHBOARD_ASK_PROJECT: world.projectId } });
	supervisor.unref();
	const up = await waitForServer(port, 30_000);
	if (!up) {
		stopServers(world.workspace, name);
		const log = (() => {
			try {
				return readFileSync(path.join(world.runtime, 'servers', `${name}.log`), 'utf8').slice(-600);
			} catch {
				return '';
			}
		})();
		throw new Refusal(`the throwaway dashboard did not answer on port ${port}${log ? `: ${log}` : ''}`);
	}
	trace(world, 'serve', name, `port ${port} for ${seconds} s`);
	return `http://127.0.0.1:${port}/ (a throwaway dashboard of ${name} with fakes and its own scratch data; stops by itself in ${Math.round(seconds / 60)} min, or when you stop it or the session ends)`;
}

/** The supervisor of one throwaway dashboard (a detached process of the wrapper, outside the sandbox): it starts the server under the profile, keeps its record, and kills it at the time limit or on SIGTERM. */
export async function superviseCommand(paramsFile: string): Promise<void> {
	const params = JSON.parse(readFileSync(paramsFile, 'utf8')) as { workspace: string; root: string; projectId: string; session: string; name: string; port: number; seconds: number; cwd: string; profile: string; env: Record<string, string>; argv: string[] };
	// Only a file the wrapper wrote in a workspace's runtime folder is a parameter file: a path anywhere else is refused before anything starts.
	if (path.basename(params.workspace) !== 'temp' || path.dirname(path.dirname(paramsFile)) !== realpathSync(runtimeFolderOf(params.workspace))) throw new Refusal('not a supervisor parameter file');
	rmSync(paramsFile, { force: true });
	const logFile = path.join(path.dirname(paramsFile), `${params.name}.log`);
	const logFd = openSync(logFile, 'w', 0o600);
	const server = spawn('/usr/bin/sandbox-exec', ['-f', params.profile, ...params.argv], { cwd: params.cwd, env: params.env, detached: true, stdio: ['ignore', logFd, logFd] });
	const record: ServerRecord = { name: params.name, port: params.port, supervisorPid: process.pid, serverPid: server.pid ?? 0, startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + params.seconds * 1000).toISOString() };
	writeServerRecord(params.workspace, record);
	const finish = (why: string) => {
		for (const target of [-(server.pid ?? 0), server.pid ?? 0]) {
			try {
				process.kill(target, 'SIGKILL');
			} catch {
				// gone
			}
		}
		reapMarked(workspaceMarkerEntry(params.workspace));
		rmSync(serverRecordFile(params.workspace, params.name), { force: true });
		appendTraceEvent(params.root, { trace: newTraceId(), plan: `project:${params.projectId}`, actor: 'ask-session', session: params.session, action: 'workspace.serve.stop', target: params.name, detail: why });
		process.exit(0);
	};
	setTimeout(() => finish(`time limit of ${params.seconds} s`), params.seconds * 1000);
	server.on('exit', () => finish('the server ended'));
	process.on('SIGTERM', () => finish('stopped'));
	process.on('SIGINT', () => finish('stopped'));
}

export function stopCommand(world: World, name?: string): string {
	if (name !== undefined && !WORKSPACE_NAME_RE.test(name)) throw new Refusal(`"${name}" is not a plain name`);
	const stopped = stopServers(world.workspace, name);
	if (name === undefined) reapMarked(workspaceMarkerEntry(world.workspace));
	trace(world, 'stop', name ?? 'all', stopped.join(', ') || 'none running');
	return stopped.length ? `stopped ${stopped.join(', ')}` : name ? `no throwaway dashboard named ${name} runs` : 'no throwaway dashboard runs';
}

// ---------------------------------------------------------------------------------------------------------------------------------- shot

interface Browser {
	bin: string;
	args: string[];
	readAllow: string[];
	label: string;
}

/** A headless browser already on this machine, never installed: a Playwright Chromium shell in the user's cache, else Google Chrome. BRAINSTORM_BROWSER names one for a test. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env): Browser | null {
	if (env.BRAINSTORM_BROWSER && existsSync(env.BRAINSTORM_BROWSER)) return { bin: env.BRAINSTORM_BROWSER, args: [], readAllow: [path.dirname(env.BRAINSTORM_BROWSER)], label: env.BRAINSTORM_BROWSER };
	const cache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
	try {
		for (const shell of readdirSync(cache).filter((entry) => entry.startsWith('chromium_headless_shell-')).sort().reverse()) {
			for (const platform of readdirSync(path.join(cache, shell))) {
				const bin = path.join(cache, shell, platform, 'chrome-headless-shell');
				if (existsSync(bin)) return { bin, args: [], readAllow: [cache], label: `Playwright chromium headless shell (${shell})` };
			}
		}
	} catch {
		// no Playwright cache
	}
	const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
	return existsSync(chrome) ? { bin: chrome, args: ['--headless=new'], readAllow: [], label: 'Google Chrome (headless)' } : null;
}

export async function shotCommand(world: World, target: string, options: { out?: string; width?: string; height?: string; dark: boolean }): Promise<string> {
	const browser = findBrowser();
	if (!browser) throw new Refusal('no headless browser was found on this machine (no Playwright chromium in ~/Library/Caches/ms-playwright, no Google Chrome): screenshots are not available, and nothing is installed');
	if (!options.out) throw new Refusal('--out <name.png> is required');
	const out = fileInWorkspace(world, options.out, '--out');
	if (!out.toLowerCase().endsWith('.png')) throw new Refusal('--out must end in .png');
	const width = intOption(options.width, 1280, 200, 4000, '--width');
	const height = intOption(options.height, 800, 200, 6000, '--height');
	let url: string;
	let ports: number[] = [];
	const httpMatch = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d{2,5})(\/[^\s]*)?$/.exec(target);
	if (httpMatch) {
		const port = Number(httpMatch[1]);
		if (!readServerRecords(world.workspace).some((record) => record.port === port)) throw new Refusal(`port ${port} is not one of your running throwaway dashboards (${readServerRecords(world.workspace).map((record) => record.port).join(', ') || 'none running'}): only those are shot`);
		url = `http://127.0.0.1:${port}${httpMatch[2] ?? '/'}`;
		ports = [port];
	} else {
		const file = fileInWorkspace(world, target, 'the page');
		if (!/\.(html?|svg)$/i.test(file) || !existsSync(file) || !lstatSync(file).isFile()) throw new Refusal(`"${target}" is neither the address of one of your running throwaway dashboards nor an existing .html or .svg file in your Brainstorm workspace`);
		url = `file://${file}`;
	}
	requireRoom(world);
	await prepareWorkspace(world, [path.dirname(out)]);
	const id = runId();
	const profile = writeProfile(world, 'browser', ports, browser.readAllow, `browser-${id}`);
	const userData = path.join(world.workspace, '.tmp', `chrome-${id}`);
	const argv = [browser.bin, ...browser.args, '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--disable-extensions', '--disable-background-networking', `--user-data-dir=${userData}`, `--window-size=${width},${height}`, `--blink-settings=preferredColorScheme=${options.dark ? 0 : 1}`, '--virtual-time-budget=4000', `--screenshot=${out}`, url];
	const result = await runSandboxed({ argv, cwd: world.workspace, env: commandEnv(world, {}, id), seconds: WORKSPACE_LIMITS.shotSeconds, profile, runId: id });
	await sandboxedFs(world, '/bin/rm', ['-rf', userData]);
	rmSync(profile, { force: true });
	const ok = existsSync(out) && statSync(out).size > 100 && readFileSync(out).subarray(1, 4).toString() === 'PNG';
	trace(world, 'shot', path.relative(world.workspace, out), `${httpMatch ? 'throwaway dashboard' : 'file'} ${width}x${height}${options.dark ? ' dark' : ''}${ok ? '' : ' failed'}`);
	if (!ok) throw new Refusal(`no screenshot was made${result.timedOut ? ' (timed out)' : ''}: ${result.output.split('\n').filter((line) => !/CVDisplayLink|Connection (Invalid|invalid)|hiservices/.test(line)).join(' ').trim().slice(-400)}`);
	return `saved ${out} (${width}x${height}${options.dark ? ', dark' : ''}); show it in a card with a body line ![caption](${out})`;
}

// ---------------------------------------------------------------------------------------------------------------------------------- clean

export async function cleanCommand(world: World): Promise<string> {
	const stopped = stopServers(world.workspace);
	reapMarked(workspaceMarkerEntry(world.workspace));
	const entries = readdirSync(world.workspace).map((entry) => path.join(world.workspace, entry));
	// Removed under the write profile (a link in the workspace is removed as a link, and nothing is ever removed outside it).
	if (entries.length > 0) await sandboxedFs(world, '/bin/rm', ['-rf', ...entries]);
	const left = readdirSync(world.workspace).length;
	trace(world, 'clean', 'workspace', `${entries.length - left} entries, ${stopped.length} servers stopped`);
	if (left > 0) throw new Refusal(`${left} entries could not be removed (read-only folders?): run 'chmod -R u+w .' in the workspace, then clean again`);
	return `the workspace is empty (${entries.length} entries removed${stopped.length ? `, stopped ${stopped.join(', ')}` : ''}); the ask cards and their pictures are not touched`;
}

export { processAlive };
