// The settings.local.json block this dashboard needs in a repo and the merge of it into what the file already holds, shared by init.ts's single-repo
// mode and the project setup (project-setup.ts: init.ts --project and the page's project form).

import { spawnSync } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { readFileCapped } from '../storage/fs-safe.ts';
import { listField, objectFields } from '../storage/json-fields.ts';

/** One hook command of Claude Code's settings: `bun "<hook script>"` with its timeout in seconds. */
export interface HookCommand {
	type: 'command';
	command: string;
	timeout: number;
}

/** One entry of an event's hook list in settings.local.json. */
export interface HookEntry {
	/** The tools a PreToolUse entry applies to (a Claude Code matcher); other events have none. */
	matcher?: string;
	hooks: HookCommand[];
}

/** The env and hooks this dashboard needs in a project's settings.local.json. */
export interface SettingsBlock {
	env: Record<string, string>;
	hooks: Record<string, HookEntry[]>;
}

/** A hook entry as a settings file on disk may hold it (any command, any other fields). */
export interface StoredHookEntry {
	hooks?: { command?: unknown }[];
}

/** An old dashboard hook command found in a settings file: replaced by the current one in place, or dropped (see upgradeOldHooks). */
export interface HookUpgrade {
	event: string;
	from: string;
	to: string;
	replaced: boolean;
}

/** What --write-settings changed: env keys set, hook events added, old hook commands upgraded, hook events left as they were. */
export interface MergeChanges {
	envSet: string[];
	hooksAdded: string[];
	hooksUpgraded: HookUpgrade[];
	hooksUnchanged: string[];
}

export const HOOK_SPECS: { event: string; script: string; timeout: number; matcher?: string }[] = [
	{ event: 'UserPromptSubmit', script: 'remind.ts', timeout: 5 },
	{ event: 'Stop', script: 'finish-check.ts', timeout: 10 },
	{ event: 'SessionStart', script: 'session-start.ts', timeout: 15 },
	{ event: 'SessionEnd', script: 'session-end.ts', timeout: 10 },
	{ event: 'PreCompact', script: 'pre-compact.ts', timeout: 10 },
	// The worktree pair replaces Claude Code's own `git worktree add` and remove: a create runs worktree-setup.ts (maybe a frozen install) and the web build.
	{ event: 'WorktreeCreate', script: 'worktree-create.ts', timeout: 600 },
	{ event: 'WorktreeRemove', script: 'worktree-remove.ts', timeout: 60 },
	// Asks once per project before an edit of a file in another listed project's repo (apps/hooks/other-project-guard.ts).
	{ event: 'PreToolUse', script: 'other-project-guard.ts', timeout: 5, matcher: 'Edit|Write|MultiEdit|NotebookEdit' },
];

/** The project's info/exclude file, or null when the project is not a git checkout. */
export function gitExcludeFile(projectDir: string): string | null {
	const result = spawnSync('git', ['-C', projectDir, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' });
	const printed = result.status === 0 ? result.stdout.trim() : '';
	return printed ? path.resolve(projectDir, printed) : null;
}

const EXCLUDE_CAP = 1024 * 1024;

/**
 * The text of a .git/info/exclude file, '' when it does not exist yet, or why it must not be touched: a symlink (an atomic write would replace
 * the file it points at, often one a dotfiles tool owns), not a regular file, or too large to read whole and so to rewrite without loss.
 */
export function readExclude(file: string): { text: string } | { problem: string } {
	const read = readFileCapped(file, EXCLUDE_CAP);
	if (read.status === 'read') return { text: read.text };
	if (read.status === 'missing') return { text: '' };
	return { problem: read.status === 'too-large' ? 'larger than 1 MB' : read.reason === 'a symlink' ? 'a symlink' : `not a regular file (${read.reason})` };
}

/** The link is ours when it resolves to the skill folder of this code. */
export function pointsAt(link: string, target: string): boolean {
	try {
		return realpathSync(link) === realpathSync(target);
	} catch {
		return false;
	}
}


export const currentHookCommand = (script: string): string => `bun "$AGENT_PLANNER_HOME/apps/hooks/${script}"`;

// Earlier versions ran the hooks from hooks/ at the top of the code repo: node on the .mjs files, then node or bun on the .ts files.
// Those files are gone, so these exact commands can only fail.
export function oldHookCommands(script: string): string[] {
	const stem = script.replace(/\.ts$/, '');
	return [`node "$AGENT_PLANNER_HOME/hooks/${stem}.mjs"`, `node "$AGENT_PLANNER_HOME/hooks/${stem}.ts"`, `bun "$AGENT_PLANNER_HOME/hooks/${stem}.ts"`];
}

/**
 * Why `existing` (a parsed settings.local.json) cannot take the dashboard block without losing or breaking something of the user's, or null:
 * an `env` or `hooks` that is not an object would be replaced, and a hook list of the dashboard's events that is not a list of
 * `{ hooks: [{ command }] }` entries cannot be appended to. Other keys and other events are left alone whatever they hold.
 */
export function settingsProblem(existing: unknown): string | null {
	const current = objectFields(existing);
	if (!current) return null;
	if (current.env !== undefined && !objectFields(current.env)) return 'an env that is not an object';
	if (current.hooks !== undefined && !objectFields(current.hooks)) return 'a hooks value that is not an object';
	const hooks = objectFields(current.hooks) ?? {};
	for (const { event } of HOOK_SPECS) {
		const stored = hooks[event];
		if (stored === undefined) continue;
		if (!Array.isArray(stored)) return `a ${event} hook list that is not a list`;
		for (const entry of stored) {
			const fields = objectFields(entry);
			if (!fields || (fields.hooks !== undefined && (!Array.isArray(fields.hooks) || fields.hooks.some((hook) => !objectFields(hook))))) return `a ${event} entry that is not an object with a list of hook objects`;
		}
	}
	return null;
}

const isList = (value: unknown): value is unknown[] => Array.isArray(value);

/**
 * Upgrades the dashboard's own old hook commands in a settings file's `hooks` (only an exact old command of the event's own script):
 * the hook keeps its place, timeout and other fields and gets the current command. When the event already runs the current command,
 * the old hook is dropped instead (two would run the hook twice), and so is an entry that holds nothing else. Every other hook and
 * entry stays as it is. The events it changes get new arrays; nothing passed in is modified. -> what it upgraded
 */
export function upgradeOldHooks(hooks: Record<string, unknown>): HookUpgrade[] {
	const upgrades: HookUpgrade[] = [];
	const commandsOf = (entry: unknown): unknown[] => listField(objectFields(entry)?.hooks).map((hook) => objectFields(hook)?.command);
	for (const { event, script } of HOOK_SPECS) {
		const entries = hooks[event];
		if (!isList(entries)) continue;
		const current = currentHookCommand(script);
		const old = oldHookCommands(script);
		let runsCurrent = entries.some((entry) => commandsOf(entry).includes(current));
		const foundBefore = upgrades.length;
		const kept: unknown[] = [];
		for (const entry of entries) {
			const fields = objectFields(entry);
			const list = fields?.hooks;
			if (!fields || !isList(list)) {
				kept.push(entry);
				continue;
			}
			const foundInEntry = upgrades.length;
			const keptHooks: unknown[] = [];
			for (const hook of list) {
				const hookFields = objectFields(hook);
				const command = hookFields?.command;
				if (typeof command !== 'string' || !old.includes(command)) {
					keptHooks.push(hook);
					continue;
				}
				upgrades.push({ event, from: command, to: current, replaced: !runsCurrent });
				if (!runsCurrent) keptHooks.push({ ...hookFields, command: current });
				runsCurrent = true;
			}
			if (upgrades.length === foundInEntry) kept.push(entry);
			else if (keptHooks.length) kept.push({ ...fields, hooks: keptHooks });
		}
		if (upgrades.length > foundBefore) hooks[event] = kept;
	}
	return upgrades;
}


export function settingsBlockFor({ homeDir, dataDir, port }: { homeDir: string; dataDir: string; port: string | undefined }): SettingsBlock {
	const env: Record<string, string> = { AGENT_PLANNER_HOME: homeDir, AGENT_PLANNER_DATA: dataDir };
	if (port) env.DASHBOARD_PORT = String(port);
	// A list other than the machine's (a test's, an eval's) follows the project's sessions, so what they add lands on the same list.
	if (process.env.AGENT_PLANNER_REGISTRY) env.AGENT_PLANNER_REGISTRY = path.resolve(process.env.AGENT_PLANNER_REGISTRY);
	const hooks: Record<string, HookEntry[]> = {};
	for (const { event, script, timeout, matcher } of HOOK_SPECS) {
		hooks[event] = [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: currentHookCommand(script), timeout }] }];
	}
	return { env, hooks };
}

/** Merges `block` into `existing` (a parsed settings.local.json, or {}): every existing key is kept, env keys
 * are set/updated, old dashboard hook commands are upgraded (upgradeOldHooks), and a hook is appended only when
 * the exact command is not already present for that event. */
export function mergeSettings(existing: unknown, block: SettingsBlock): { merged: Record<string, unknown> & { env: Record<string, unknown>; hooks: Record<string, unknown> }; changes: MergeChanges } {
	const current = objectFields(existing) ?? {};
	const merged = { ...current, env: { ...(objectFields(current.env) ?? {}) }, hooks: { ...(objectFields(current.hooks) ?? {}) } };
	// Upgraded first, so an upgraded command counts as present below and is not appended a second time.
	const hooksUpgraded = upgradeOldHooks(merged.hooks);
	const upgradedEvents = new Set(hooksUpgraded.map((upgrade) => upgrade.event));
	const changes: MergeChanges = { envSet: [], hooksAdded: [], hooksUpgraded, hooksUnchanged: [] };
	for (const [key, value] of Object.entries(block.env)) {
		merged.env[key] = value;
		changes.envSet.push(key);
	}
	for (const [event, entries] of Object.entries(block.hooks)) {
		const stored = merged.hooks[event];
		// Claude Code's own format: each entry is { hooks: [{ command, ... }] } (callers check settingsProblem first).
		const existingEntries = Array.isArray(stored) ? (stored as StoredHookEntry[]) : [];
		// Callers refuse what settingsProblem names; an entry that slips through is kept as it is and counts as holding no command.
		const existingCommands = existingEntries.flatMap((entry) => listField(objectFields(entry)?.hooks).map((h) => objectFields(h)?.command));
		const newEntries = entries.filter((entry) => !entry.hooks.every((h) => existingCommands.includes(h.command)));
		merged.hooks[event] = newEntries.length ? [...existingEntries, ...newEntries] : existingEntries;
		if (newEntries.length) changes.hooksAdded.push(event);
		else if (!upgradedEvents.has(event)) changes.hooksUnchanged.push(event);
	}
	return { merged, changes };
}

/**
 * Where a repo's skill links really land, relative to the repo, which is the path its exclude lines must name: `.claude/skills`, or the folder
 * it links to when it is a symlink into the repo (a repo that keeps its skills in a tracked folder of its own, such as `.agents/skills`, where
 * a `.claude/skills/<name>` exclude line would not match). null when it links outside the repo.
 */
export function skillsFolderInRepo(repoDir: string): string | null {
	const skills = path.join(repoDir, '.claude', 'skills');
	try {
		if (!lstatSync(skills).isSymbolicLink()) return path.join('.claude', 'skills');
	} catch {
		return path.join('.claude', 'skills');
	}
	let relative: string;
	try {
		relative = path.relative(realpathSync(repoDir), realpathSync(skills));
	} catch {
		return null;
	}
	return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : null;
}
