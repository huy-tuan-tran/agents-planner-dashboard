// The environment every `claude` this repo starts gets: the chat host (through the Agent SDK) and the library
// worker and verifier (`claude -p`). Only the user's login, the provider settings and the basics pass; the terminal
// and session identity of whoever started the dashboard (Orca, tmux, herdr, the parent Claude session) never does,
// so a spawned session cannot be mistaken for the user's terminal session or answer its mail.
// AGENT_PLANNER_REGISTRY passes so a session started for a test or an eval writes the dashboard list its starter named,
// never the real one in ~/.config/agent-planner/.

import { DELEGATED_ENV } from '../domain/delegate-guard.ts';

const KEPT_NAMES = new Set([DELEGATED_ENV, 'PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'TMPDIR', 'AGENT_PLANNER_HOME', 'AGENT_PLANNER_REGISTRY', 'CLAUDE_CONFIG_DIR']);
// DELEGATED_ENV passes so what a delegated session starts stays under its limits.
const KEPT_PREFIXES = ['LC_', 'ANTHROPIC_', 'CLAUDE_CODE_USE_', 'AWS_'];

export const isKeptForClaude = (name: string): boolean => KEPT_NAMES.has(name) || KEPT_PREFIXES.some((prefix) => name.startsWith(prefix));

/**
 * The marker of a `claude` no human types into: every one started through claudeEnv (the chat host, the library worker and verifier, `claude -p`, the harness eval) and the
 * library session in tmux. The UserPromptSubmit hook records nothing as the user's words in such a session (apps/hooks/src/user-message.ts).
 */
export const AGENT_DRIVEN_ENV = 'DASHBOARD_AGENT_DRIVEN';

/** What marks the `claude` of a delegated session (peers.ts delegate): no human drives it, and whose peer it is. */
export const delegatedClaudeMarkers = (key: string): Record<string, string> => ({ [AGENT_DRIVEN_ENV]: '1', [DELEGATED_ENV]: key });

/** The allowlisted copy of `source`; callers add their own markers (such as DASHBOARD_HEADLESS_SESSION) on top. Marked agent-driven. */
export function claudeEnv(source: NodeJS.ProcessEnv): Record<string, string> {
	const kept: Record<string, string> = { [AGENT_DRIVEN_ENV]: '1' };
	for (const [name, value] of Object.entries(source)) {
		if (value !== undefined && isKeptForClaude(name)) kept[name] = value;
	}
	return kept;
}

/** The `claude` to run: DASHBOARD_CLAUDE_BIN (the tests point it at the fakes), else `claude` on PATH. */
export const claudeBinary = (source: NodeJS.ProcessEnv): string => source.DASHBOARD_CLAUDE_BIN || 'claude';

// A terminal `claude` the dashboard starts (session.ts, in its own tmux session) keeps the user's whole environment, so their shell setup
// still works, but never the terminal and session identity of whoever started the dashboard: with an Orca pane, a herdr pane or a parent
// tmux pane in its environment its hooks would register another session's terminal (the tmux pane sets its own TMUX and TMUX_PANE).
const TERMINAL_IDENTITY_NAMES = new Set([DELEGATED_ENV, 'TMUX', 'TMUX_PANE', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID']);
const TERMINAL_IDENTITY_PREFIXES = ['ORCA_', 'HERDR_'];

export const isTerminalIdentity = (name: string): boolean => TERMINAL_IDENTITY_NAMES.has(name) || TERMINAL_IDENTITY_PREFIXES.some((prefix) => name.startsWith(prefix));

/** `source` without the terminal and session identity of the process that starts a terminal `claude`. */
export function terminalClaudeEnv(source: NodeJS.ProcessEnv): Record<string, string> {
	const kept: Record<string, string> = {};
	for (const [name, value] of Object.entries(source)) {
		if (value !== undefined && !isTerminalIdentity(name)) kept[name] = value;
	}
	return kept;
}
