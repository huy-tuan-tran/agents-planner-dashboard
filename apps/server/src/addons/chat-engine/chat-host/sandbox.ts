// The sandbox a chat session's commands run in (decided with the user on 2026-11-25). The guard hook only reads a tool call's text, so a
// script that builds the dashboard's address at run time gets past it; Claude Code's sandbox makes the chat hosts' sockets and the
// filesystem a real boundary for the session's Bash. What it allows, and why each setting below is set as it is, is in
// specs/core/terminal-and-chat.md, "The chat session's sandbox".

import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ChatSandbox {
	enabled: true;
	failIfUnavailable: true;
	autoAllowBashIfSandboxed: false;
	allowUnsandboxedCommands: false;
	network: { allowLocalBinding: true; allowAllUnixSockets: false };
	filesystem: { denyRead: string[]; denyWrite: string[]; /** Folders its commands may write besides the working folder (the Brainstorm session: its project's data folder, for ask-card.ts). */ allowWrite?: string[] };
}

/**
 * The sandbox settings for a chat session whose host keeps its sockets and records in `chatHostsDir`; `privateFiles` (the network view's
 * setting and token) are neither read nor written either.
 */
export function chatSandbox(chatHostsDir: string, privateFiles: readonly string[] = [], allowWrite: readonly string[] = []): ChatSandbox {
	return {
		enabled: true,
		failIfUnavailable: true,
		autoAllowBashIfSandboxed: false,
		allowUnsandboxedCommands: false,
		network: { allowLocalBinding: true, allowAllUnixSockets: false },
		filesystem: { denyRead: [chatHostsDir, ...privateFiles], denyWrite: [chatHostsDir, ...privateFiles], ...(allowWrite.length ? { allowWrite: [...allowWrite] } : {}) },
	};
}

/** One ask rule per command the user's settings exclude from the sandbox (`docker:*` becomes `Bash(docker:*)`). */
export function excludedCommandAskRules(userSettings: unknown): string[] {
	const sandbox = userSettings !== null && typeof userSettings === 'object' ? (userSettings as { sandbox?: unknown }).sandbox : undefined;
	const excluded = sandbox !== null && typeof sandbox === 'object' ? (sandbox as { excludedCommands?: unknown }).excludedCommands : undefined;
	if (!Array.isArray(excluded)) return [];
	const rules = excluded.flatMap((entry) => (typeof entry === 'string' && entry.trim() ? [/^Bash\(.*\)$/.test(entry.trim()) ? entry.trim() : `Bash(${entry.trim()})`] : []));
	return [...new Set(rules)];
}

const readJson = (file: string): unknown => {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return null;
	}
};

/** The user's Claude Code settings (`$CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`), or null when unreadable. */
export function readUserClaudeSettings(env: NodeJS.ProcessEnv = process.env): unknown {
	return readJson(path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json'));
}

/** Every settings file a chat session in `projectDir` loads (user, project, local): each one's commands excluded from the sandbox become ask rules. */
export function sessionSettingsSources(projectDir: string, env: NodeJS.ProcessEnv = process.env): unknown[] {
	return [readUserClaudeSettings(env), readJson(path.join(projectDir, '.claude', 'settings.json')), readJson(path.join(projectDir, '.claude', 'settings.local.json'))];
}
