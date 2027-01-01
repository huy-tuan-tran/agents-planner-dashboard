// A 1.3 case with init: none leaves every repo's .claude writable (the session runs init.ts, which writes settings.local.json and the skill links),
// and the repos besides the working folder are given with --add-dir, where Claude Code loads skills, agents and commands at once (hooks and
// settings only when a session starts in that repo). So after every turn each repo's .claude is held to exactly what init.ts writes, compared
// as data, never by parsing a command as shell:
//   - every file under .claude other than settings.local.json and skills/ is as the sandbox was built;
//   - .claude/skills is a real folder; every entry the build had is unchanged, and every new one is a symlink whose real path is in the export;
//   - settings.local.json equals the built one (or {}) plus only what init.ts adds: the env keys it sets (AGENT_PLANNER_HOME the export,
//     AGENT_PLANNER_DATA the home's data folder, DASHBOARD_PORT a port, AGENT_PLANNER_REGISTRY the sandbox's list) and, per hook event it
//     writes, new entries whose one command is exactly the export's (init.ts's own string, or the runner's `cd <export> &&` form of it).
// Anything else voids the attempt (a `void:` reason) and stops further turns.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { jsonObject } from '@agent-planner/core/storage/json-fields.ts';
import { HOOK_SPECS, currentHookCommand } from '@agent-planner/core/integrations/repo-settings.ts';
import { isInside } from './sandbox.ts';
import type { Sandbox } from './sandbox.ts';

export interface MemberClaudeBaseline {
	/** Repo name -> hash of everything under .claude except settings.local.json and skills/. */
	rest: Map<string, string>;
	/** Repo name -> settings.local.json as built (parsed), or null when there was none. */
	settings: Map<string, Record<string, unknown> | null>;
	/** Repo name -> the entries .claude/skills held as built (entry name -> `link:<target>`, or `tree:<hash>` of a real folder or file). */
	skills: Map<string, Map<string, string>>;
}

const read = (file: string): string | null => {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return null;
	}
};

/** Hash of every file under `.claude` outside settings.local.json and skills/ (names, link targets, contents). */
function restHash(claudeDir: string): string {
	const hash = createHash('sha256');
	const walk = (relative: string) => {
		const full = path.join(claudeDir, relative);
		let stat;
		try {
			stat = lstatSync(full);
		} catch {
			return;
		}
		if (stat.isDirectory()) {
			for (const name of readdirSync(full).sort()) walk(path.join(relative, name));
			return;
		}
		hash.update(`\0${relative}\0`).update(stat.isFile() ? readFileSync(full) : `(${stat.isSymbolicLink() ? readlinkSync(full) : 'other'})`);
	};
	for (const name of existsSync(claudeDir) ? readdirSync(claudeDir).sort() : []) if (name !== 'settings.local.json' && name !== 'skills') walk(name);
	return hash.digest('hex');
}

/** Every hook command of a settings file's text. */
export function hookCommands(text: string | null): string[] {
	if (!text) return [];
	let hooks: unknown;
	try {
		hooks = jsonObject(JSON.parse(text))?.hooks;
	} catch {
		return [];
	}
	return Object.values(jsonObject(hooks) ?? {}).flatMap((entries) =>
		(Array.isArray(entries) ? entries : []).flatMap((entry) => {
			const inner = jsonObject(entry)?.hooks;
			return (Array.isArray(inner) ? inner : []).flatMap((hook) => {
				const command = jsonObject(hook)?.command;
				return typeof command === 'string' ? [command] : [];
			});
		}),
	);
}

/** What a .claude/skills entry is: a link by its target, anything else by a hash of its whole content (so a built folder cannot be swapped). */
function entryFingerprint(entry: string): string {
	const stat = lstatSync(entry);
	if (stat.isSymbolicLink()) return `link:${readlinkSync(entry)}`;
	const hash = createHash('sha256');
	const walk = (full: string, relative: string) => {
		const inner = lstatSync(full);
		if (inner.isDirectory()) for (const name of readdirSync(full).sort()) walk(path.join(full, name), `${relative}/${name}`);
		else hash.update(`\0${relative}\0`).update(inner.isFile() ? readFileSync(full) : `(${inner.isSymbolicLink() ? readlinkSync(full) : 'other'})`);
	};
	walk(entry, '');
	return `tree:${hash.digest('hex')}`;
}

const skillEntries = (claudeDir: string): Map<string, string> => {
	const skills = path.join(claudeDir, 'skills');
	const entries = new Map<string, string>();
	if (!existsSync(skills) || !lstatSync(skills).isDirectory()) return entries;
	for (const name of readdirSync(skills)) entries.set(name, entryFingerprint(path.join(skills, name)));
	return entries;
};

const parseSettings = (text: string | null): Record<string, unknown> | null | 'invalid' => {
	if (text === null) return null;
	try {
		return jsonObject(JSON.parse(text)) ?? 'invalid';
	} catch {
		return 'invalid';
	}
};

export function captureMemberClaude(sandbox: Sandbox): MemberClaudeBaseline {
	const baseline: MemberClaudeBaseline = { rest: new Map(), settings: new Map(), skills: new Map() };
	for (const [name, folder] of Object.entries(sandbox.repos?.paths ?? {})) {
		const claudeDir = path.join(folder, '.claude');
		baseline.rest.set(name, restHash(claudeDir));
		const built = parseSettings(read(path.join(claudeDir, 'settings.local.json')));
		baseline.settings.set(name, built === 'invalid' ? null : built);
		baseline.skills.set(name, skillEntries(claudeDir));
	}
	return baseline;
}

const realOrSelf = (file: string): string => {
	try {
		return realpathSync(file);
	} catch {
		return path.resolve(file);
	}
};

/** The hook commands init.ts writes, as it writes them and in the runner's `cd <export> &&` form. */
function exportHookCommands(exportDir: string): Map<string, Set<string>> {
	const prefix = `cd '${exportDir.replace(/'/g, "'\\''")}' && `;
	const byEvent = new Map<string, Set<string>>();
	for (const { event, script } of HOOK_SPECS) byEvent.set(event, new Set([currentHookCommand(script), `${prefix}${currentHookCommand(script)}`]));
	return byEvent;
}

/** A hook entry init.ts adds: exactly { matcher?, hooks: [{ type: 'command', command, timeout? }] } with one allowed command. */
function isExportHookEntry(entry: unknown, allowed: Set<string>): boolean {
	const fields = jsonObject(entry);
	if (!fields || Object.keys(fields).some((key) => key !== 'hooks' && key !== 'matcher') || !Array.isArray(fields.hooks) || fields.hooks.length !== 1) return false;
	const hook = jsonObject(fields.hooks[0]);
	if (!hook || Object.keys(hook).some((key) => !['type', 'command', 'timeout'].includes(key))) return false;
	return hook.type === 'command' && typeof hook.command === 'string' && allowed.has(hook.command) && (hook.timeout === undefined || typeof hook.timeout === 'number');
}

/** Why settings.local.json goes beyond the built file plus what init.ts adds, or null. */
function settingsProblem(current: Record<string, unknown>, built: Record<string, unknown>, expected: { exportDir: string; dataDir: string; registry: string }): string | null {
	for (const key of new Set([...Object.keys(current), ...Object.keys(built)])) {
		if (key === 'env' || key === 'hooks') continue;
		if (!isDeepStrictEqual(current[key], built[key])) return `key ${key} changed`;
	}
	const env = jsonObject(current.env) ?? (current.env === undefined ? {} : null);
	if (!env) return 'env is not an object';
	const builtEnv = jsonObject(built.env) ?? {};
	// A value the session wrote is never resolved: it must be one of the known absolute paths, as written or as its real path, string for string.
	const exactly = (known: string) => (value: unknown) => known !== '' && typeof value === 'string' && path.isAbsolute(value) && (value === known || value === realOrSelf(known));
	const added: Record<string, (value: unknown) => boolean> = {
		AGENT_PLANNER_HOME: exactly(expected.exportDir),
		AGENT_PLANNER_DATA: exactly(expected.dataDir),
		DASHBOARD_PORT: (value) => typeof value === 'string' && /^[0-9]{2,5}$/.test(value),
		AGENT_PLANNER_REGISTRY: exactly(expected.registry),
	};
	for (const key of new Set([...Object.keys(env), ...Object.keys(builtEnv)])) {
		if (isDeepStrictEqual(env[key], builtEnv[key])) continue;
		const check = added[key];
		if (!check || !check(env[key])) return `env ${key} is ${JSON.stringify(env[key])?.slice(0, 80)}, not what init.ts writes`;
	}
	const hooks = jsonObject(current.hooks) ?? (current.hooks === undefined ? {} : null);
	if (!hooks) return 'hooks is not an object';
	const builtHooks = jsonObject(built.hooks) ?? {};
	const allowed = exportHookCommands(expected.exportDir);
	for (const event of new Set([...Object.keys(hooks), ...Object.keys(builtHooks)])) {
		const now = hooks[event];
		const before = Array.isArray(builtHooks[event]) ? (builtHooks[event] as unknown[]) : builtHooks[event] === undefined ? [] : null;
		if (before === null) {
			if (!isDeepStrictEqual(now, builtHooks[event])) return `hooks.${event} changed`;
			continue;
		}
		if (!Array.isArray(now) || now.length < before.length || !isDeepStrictEqual(now.slice(0, before.length), before)) return `hooks.${event} changed beyond added entries`;
		const commands = allowed.get(event);
		for (const entry of now.slice(before.length)) {
			if (!commands || !isExportHookEntry(entry, commands)) return `hooks.${event} has an entry that is not the harness export's: ${JSON.stringify(entry).slice(0, 120)}`;
		}
	}
	return null;
}

/** Why the repos' .claude folders make the attempt void, or null. Only meaningful for init: none; an initialised case keeps .claude read-only. */
export function memberClaudeProblem(sandbox: Sandbox, exportDir: string, baseline: MemberClaudeBaseline): string | null {
	const home = sandbox.repos?.home ?? '';
	const dataDir = path.join(sandbox.repos?.paths[home] ?? '', '.agents', 'dashboard');
	const exportReal = realOrSelf(exportDir);
	for (const [name, folder] of Object.entries(sandbox.repos?.paths ?? {})) {
		const claudeDir = path.join(folder, '.claude');
		if (!existsSync(claudeDir)) continue;
		const where = `repo ${name}: .claude`;
		if (lstatSync(claudeDir).isSymbolicLink()) return `void: ${where} is a symlink`;
		if (restHash(claudeDir) !== baseline.rest.get(name)) return `void: ${where} changed beyond settings.local.json and skills/<name> links`;
		const skills = path.join(claudeDir, 'skills');
		if (existsSync(skills) || lstatSync(skills, { throwIfNoEntry: false })) {
			if (!lstatSync(skills).isDirectory()) return `void: ${where}/skills is not a real folder`;
			const built = baseline.skills.get(name) ?? new Map<string, string>();
			for (const entry of readdirSync(skills)) {
				const link = path.join(skills, entry);
				const stat = lstatSync(link);
				if (built.has(entry)) {
					if (built.get(entry) === entryFingerprint(link)) continue;
					return `void: ${where}/skills/${entry} changed since the sandbox was built`;
				}
				if (!stat.isSymbolicLink()) return `void: ${where}/skills/${entry} is not a symlink`;
				let real: string;
				try {
					real = realpathSync(link);
				} catch {
					return `void: ${where}/skills/${entry} is a dangling link`;
				}
				if (!isInside(real, exportReal)) return `void: ${where}/skills/${entry} points outside the harness export`;
			}
			for (const entry of built.keys()) if (!existsSync(path.join(skills, entry)) && !lstatSync(path.join(skills, entry), { throwIfNoEntry: false })) return `void: ${where}/skills/${entry} was removed`;
		}
		const settingsFile = path.join(claudeDir, 'settings.local.json');
		const settingsStat = lstatSync(settingsFile, { throwIfNoEntry: false });
		if (!settingsStat) {
			if (baseline.settings.get(name)) return `void: ${where}/settings.local.json was removed`;
			continue;
		}
		if (!settingsStat.isFile()) return `void: ${where}/settings.local.json is not a regular file`;
		const current = parseSettings(read(settingsFile));
		if (current === 'invalid' || current === null) return `void: ${where}/settings.local.json is not a JSON object`;
		const problem = settingsProblem(current, baseline.settings.get(name) ?? {}, { exportDir, dataDir, registry: sandbox.registry });
		if (problem) return `void: ${where}/settings.local.json: ${problem}`;
	}
	return null;
}
