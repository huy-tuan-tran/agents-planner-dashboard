// Runs one process of the Brainstorm session under the workspace's Seatbelt profile with a clean environment (nothing of the session's own: no login, no token, no
// GIT_*, no HOME), killing its whole group at the time limit and again when it ends. Used for `run`, the seed of a throwaway dashboard, the dashboard itself and the
// headless browser; the profile is packages/core/src/integrations/brainstorm-sandbox.ts and a real test runs hostile commands through it.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WORKSPACE_HOME_FOLDER, WORKSPACE_LIMITS, WORKSPACE_TMP_FOLDER } from '@agent-planner/core/domain/brainstorm-workspace-commands.ts';
import { seatbeltProfile } from '@agent-planner/core/integrations/brainstorm-sandbox.ts';
import { RUN_MARKER_NAME, reapMarked, workspaceMarkerEntry } from '@agent-planner/core/integrations/brainstorm-servers.ts';
import { Refusal, type World } from './world.ts';
import { realOrResolved } from '@agent-planner/core/storage/fs-safe.ts';

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
/** Tool installs kept in a dot-folder of the home (bun, node): the whole install is readable, nothing else of that dot-folder's siblings. */
const TOOL_ROOTS = new Set(['.bun', '.nvm', '.volta', '.fnm', '.asdf', '.cargo', '.rustup', '.deno', '.pyenv']);

export const loopbackBand = (): number[] => Array.from({ length: WORKSPACE_LIMITS.portLast - WORKSPACE_LIMITS.portFirst + 1 }, (_, at) => WORKSPACE_LIMITS.portFirst + at);

export function requireSandbox(): void {
	if (process.platform !== 'darwin' || !existsSync(SANDBOX_EXEC)) throw new Refusal('commands in the workspace need the macOS sandbox (sandbox-exec), which is not here: nothing is run without the operating system fence');
}

let toolFolder: string | undefined;
/** The folder of the developer tools' real binaries: the `/usr/bin` shims ask xcrun, which writes a cache under /var/folders, where a command may not write. */
function realToolFolder(): string {
	if (toolFolder === undefined) {
		const found = spawnSync('/usr/bin/xcrun', ['--find', 'git'], { encoding: 'utf8' });
		toolFolder = found.status === 0 && path.isAbsolute(found.stdout.trim()) ? path.dirname(found.stdout.trim()) : '';
	}
	return toolFolder;
}

/** The PATH the commands get (the entries that exist, absolute) and the tool folders under the home's dot-folders that the profile must let them read. */
export function toolPath(source: NodeJS.ProcessEnv = process.env): { PATH: string; readAllow: string[] } {
	const home = realOrResolved(os.homedir());
	const entries = (source.PATH ?? '').split(':').filter((entry) => path.isAbsolute(entry) && existsSync(entry));
	const readAllow = new Set<string>();
	for (const entry of entries) {
		const real = realOrResolved(entry);
		const relative = path.relative(home, real);
		if (relative === '' || relative.startsWith('..') || !relative.startsWith('.')) continue;
		const top = relative.split(path.sep)[0] ?? '';
		readAllow.add(TOOL_ROOTS.has(top) ? path.join(home, top) : real);
	}
	return { PATH: [...new Set([...(realToolFolder() ? [realToolFolder()] : []), ...entries, '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':'), readAllow: [...readAllow] };
}

/** The clean environment of a command in the workspace: its own home and temp folder inside the workspace, the markers that find its leftovers, no secret of the session's. */
export function commandEnv(world: World, extra: Record<string, string> = {}, runId = ''): Record<string, string> {
	const home = path.join(world.workspace, WORKSPACE_HOME_FOLDER);
	const tmp = path.join(world.workspace, WORKSPACE_TMP_FOLDER);
	const [markerName = '', markerValue = ''] = workspaceMarkerEntry(world.workspace).split('=');
	return {
		PATH: toolPath().PATH,
		HOME: home,
		TMPDIR: tmp,
		BUN_TMPDIR: tmp,
		LANG: process.env.LANG || 'en_US.UTF-8',
		TERM: 'dumb',
		CI: '1',
		NO_COLOR: '1',
		GIT_TERMINAL_PROMPT: '0',
		GIT_CONFIG_NOSYSTEM: '1',
		GIT_AUTHOR_NAME: 'Brainstorm session',
		GIT_AUTHOR_EMAIL: 'brainstorm@localhost',
		GIT_COMMITTER_NAME: 'Brainstorm session',
		GIT_COMMITTER_EMAIL: 'brainstorm@localhost',
		[markerName]: markerValue,
		...(runId ? { [RUN_MARKER_NAME]: runId } : {}),
		...extra,
	};
}

/** Writes the profile for these ports to the wrapper's runtime folder (never in the workspace) and returns its path. */
export function writeProfile(world: World, kind: 'run' | 'browser', ports: readonly number[], extraReadAllow: readonly string[] = [], label: string = kind): string {
	mkdirSync(world.runtime, { recursive: true, mode: 0o700 });
	const file = path.join(world.runtime, `profile-${label}.sb`);
	const profile = seatbeltProfile({ workspace: world.workspace, home: realOrResolved(os.homedir()), readAllow: [...toolPath().readAllow, ...extraReadAllow], ports, dataDir: realOrResolved(world.base), kind });
	writeFileSync(file, profile, { mode: 0o600 });
	chmodSync(file, 0o600);
	return file;
}

export interface SandboxedResult {
	code: number | null;
	output: string;
	truncated: boolean;
	timedOut: boolean;
}

/** `sandbox-exec -f <profile> <argv>` in `cwd`, the whole process group killed at `seconds` and when the command ends, output capped. */
export function runSandboxed(options: { argv: readonly string[]; cwd: string; env: Record<string, string>; seconds: number; profile: string; runId: string }): Promise<SandboxedResult> {
	requireSandbox();
	return new Promise((resolve) => {
		const child = spawn(SANDBOX_EXEC, ['-f', options.profile, ...options.argv], { cwd: options.cwd, env: options.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
		const chunks: Buffer[] = [];
		let size = 0;
		let truncated = false;
		const keep = (chunk: Buffer) => {
			if (size >= WORKSPACE_LIMITS.runOutputBytes) {
				truncated = true;
				return;
			}
			chunks.push(chunk.subarray(0, WORKSPACE_LIMITS.runOutputBytes - size));
			size += chunk.length;
		};
		child.stdout.on('data', keep);
		child.stderr.on('data', keep);
		let timedOut = false;
		const killGroup = () => {
			try {
				process.kill(-(child.pid ?? 0), 'SIGKILL');
			} catch {
				// gone
			}
		};
		const timer = setTimeout(() => {
			timedOut = true;
			killGroup();
		}, options.seconds * 1000);
		child.on('close', (code) => {
			clearTimeout(timer);
			// What a command left behind (a background process, a detached child) ends with it: the group, then anything that still carries the run's marker.
			killGroup();
			reapMarked(`${RUN_MARKER_NAME}=${options.runId}`);
			resolve({ code, output: Buffer.concat(chunks).toString('utf8'), truncated, timedOut });
		});
		child.on('error', (error) => {
			clearTimeout(timer);
			resolve({ code: 127, output: String(error), truncated: false, timedOut: false });
		});
	});
}

/**
 * A file operation inside the workspace (`mkdir`, `rm`, `cp`) run under the same profile as every command: the wrapper itself never writes in the workspace with its own
 * (unsandboxed) hands, because the session can plant a symlink there first and a write through it would land anywhere. Under the profile a write through a link outside the
 * workspace is refused by the kernel, whoever swaps the link and whenever.
 */
export async function sandboxedFs(world: World, tool: '/bin/mkdir' | '/bin/rm' | '/bin/cp', args: readonly string[], seconds = 600, readAllow: readonly string[] = []): Promise<SandboxedResult> {
	const id = randomBytes(8).toString('hex');
	return runSandboxed({ argv: [tool, ...args], cwd: world.workspace, env: { PATH: '/usr/bin:/bin', [RUN_MARKER_NAME]: id }, seconds, profile: writeProfile(world, 'run', [], readAllow, 'fs'), runId: id });
}

/** The folders every command needs (its home and temp folder), and any more, made under the profile; a refusal when one cannot be made (a link in the way that leads out). */
export async function prepareWorkspace(world: World, more: readonly string[] = []): Promise<void> {
	const folders = [path.join(world.workspace, WORKSPACE_HOME_FOLDER), path.join(world.workspace, WORKSPACE_TMP_FOLDER), ...more];
	const made = await sandboxedFs(world, '/bin/mkdir', ['-p', ...folders]);
	if (made.code !== 0) throw new Refusal(`the workspace folders cannot be made (${made.output.trim().slice(0, 200)}): a link in the workspace leads out of it, or the disk is full; run \`clean\``);
}
