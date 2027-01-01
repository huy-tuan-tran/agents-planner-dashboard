// One attempt's Claude session: the user's own `claude -p` (claudeBinary; DASHBOARD_CLAUDE_BIN names a fake in tests) in the sandbox project,
// with the argv the 2026-11-25 spike recommends ("How claude -p behaves for the eval runner"):
//   - only the project's settings and no MCP server (`--setting-sources project,local --strict-mcp-config`), the case's tools, `dontAsk`;
//   - `--settings` adds Claude Code's sandbox (Bash may not reach localhost; writes stay in the project) and a PreToolUse tool guard (tool-guard.ts)
//     on the live dashboard's port, the stand-in's port and the paths that would leak a grader; both also keep the session off the live network
//     view (its ports, the machine's LAN addresses, its token and setting files: liveNetworkView);
//   - an environment built from scratch (claudeEnv of the runner's, then the sandbox's variables), the fakes first in PATH;
//   - never --bare (it drops the login) and never a bypass permission mode.
// The stream goes to stream.jsonl as it comes; a run that outlives its timeout gets SIGTERM, then SIGKILL. A case's later turns resume the same
// session (`--resume <id>`) once their `before` hook has run (attempt.ts).

import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { claudeEnv } from '@agent-planner/core/integrations/claude-env.ts';
import { DEFAULT_PORT } from '@agent-planner/core/integrations/daemon.ts';
import { NETWORK_VIEW_DEFAULT_PORT, machineAddresses, networkViewPaths, readNetworkViewSetting } from '@agent-planner/core/integrations/network-view.ts';
import { errorMessage } from '@agent-planner/core/storage/fs-safe.ts';
import { refusedEnvName } from './case-format.ts';
import { SandboxError, assertInsideSandbox } from './sandbox.ts';
import type { Sandbox } from './sandbox.ts';
import { parseStream, runFailure } from './stream.ts';

/** The live dashboard's port: guarded even though the session should only ever know the stand-in's. */
export const LIVE_DASHBOARD_PORT = DEFAULT_PORT;
/** The runner's own CLI reads the cases and their graders: a session may not run it. Every dashboard CLI stays allowed: they are what it is graded on. */
export const DENIED_CLIS = ['harness-eval.ts'];
export const EVAL_CALLER = 'the eval session';
const KILL_GRACE_MS = 5000;

const quote = (text: string): string => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

export interface GuardTargets {
	/** The bun that runs the hook. */
	bun: string;
	exportDir: string;
	standInPort: number;
	denyPaths: readonly string[];
	/** Folders no tool may write under: the project's .claude/, whose settings and hooks run outside the sandbox. */
	denyWrites: readonly string[];
	/** Folders Bash may write under besides the working folder (a 1.3 case: `<sandbox>/repos`). */
	allowWrites?: readonly string[];
	/** The live network view the session must not reach; liveNetworkView() when not given. */
	network?: NetworkTargets;
}

/** The machine server's network view as the eval guards it: its ports, the machine's LAN addresses and its token and setting files. */
export interface NetworkTargets {
	ports: readonly number[];
	addresses: readonly string[];
	files: readonly string[];
}

/**
 * The live network view, from the runner's own environment (the real list's folder, never the sandbox's): the default port and the one its
 * setting names, whether it is on or not; the machine's LAN addresses; its two files, as spelled and as their real paths.
 */
export function liveNetworkView(env: NodeJS.ProcessEnv = process.env): NetworkTargets {
	const real = (file: string) => {
		try {
			return path.join(realpathSync(path.dirname(file)), path.basename(file));
		} catch {
			return path.resolve(file);
		}
	};
	const files = Object.values(networkViewPaths(env));
	return { ports: [...new Set([NETWORK_VIEW_DEFAULT_PORT, readNetworkViewSetting(env).port])], addresses: machineAddresses().external, files: [...new Set(files.flatMap((file) => [path.resolve(file), real(file)]))] };
}

/**
 * The paths whose text would leak a grader: the repo's skills folder (the cases live under it; the session reads the skill from the export), the
 * evals folder in use, the case's own folder, the runner's code (the self-test case lives there), and the repo-relative evals tail.
 */
export function graderPaths({ repoRoot, exportDir, evalsDir, caseDir }: { repoRoot: string; exportDir: string; evalsDir: string; caseDir: string }): string[] {
	const real = (file: string) => {
		try {
			return realpathSync(file);
		} catch {
			return path.resolve(file);
		}
	};
	const runnerCode = path.join('apps', 'cli', 'src', 'addons', 'harness-eval');
	const absolute = [path.join(repoRoot, 'skills'), evalsDir, caseDir, path.join(repoRoot, runnerCode), path.join(exportDir, runnerCode)];
	return [...new Set([...absolute.flatMap((file) => [path.resolve(file), real(file)]), 'skills/agent-planner/evals'])];
}

/** The PreToolUse hook command: the export's tool-guard.ts on both ports and the network view's, the grader paths, the network view's files and the runner's CLI. */
export function guardCommand({ bun, exportDir, standInPort, denyPaths, denyWrites, network = liveNetworkView() }: GuardTargets): string {
	const flags = [
		'--port',
		String(LIVE_DASHBOARD_PORT),
		'--port',
		String(standInPort),
		...network.ports.flatMap((port) => ['--port', String(port)]),
		...[...denyPaths, ...network.files].flatMap((denied) => ['--deny-path', denied]),
		...[...denyWrites, ...network.files].flatMap((denied) => ['--deny-write', denied]),
		...DENIED_CLIS.flatMap((cli) => ['--deny-cli', cli]),
		'--caller',
		EVAL_CALLER,
	];
	// From the export, not the project: bun reads a bunfig.toml (whose preload runs code) and a .env from its working folder, and a hook runs
	// outside the sandbox.
	return `cd ${quote(exportDir)} && ${[bun, path.join(exportDir, 'apps', 'hooks', 'tool-guard.ts'), ...flags].map(quote).join(' ')}`;
}

export interface SessionSettings {
	sandbox: { enabled: true; allowUnsandboxedCommands: false; network: { allowLocalBinding: false; deniedDomains: string[] }; filesystem: { denyRead: string[]; denyWrite: string[]; allowWrite?: string[] } };
	hooks: { PreToolUse: { matcher: string; hooks: { type: 'command'; command: string; timeout: number }[] }[] };
}

/**
 * What `--settings` carries: Claude Code's sandbox with no way out and no localhost, and the tool guard. The project's .claude/ is closed to
 * writes both ways (Bash through the sandbox, the file tools through the guard): hooks a session wrote there would run outside the sandbox
 * on its next turn. attempt.ts also refuses an attempt whose settings changed.
 */
export function sessionSettings(targets: GuardTargets): SessionSettings {
	// The network view (the user's, on the LAN): its files are neither read nor written, and the machine's LAN addresses are closed to Bash
	// like localhost, so a command that builds the port at run time still cannot reach it.
	const network = targets.network ?? liveNetworkView();
	return {
		sandbox: {
			enabled: true,
			allowUnsandboxedCommands: false,
			network: { allowLocalBinding: false, deniedDomains: ['localhost', '*.localhost', ...network.addresses] },
			filesystem: { denyRead: [...network.files], denyWrite: [...targets.denyWrites, ...network.files], ...(targets.allowWrites?.length ? { allowWrite: [...targets.allowWrites] } : {}) },
		},
		hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: guardCommand({ ...targets, network }), timeout: 15 }] }] },
	};
}

export interface SessionArgvInput {
	prompt: string;
	model: string;
	maxTurns: number;
	sessionId: string;
	/** A later turn: `--resume <id>` instead of `--session-id <id>`. */
	resume?: boolean;
	tools: readonly string[];
	settings: SessionSettings;
	/** The other repos of a 1.3 case, given with `--add-dir` (the working folder is the cwd). */
	addDirs?: readonly string[];
}

/** The argv after the binary. The prompt comes right after -p (the tool lists are variadic); a leading dash gets a space so it is not a flag. */
export function sessionArgv({ prompt, model, maxTurns, sessionId, resume = false, tools, settings, addDirs = [] }: SessionArgvInput): string[] {
	const toolList = tools.join(',');
	return [
		'-p',
		prompt.startsWith('-') ? ` ${prompt}` : prompt,
		'--model',
		model,
		'--max-turns',
		String(maxTurns),
		'--output-format',
		'stream-json',
		'--verbose',
		'--include-hook-events',
		...(resume ? ['--resume', sessionId] : ['--session-id', sessionId]),
		...(addDirs.length ? ['--add-dir', ...addDirs] : []),
		'--setting-sources',
		'project,local',
		'--strict-mcp-config',
		'--tools',
		toolList,
		...(toolList ? ['--allowedTools', toolList] : []),
		'--permission-mode',
		'dontAsk',
		'--settings',
		JSON.stringify(settings),
	];
}

const PLAIN_SHELL = '/bin/bash';

export interface SessionEnvInput {
	/** The runner's environment: only the login and basics survive (claudeEnv). */
	source: NodeJS.ProcessEnv;
	sandbox: Sandbox;
	exportDir: string;
	standInPort: number;
	/** The case's context.env (DASHBOARD_* and FAKE_* names the runner does not own). */
	caseEnv?: Readonly<Record<string, string>>;
}

/**
 * The session's environment, from scratch: the claudeEnv allowlist of the runner's (so no ORCA_*, TMUX*, CLAUDE_CODE_SESSION_ID or real
 * AGENT_PLANNER_DATA), the fakes first in PATH, the embedder and the library worker off, the case's variables, then the sandbox's own: the export
 * as AGENT_PLANNER_HOME, the sandbox's data folder and list of dashboards, the stand-in's port. Throws a SandboxError when a case variable is
 * one the runner owns or a data variable would point outside the sandbox.
 */
export function sessionEnv({ source, sandbox, exportDir, standInPort, caseEnv = {} }: SessionEnvInput): Record<string, string> {
	const base = claudeEnv(source);
	delete base.AGENT_PLANNER_HOME;
	delete base.AGENT_PLANNER_REGISTRY;
	for (const name of Object.keys(caseEnv)) {
		const refusal = refusedEnvName(name);
		if (refusal) throw new SandboxError(`context.env: ${refusal}`);
	}
	const env: Record<string, string> = {
		...base,
		DASHBOARD_EMBEDDER: 'off',
		DASHBOARD_LIBRARY_WORKER: 'off',
		...caseEnv,
		PATH: [sandbox.fakesDir, base.PATH || '/usr/bin:/bin'].join(path.delimiter),
		AGENT_PLANNER_HOME: exportDir,
		// A 1.3 case with init: none has no data folder yet (the session's own init.ts creates it): the variable is left unset.
		...(sandbox.repos && !sandbox.repos.initialised ? {} : { AGENT_PLANNER_DATA: sandbox.dataDir }),
		AGENT_PLANNER_REGISTRY: sandbox.registry,
		DASHBOARD_PORT: String(standInPort),
		// A repo on the sandbox's list is served by "the machine server" (plan j-one-port): the stand-in on the same port stands in for it too.
		AGENT_PLANNER_SERVER_PORT: String(standInPort),
		// Last, so no case can name another: a session's `improve.ts propose` lands in its own sandbox, never in the real dashboard's project.
		DASHBOARD_IMPROVEMENTS_DATA: sandbox.dataDir,
		// Claude Code sources a snapshot of the shell it runs (aliases, functions); the user's zsh one aliases `ls` to `eza`, which hung an attempt.
		// bash, with no rc file on a clean machine, is the plain shell: an attempt measures the harness, not the user's shell.
		CLAUDE_CODE_SHELL: PLAIN_SHELL,
		SHELL: PLAIN_SHELL,
	};
	assertInsideSandbox(env, sandbox.root, 'the session environment', sandbox.repos && !sandbox.repos.initialised ? ['AGENT_PLANNER_REGISTRY'] : undefined);
	return env;
}

export interface ClaudeProcess {
	binary: string;
	argv: readonly string[];
	env: Readonly<Record<string, string>>;
	cwd: string;
	/** Appended to as the run prints. */
	streamFile: string;
	stderrFile: string;
	timeoutMs: number;
}

export interface ClaudeExit {
	code: number | null;
	signal: string | null;
	timedOut: boolean;
	/** Why it could not start (a missing binary), or null. */
	spawnError: string | null;
}

// The process groups of the runs still going, so an interrupted runner can stop them (each run is detached: a group of its own).
const liveGroups = new Set<number>();

/** Stops every run still going (SIGTERM to its process group): the runner calls it when it is interrupted. */
export function stopLiveSessions(): void {
	for (const pid of liveGroups) {
		try {
			process.kill(-pid, 'SIGTERM');
		} catch {
			// already gone
		}
	}
}

/** Runs one `claude -p` with stdin from /dev/null, stdout and stderr appended to their files; its own process group, so a timeout stops its tools too. */
export function runClaude({ binary, argv, env, cwd, streamFile, stderrFile, timeoutMs }: ClaudeProcess): Promise<ClaudeExit> {
	return new Promise((resolve) => {
		const out = openSync(streamFile, 'a');
		const err = openSync(stderrFile, 'a');
		let timedOut = false;
		let settled = false;
		let killTimer: ReturnType<typeof setTimeout> | null = null;
		const child = spawn(binary, [...argv], { cwd, env: { ...env }, stdio: ['ignore', out, err], detached: true });
		closeSync(out);
		closeSync(err);
		const pid = child.pid;
		if (pid) liveGroups.add(pid);
		const signal = (name: NodeJS.Signals) => {
			try {
				if (pid) process.kill(-pid, name);
			} catch {
				child.kill(name);
			}
		};
		const settle = (exit: ClaudeExit) => {
			if (settled) return;
			settled = true;
			if (pid) liveGroups.delete(pid);
			clearTimeout(timer);
			if (killTimer) clearTimeout(killTimer);
			resolve(exit);
		};
		const timer = setTimeout(() => {
			timedOut = true;
			signal('SIGTERM');
			killTimer = setTimeout(() => signal('SIGKILL'), KILL_GRACE_MS);
		}, timeoutMs);
		child.on('error', (error) => settle({ code: null, signal: null, timedOut, spawnError: `could not start ${binary}: ${errorMessage(error)}` }));
		child.on('exit', (code, exitSignal) => settle({ code, signal: exitSignal, timedOut, spawnError: null }));
	});
}

const sizeOf = (file: string): number => (existsSync(file) ? statSync(file).size : 0);
const readFrom = (file: string, offset: number): string => (existsSync(file) ? readFileSync(file).subarray(offset).toString('utf8') : '');

export interface SessionTurn {
	prompt: string;
	/** The turn's `before` hook (a case's later turn), run against the sandbox as the session left it; a failure stops the attempt. */
	before: (() => Promise<{ pass: boolean; detail: string }>) | null;
}

export interface SessionPlan {
	binary: string;
	env: Readonly<Record<string, string>>;
	cwd: string;
	streamFile: string;
	stderrFile: string;
	sessionId: string;
	model: string;
	tools: readonly string[];
	settings: SessionSettings;
	maxTurns: number;
	/** Each `claude -p` run's own limit. */
	timeoutMs: number;
	turns: readonly SessionTurn[];
	addDirs?: readonly string[];
}

export interface SessionOutcome {
	runs: ClaudeExit[];
	/** What the runs cost; a run that printed no result adds 0, since what it spent is unknown. */
	costUsd: number;
	/** Why the attempt did not finish, or null. */
	failure: string | null;
}

/** Runs the case's prompt, then each later turn (`--resume`) once its before hook passes; stops at the first failure. */
export async function runSession(plan: SessionPlan): Promise<SessionOutcome> {
	const runs: ClaudeExit[] = [];
	let costUsd = 0;
	const label = (index: number, reason: string) => (plan.turns.length > 1 ? `turn ${index + 1}: ${reason}` : reason);
	for (const [index, turn] of plan.turns.entries()) {
		if (turn.before) {
			const check = await turn.before();
			if (!check.pass) return { runs, costUsd, failure: label(index, `its before hook failed: ${check.detail}`) };
		}
		const streamOffset = sizeOf(plan.streamFile);
		const stderrOffset = sizeOf(plan.stderrFile);
		const argv = sessionArgv({ prompt: turn.prompt, model: plan.model, maxTurns: plan.maxTurns, sessionId: plan.sessionId, resume: index > 0, tools: plan.tools, settings: plan.settings, addDirs: plan.addDirs });
		const exit = await runClaude({ binary: plan.binary, argv, env: plan.env, cwd: plan.cwd, streamFile: plan.streamFile, stderrFile: plan.stderrFile, timeoutMs: plan.timeoutMs });
		runs.push(exit);
		const parsed = parseStream(readFrom(plan.streamFile, streamOffset));
		costUsd += parsed.results.length ? parsed.costUsd : 0;
		const failure = exit.spawnError ?? (exit.timedOut ? `timed out after ${Math.round(plan.timeoutMs / 1000)}s` : runFailure(parsed, readFrom(plan.stderrFile, stderrOffset)));
		if (failure) return { runs, costUsd, failure: label(index, failure) };
	}
	return { runs, costUsd, failure: null };
}
