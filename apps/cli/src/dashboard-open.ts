// `dashboards.ts open <project>`: the one entry point that starts `claude` in a project's home repo, so nobody has to `cd` there first.
// The project is a dashboard on the machine's list (its projectRoot is the home repo). Without --run it only says what to run; with --run
// it starts `claude` there: in a new Orca terminal when this process runs inside Orca, else in this terminal. Every `claude` goes through
// claude-env.ts (the user's own login, no API key, no --bare). Nothing here is a route: only the user's own command starts it
// (specs/core/routes-and-security.md, "Processes and network").

import { existsSync, statSync } from 'node:fs';
import { claudeBinary, terminalClaudeEnv } from '@agent-planner/core/integrations/claude-env.ts';
import { machineDashboardUrl } from '@agent-planner/core/integrations/machine-server.ts';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';

/** `value` as written when it is plain (a path or a name), else quoted. */
const shellWord = (value: string): string => (/^[\w./-]+$/.test(value) ? value : shellQuote(value));

/** `value` as one POSIX shell word: single quotes, a quote inside it closed, escaped and reopened. */
export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

export type OpenPlan =
	| { kind: 'unknown'; known: string[]; suggestion?: string }
	| { kind: 'missing-repo'; name: string; repo: string }
	| { kind: 'ready'; name: string; repo: string; url: string; command: string };

const isFolder = (folder: string): boolean => {
	try {
		return existsSync(folder) && statSync(folder).isDirectory();
	} catch {
		return false;
	}
};

/** The listed name `typed` most likely meant: the same name in another case, else a name it is a prefix of (or that is a prefix of it), else one that contains it; null when none or when several tie. */
export function closestName(typed: string, names: readonly string[]): string | null {
	const wanted = typed.toLowerCase();
	if (!wanted) return null;
	const tiers = [
		(name: string) => name === wanted,
		(name: string) => name.startsWith(wanted) || wanted.startsWith(name),
		(name: string) => name.includes(wanted),
	];
	for (const matches of tiers) {
		const found = names.filter((name) => matches(name.toLowerCase()));
		if (found.length === 1) return found[0] ?? null;
		if (found.length > 1) return null;
	}
	return null;
}

/** The one line a user pastes into a Claude Code prompt: the `!` runs it in their terminal. `script` is this CLI's own path. */
export const handoffLine = (name: string, script: string): string => `! bun ${shellWord(script)} open ${shellWord(name)} --run`;

/** `open` with no project: each listed project, its home repo and its hand-off line. */
export function openListing(entries: readonly DashboardEntry[], script: string): string[] {
	if (entries.length === 0) return ['No dashboards on the list yet: init.ts adds a repo when it sets one up.'];
	return entries.flatMap((entry) => [`${entry.name}  ${entry.projectRoot}`, `  ${handoffLine(entry.name, script)}`]);
}

/** What `open <project>` would run: the command line to print, or why there is none. */
export function planOpen(name: string, entries: readonly DashboardEntry[], port: number, env: NodeJS.ProcessEnv, folderExists: (folder: string) => boolean = isFolder): OpenPlan {
	const entry = entries.find((candidate) => candidate.name === name);
	if (!entry) {
		const known = entries.map((candidate) => candidate.name);
		const suggestion = closestName(name, known);
		return { kind: 'unknown', known, ...(suggestion ? { suggestion } : {}) };
	}
	if (!folderExists(entry.projectRoot)) return { kind: 'missing-repo', name, repo: entry.projectRoot };
	return { kind: 'ready', name, repo: entry.projectRoot, url: machineDashboardUrl(port, name), command: `cd ${shellQuote(entry.projectRoot)} && ${shellWord(claudeBinary(env))}` };
}

/** Inside an Orca terminal: Orca sets these for every terminal it manages. */
export const insideOrca = (env: NodeJS.ProcessEnv): boolean => Boolean(env.ORCA_TERMINAL_HANDLE || env.ORCA_AGENT_PANE);

export interface LaunchDeps {
	/** Runs `argv` in `cwd` with the given environment and this terminal's stdio; resolves to the exit code. */
	spawn: (argv: string[], options: { cwd: string; env: Record<string, string> }) => Promise<number>;
}

/** The argv `--run` starts: an Orca terminal in the repo running `claude`, or `claude` itself. */
export function launchArgv(repo: string, env: NodeJS.ProcessEnv): string[] {
	const claude = claudeBinary(env);
	if (insideOrca(env)) return ['orca', 'terminal', 'create', '--worktree', `path:${repo}`, '--title', 'claude', '--command', shellWord(claude), '--focus'];
	return [claude];
}

/** Starts `claude` in `repo` and returns the exit code of what was started. */
export function launch(repo: string, env: NodeJS.ProcessEnv, deps: LaunchDeps): Promise<number> {
	return deps.spawn(launchArgv(repo, env), { cwd: repo, env: terminalClaudeEnv(env) });
}

export const bunSpawn: LaunchDeps['spawn'] = async (argv, options) => {
	const child = Bun.spawn(argv, { cwd: options.cwd, env: options.env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' });
	return child.exited;
};
