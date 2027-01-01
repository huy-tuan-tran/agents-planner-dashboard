// Runs the two commands the Brainstorm session may run that write (ask-card.ts, brainstorm-workspace.ts) on the dashboard's side, outside Claude Code's sandbox (which cannot
// be stacked on another one), and puts a fence of the dashboard's own around each:
//   - the guard again: the words are put back into the one command line the policy would have allowed and askToolDecision decides on it, so a host call never runs what
//     the policy would refuse, whoever built it;
//   - ask-card.ts runs under a Seatbelt profile (packages/core/src/integrations/brainstorm-sandbox.ts): it writes only inside its project's folder (not the Brainstorm
//     folder), reads no secret, no `library/asks` and no `.git`, and reaches no network;
//   - brainstorm-workspace.ts cannot run under a profile (a sandbox cannot start another, and every command it starts is fenced by its own profile, which is its fence);
//     it keeps the guard and the process group below, and its own checks;
//   - the command is its own process group: at the time limit the whole group is killed, and again when it ends, so no child outlives the call.

import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seatbeltProfile } from '@agent-planner/core/integrations/brainstorm-sandbox.ts';
import { askToolDecision, ASK_CARD_TOOL, type AskScope, type HostRun } from './ask-policy.ts';

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const TOOL_ROOTS = new Set(['.bun', '.nvm', '.volta', '.fnm', '.asdf', '.deno']);
export const HOST_RUN_MAX_MS = 700_000;
const OUTPUT_KEEP = 200_000;

export interface HostRunContext {
	/** The dashboard data folder and the project this session answers for. */
	plansBase: string;
	projectId: string;
	projectDir: string;
	sessionId: string;
	/** The policy's scope, read again for each call. */
	scope: AskScope;
	/** The dashboard's own code folder (HOME_DIR) and the folder the commands run in. */
	homeDir: string;
	cwd: string;
	timeoutMs?: number;
	/** A test's stand-in for the program that runs the script. */
	execPath?: string;
}

const real = (folder: string): string => {
	try {
		return realpathSync(folder);
	} catch {
		return path.resolve(folder);
	}
};
/** One word as a shell would read it back verbatim: what the policy's parser takes. */
const shellWord = (word: string): string => `'${word.replace(/'/g, `'"'"'`)}'`;

/** The guard again: `bun <script> <words>` as the policy parses it; the command runs only when the policy allows it and parses to these very words. */
export function hostRunRefusal(run: HostRun, scope: AskScope): string | null {
	if (!path.isAbsolute(run.script)) return 'a host command names its script by an absolute path';
	if (run.args.some((word) => word.includes('\0'))) return 'a host command word holds a NUL';
	const command = `bun ${[run.script, ...run.args].map(shellWord).join(' ')}`;
	const decision = askToolDecision('Bash', { command }, scope);
	if (!decision.allow) return decision.reason;
	if (!decision.host) return 'the policy does not hand this command to the dashboard';
	if (decision.host.script !== run.script || decision.host.args.length !== run.args.length || decision.host.args.some((word, at) => word !== run.args[at])) return 'the policy reads these words differently';
	return null;
}

/** The tool folder of a program that sits in a dot-folder of the home (bun in ~/.bun), which the profile otherwise hides. */
function toolReadFolders(execPath: string, home: string): string[] {
	const found = real(execPath);
	const relative = path.relative(home, found);
	if (relative.startsWith('..') || !relative.startsWith('.')) return [];
	const top = relative.split(path.sep)[0] ?? '';
	return [TOOL_ROOTS.has(top) ? path.join(home, top) : path.dirname(found)];
}

/** The profile ask-card.ts runs under: writes only its project's folder but the Brainstorm folder; reads the data folder, the dashboard's code and the project's repos. */
export function cardProfile(context: HostRunContext): string {
	const home = real(os.homedir());
	const dataDir = real(context.plansBase);
	const project = real(context.projectDir);
	const repos = context.scope.roots.filter((root) => existsSync(root)).map(real);
	return seatbeltProfile({
		workspace: real(context.scope.workspace ?? path.join(project, 'brainstorm', 'temp')),
		home,
		ports: [],
		dataDir,
		kind: 'run',
		denyGitOutside: true,
		writeRoots: [project],
		noWrite: [path.join(project, 'brainstorm'), path.join(project, 'ask-user-words.jsonl'), path.join(project, 'project.json')],
		readAllow: [...toolReadFolders(context.execPath ?? process.execPath, home), dataDir, real(context.homeDir), ...repos],
	});
}

export function runOnHost(run: HostRun, context: HostRunContext): Promise<{ code: number; output: string }> {
	const refusal = hostRunRefusal(run, context.scope);
	if (refusal) return Promise.resolve({ code: 126, output: `refused by the dashboard: ${refusal}` });
	const isCard = path.basename(run.script) === ASK_CARD_TOOL;
	const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', LANG: process.env.LANG ?? 'en_US.UTF-8', AGENT_PLANNER_DATA: context.plansBase, DASHBOARD_ASK_PROJECT: context.projectId, CLAUDE_CODE_SESSION_ID: context.sessionId, ...(process.env.AGENT_PLANNER_REGISTRY ? { AGENT_PLANNER_REGISTRY: process.env.AGENT_PLANNER_REGISTRY } : {}) };
	const program = context.execPath ?? process.execPath;
	let command = program;
	let argv = [run.script, ...run.args];
	if (isCard) {
		if (process.platform !== 'darwin' || !existsSync(SANDBOX_EXEC)) return Promise.resolve({ code: 126, output: 'refused by the dashboard: ask-card.ts runs only under the macOS sandbox (sandbox-exec), which is not here' });
		command = SANDBOX_EXEC;
		argv = ['-p', cardProfile(context), program, ...argv];
	}
	return new Promise((resolve) => {
		const child = spawn(command, argv, { cwd: context.cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
		const killGroup = () => {
			try {
				if (child.pid) process.kill(-child.pid, 'SIGKILL');
			} catch {
				// gone
			}
		};
		const chunks: Buffer[] = [];
		let size = 0;
		const keep = (chunk: Buffer) => {
			if (size < OUTPUT_KEEP) chunks.push(chunk);
			size += chunk.length;
		};
		child.stdout.on('data', keep);
		child.stderr.on('data', keep);
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			killGroup();
		}, context.timeoutMs ?? HOST_RUN_MAX_MS);
		let done = false;
		const finish = (code: number | null) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			// Whatever the command left running ends with it.
			killGroup();
			child.stdout.destroy();
			child.stderr.destroy();
			resolve({ code: code ?? 1, output: `${Buffer.concat(chunks).toString('utf8')}${timedOut ? '\n[killed at the time limit]' : ''}` });
		};
		child.on('close', finish);
		// A grandchild that left the group and holds the pipes would keep `close` from firing: after the kill the exit is enough.
		child.on('exit', (code) => setTimeout(() => finish(code), timedOut ? 200 : 2000));
		child.on('error', (error) => {
			clearTimeout(timer);
			resolve({ code: 127, output: String(error) });
		});
	});
}
