// The slash commands a terminal main session offers (GET /api/chat/commands): the built-in list, then the repo's, the user's and the enabled
// plugins' skills (`<root>/skills/<name>/SKILL.md`) and commands (`<root>/commands/**/*.md`). Every name and description is untrusted text.
//
// The user's and the repo's skills folders are usually symbolic links (~/.claude/skills -> ~/.agents/skills, the repo's .claude/skills ->
// ../skills), which the no-follow readers of fs-safe.ts refuse. A link is followed here only when its real path is inside the repo, inside the
// Claude config folder, or inside the real path of the folder being listed; the file is then read with the capped reader on that real path.

import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { BUILT_IN_COMMANDS, SLASH_NAME_RE, parseFrontMatter, type SlashCommandKind } from '@agent-planner/core/domain/slash-commands.ts';
import { jsonObject, listField, objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { listDirNoFollow, readFileCapped, readJsonCapped } from '@agent-planner/core/storage/fs-safe.ts';
import type { ChatSlashCommand, ChatSlashCommandsPayload } from './types.ts';

const FRONT_MATTER_HEAD_BYTES = 16 * 1024;
const SETTINGS_MAX_BYTES = 256 * 1024;
const DIR_ENTRIES_MAX = 500;
const FOLDER_DEPTH_MAX = 3;
const COMMANDS_MAX = 1000;

export interface SlashCommandSources {
	/** The repo the session works in. */
	repoRoot: string;
	/** The Claude config folder (`~/.claude`, or CLAUDE_CONFIG_DIR). */
	claudeDir: string;
}

const isInside = (root: string, candidate: string): boolean => {
	const relative = path.relative(root, candidate);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** The real path of `candidate` when it is inside one of the real `roots`; null for a link out, a loop (ELOOP) or a missing path. */
function realPathInside(candidate: string, roots: readonly string[]): string | null {
	try {
		const real = realpathSync(candidate);
		return roots.some((root) => isInside(root, real)) ? real : null;
	} catch {
		return null;
	}
}

function realPathOf(candidate: string): string | null {
	try {
		return realpathSync(candidate);
	} catch {
		return null;
	}
}

const kindOfRealPath = (real: string): 'file' | 'dir' | 'other' => {
	try {
		const stat = lstatSync(real);
		return stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other';
	} catch {
		return 'other';
	}
};

interface Child {
	name: string;
	real: string;
	kind: 'file' | 'dir';
}

class Scan {
	readonly found: ChatSlashCommand[] = [];
	readonly names = new Set<string>();
	truncated = false;
	readonly #repoReal: string;
	readonly #claudeReal: string;
	readonly sources: SlashCommandSources;

	constructor(sources: SlashCommandSources) {
		this.sources = sources;
		this.#repoReal = realPathOf(sources.repoRoot) ?? path.resolve(sources.repoRoot);
		this.#claudeReal = realPathOf(sources.claudeDir) ?? path.resolve(sources.claudeDir);
	}

	get repoReal(): string {
		return this.#repoReal;
	}

	get claudeReal(): string {
		return this.#claudeReal;
	}

	add(command: ChatSlashCommand): void {
		if (this.names.has(command.name)) return;
		if (this.found.length >= COMMANDS_MAX) {
			this.truncated = true;
			return;
		}
		this.names.add(command.name);
		this.found.push(command);
	}

	/** The real path of a folder of commands or skills; `own` (the user's own config) may be a link anywhere, any other must stay inside `inside`. */
	rootOf(dir: string, inside: readonly string[] | 'own'): { real: string; allowed: string[] } | null {
		const real = inside === 'own' ? realPathOf(dir) : realPathInside(dir, inside);
		if (!real || kindOfRealPath(real) !== 'dir') return null;
		return { real, allowed: [this.#repoReal, this.#claudeReal, real] };
	}

	/** The files and folders of a real folder, a link followed only when its real path is inside `allowed`. */
	children(real: string, allowed: readonly string[]): Child[] {
		const { entries, truncated } = listDirNoFollow(real, DIR_ENTRIES_MAX);
		if (truncated) this.truncated = true;
		const out: Child[] = [];
		for (const entry of entries) {
			const target = entry.kind === 'other' ? realPathInside(path.join(real, entry.name), allowed) : path.join(real, entry.name);
			if (!target) continue;
			const kind = entry.kind === 'other' ? kindOfRealPath(target) : entry.kind;
			if (kind === 'file' || kind === 'dir') out.push({ name: entry.name, real: target, kind });
		}
		return out;
	}
}

/** The front matter of a markdown file (a link followed only inside `allowed`), or null when it is not a readable file. */
function readHead(file: string, allowed: readonly string[]) {
	const real = realPathInside(file, allowed);
	if (!real) return null;
	const read = readFileCapped(real, FRONT_MATTER_HEAD_BYTES, { part: 'head' });
	return read.status === 'read' ? parseFrontMatter(read.text) : null;
}

type Origin = Pick<ChatSlashCommand, 'source' | 'plugin'>;

const customCommand = (name: string, front: { description: string; argumentHint: string }, origin: 'skill' | 'command', where: Origin): ChatSlashCommand => ({
	name,
	description: front.description,
	argumentHint: front.argumentHint,
	kind: 'runs' satisfies SlashCommandKind,
	terminalOnly: false,
	origin,
	...where,
});

function scanSkills(scan: Scan, dir: string, inside: readonly string[] | 'own', where: Origin, prefix: string): void {
	const root = scan.rootOf(dir, inside);
	if (!root) return;
	for (const child of scan.children(root.real, root.allowed)) {
		if (child.kind !== 'dir') continue;
		const front = readHead(path.join(child.real, 'SKILL.md'), root.allowed);
		if (!front) continue;
		const name = SLASH_NAME_RE.test(front.name) ? front.name : child.name;
		if (SLASH_NAME_RE.test(name)) scan.add(customCommand(`${prefix}${name}`, front, 'skill', where));
	}
}

function scanCommands(scan: Scan, dir: string, inside: readonly string[] | 'own', where: Origin, prefix: string): void {
	const root = scan.rootOf(dir, inside);
	if (!root) return;
	const visited = new Set<string>([root.real]);
	const walk = (real: string, namespace: string[], depth: number): void => {
		for (const child of scan.children(real, root.allowed)) {
			if (child.kind === 'dir') {
				if (depth < FOLDER_DEPTH_MAX && SLASH_NAME_RE.test(child.name) && !visited.has(child.real)) {
					visited.add(child.real);
					walk(child.real, [...namespace, child.name], depth + 1);
				}
				continue;
			}
			if (!child.name.endsWith('.md')) continue;
			const own = child.name.slice(0, -'.md'.length);
			if (!SLASH_NAME_RE.test(own)) continue;
			const front = readHead(child.real, root.allowed);
			if (front) scan.add(customCommand(`${prefix}${[...namespace, own].join(':')}`, front, 'command', where));
		}
	};
	walk(root.real, [], 0);
}

/** The plugins the user, project and local settings enable: a later scope overrides an earlier one. Only `true` enables. */
function enabledPlugins(scan: Scan): string[] {
	const files = [path.join(scan.sources.claudeDir, 'settings.json'), path.join(scan.sources.repoRoot, '.claude', 'settings.json'), path.join(scan.sources.repoRoot, '.claude', 'settings.local.json')];
	const enabled = new Map<string, boolean>();
	for (const file of files) {
		const plugins = jsonObject(objectFields(readJsonCapped(file, SETTINGS_MAX_BYTES).value)?.enabledPlugins);
		for (const [key, value] of Object.entries(plugins ?? {})) enabled.set(key, value === true);
	}
	return [...enabled].filter(([, on]) => on).map(([key]) => key);
}

function scanPlugins(scan: Scan): void {
	const keys = enabledPlugins(scan);
	if (!keys.length) return;
	const installed = jsonObject(objectFields(readJsonCapped(path.join(scan.sources.claudeDir, 'plugins', 'installed_plugins.json'), SETTINGS_MAX_BYTES).value)?.plugins);
	if (!installed) return;
	const repoPaths = [path.resolve(scan.sources.repoRoot), scan.repoReal];
	for (const key of keys) {
		const plugin = key.split('@')[0] ?? '';
		if (!SLASH_NAME_RE.test(plugin)) continue;
		const installs = listField(installed[key]).flatMap((entry) => {
			const fields = objectFields(entry);
			if (!fields || typeof fields.installPath !== 'string') return [];
			const forRepo = fields.projectPath === undefined || (typeof fields.projectPath === 'string' && repoPaths.includes(path.resolve(fields.projectPath)));
			return forRepo ? [fields.installPath] : [];
		});
		const installPath = installs.at(-1);
		const root = installPath === undefined ? null : realPathInside(installPath, [scan.claudeReal]);
		if (!root) continue;
		const where: Origin = { source: 'plugin', plugin };
		scanSkills(scan, path.join(root, 'skills'), [scan.claudeReal], where, `${plugin}:`);
		scanCommands(scan, path.join(root, 'commands'), [scan.claudeReal], where, `${plugin}:`);
	}
}

/** What a terminal main session in `repoRoot` offers after a `/`. */
export function listSlashCommands(sources: SlashCommandSources): ChatSlashCommandsPayload {
	const scan = new Scan(sources);
	for (const command of BUILT_IN_COMMANDS) scan.add({ name: command.name, description: command.description, argumentHint: '', kind: command.kind, terminalOnly: command.terminalOnly, origin: 'built-in', source: 'built-in' });
	const repoClaude = path.join(sources.repoRoot, '.claude');
	scanSkills(scan, path.join(repoClaude, 'skills'), [scan.repoReal], { source: 'repo' }, '');
	scanCommands(scan, path.join(repoClaude, 'commands'), [scan.repoReal], { source: 'repo' }, '');
	scanSkills(scan, path.join(sources.claudeDir, 'skills'), 'own', { source: 'user' }, '');
	scanCommands(scan, path.join(sources.claudeDir, 'commands'), 'own', { source: 'user' }, '');
	scanPlugins(scan);
	return { commands: scan.found, truncated: scan.truncated };
}
