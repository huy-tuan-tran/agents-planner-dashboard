// What Claude Code offers a main session after a `/`: its built-in commands, each with the kind that says what typing it does. The user's
// and the repo's skills and commands, and the enabled plugins', are read from disk by apps/server/src/slash-commands.ts.

/** What a command does when typed: it runs and answers, it opens a menu in the terminal, or it starts or ends the session under another id. */
export type SlashCommandKind = 'runs' | 'menu' | 'session';

export interface BuiltInSlashCommand {
	/** Without the slash. */
	name: string;
	description: string;
	kind: SlashCommandKind;
	/** A chat session refuses it: it changes the session id or its settings, or needs the terminal's own screens. /clear and /resume are not:
	 * a chat session's page runs them itself (CHAT_SESSION_COMMANDS). */
	terminalOnly: boolean;
}

const builtIn = (name: string, kind: SlashCommandKind, description: string, terminalOnly = false): BuiltInSlashCommand => ({ name, description, kind, terminalOnly });

// The terminal-only ones come first, in the order the plan listed them (plus /exit and /quit); /clear and /resume stay among them, though a
// chat session's page runs them.
export const BUILT_IN_COMMANDS: readonly BuiltInSlashCommand[] = [
	builtIn('config', 'menu', 'Open the settings', true),
	builtIn('permissions', 'menu', 'Manage what tools may run without asking', true),
	builtIn('login', 'menu', 'Sign in with another account', true),
	builtIn('logout', 'runs', 'Sign out', true),
	builtIn('clear', 'session', 'Start a new conversation with an empty context'),
	builtIn('resume', 'session', 'Resume another conversation'),
	builtIn('branch', 'session', 'Branch the conversation into a new session', true),
	builtIn('rewind', 'menu', 'Go back to an earlier point of the conversation', true),
	builtIn('mcp', 'menu', 'Manage MCP servers', true),
	builtIn('exit', 'runs', 'Leave Claude Code', true),
	builtIn('quit', 'runs', 'Leave Claude Code', true),
	builtIn('compact', 'runs', 'Summarize the conversation to free context'),
	builtIn('cost', 'runs', 'Show the cost and duration of this session'),
	builtIn('context', 'runs', 'Show what fills the context'),
	builtIn('status', 'menu', 'Show the version, model, account and connections'),
	builtIn('model', 'menu', 'Choose the model'),
	builtIn('agents', 'menu', 'Manage subagents'),
	builtIn('hooks', 'menu', 'See the configured hooks'),
	builtIn('memory', 'menu', 'Edit the memory files'),
	builtIn('help', 'menu', 'Show the commands'),
	builtIn('doctor', 'menu', 'Check the installation'),
	builtIn('init', 'runs', 'Write a CLAUDE.md for this repo'),
	builtIn('review', 'runs', 'Review a pull request'),
	builtIn('add-dir', 'runs', 'Add a working folder'),
	builtIn('export', 'menu', 'Export the conversation'),
	builtIn('theme', 'menu', 'Change the colour theme'),
	builtIn('vim', 'runs', 'Switch the editing mode'),
];

/** The names (no slash) a chat session refuses. */
export const TERMINAL_ONLY_COMMANDS: readonly string[] = BUILT_IN_COMMANDS.filter((command) => command.terminalOnly).map((command) => command.name);

/**
 * The session commands a chat session's page runs itself instead of sending them: /clear (POST /api/chat/clear) and /resume (its picker, then
 * POST /api/chat/resume-conversation). Typed as a message they would change the session id behind the dashboard's back, so the server still
 * refuses them as text (apps/server/src/addons/chat-engine/chat-host/protocol.ts).
 */
export const CHAT_SESSION_COMMANDS: readonly string[] = ['clear', 'resume'];

/**
 * The commands the Brainstorm session's chat (the Sessions tab) runs, as the user's own typed command in its box (2026-12-09: "allow Brainstorm session to /clear /compact
 * its context"): `/clear` restarts the session with an empty context (`POST /api/ask/control {action: clear}`) and `/compact` has it compact its context
 * (`{action: compact}`); `/model <name>` and `/effort <level>` save the project's choice (`{action: settings}`, ask-settings.ts). None is ever sent as text: the page runs them, and a message is never read as one.
 */
export const ASK_SESSION_COMMANDS: readonly { name: string; description: string }[] = [
	{ name: 'clear', description: 'Start the Brainstorm session again with an empty context' },
	{ name: 'compact', description: "Compact the Brainstorm session's context to free room" },
	{ name: 'model', description: "/model <default|fable|opus|sonnet|haiku>: the Brainstorm session's model, kept for this project" },
	{ name: 'effort', description: "/effort <default|low|medium|high|xhigh|max>: the Brainstorm session's effort, kept for this project" },
];

/** A skill the Brainstorm session chat's `/` menu lists: its folder name and the front matter's description. */
export interface AskSkill {
	name: string;
	description: string;
}

/** The `/` menu of the Brainstorm session chat: its own commands, then the skills found (a skill named like a command is left out: the command wins). */
export function askMenuCommands(skills: readonly AskSkill[]): { name: string; description: string; argumentHint: string }[] {
	const commands = ASK_SESSION_COMMANDS.map((command) => ({ name: command.name, description: command.description, argumentHint: '' }));
	const taken = new Set([...BUILT_IN_COMMANDS.map((command) => command.name), ...commands.map((command) => command.name)]);
	return [...commands, ...skills.filter((skill) => !taken.has(skill.name)).map((skill) => ({ name: skill.name, description: skill.description || 'A skill: the dashboard adds its instructions to your message', argumentHint: '' }))];
}

/**
 * Whether a message typed into a terminal session starts a built-in command that opens a menu. The skills and commands read from disk
 * (apps/server/src/slash-commands.ts) are all 'runs', and a built-in name wins over a file of the same name there, so this list alone decides.
 */
export function isMenuCommandText(text: string): boolean {
	const name = /^\s*\/([A-Za-z][\w-]*)/.exec(text)?.[1]?.toLowerCase();
	return name !== undefined && BUILT_IN_COMMANDS.some((command) => command.kind === 'menu' && command.name === name);
}

/** One name of a skill, command or plugin: letters, digits, `.`, `_` and `-`, so it is safe to show after a slash and never a path. */
export const SLASH_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface FrontMatter {
	name: string;
	description: string;
	argumentHint: string;
}

const FRONT_MATTER_BLOCK_RE = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const TOP_LEVEL_KEY_RE = /^([A-Za-z][\w-]*)[ \t]*:[ \t]*(.*)$/;
const FIELD_MAX = 300;

/** Untrusted text made safe to show: control characters become spaces, runs of space collapse, the length is capped. */
export function cleanText(text: string): string {
	return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/ {2,}/g, ' ').trim().slice(0, FIELD_MAX);
}

function scalar(raw: string): string {
	const text = raw.trim();
	const quote = text[0];
	if ((quote === '"' || quote === "'") && text.length >= 2 && text.endsWith(quote)) return text.slice(1, -1);
	return text;
}

/**
 * The `name`, `description` and `argument-hint` of a file's front matter. Only top-level `key: value` lines count: a nested map (an indented
 * key) never gives a field, a quoted value loses its quotes, and a `>` or `|` block takes its indented lines. A file with no front matter, or
 * one that never closes, gives empty fields.
 */
export function parseFrontMatter(text: string): FrontMatter {
	const found: FrontMatter = { name: '', description: '', argumentHint: '' };
	const block = FRONT_MATTER_BLOCK_RE.exec(text)?.[1];
	if (block === undefined) return found;
	const lines = block.split(/\r?\n/);
	for (let index = 0; index < lines.length; index++) {
		const match = TOP_LEVEL_KEY_RE.exec(lines[index] ?? '');
		if (!match) continue;
		const key = match[1];
		let value = scalar(match[2] ?? '');
		if (/^[>|][+-]?$/.test(value)) {
			const folded: string[] = [];
			while (/^[ \t]+\S/.test(lines[index + 1] ?? '')) folded.push((lines[++index] ?? '').trim());
			value = folded.join(' ');
		}
		if (key === 'name') found.name = cleanText(value);
		else if (key === 'description') found.description = cleanText(value);
		else if (key === 'argument-hint') found.argumentHint = cleanText(value);
	}
	return found;
}
