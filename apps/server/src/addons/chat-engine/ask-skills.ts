// Skills in the Brainstorm session chat (the user's choice, 2026-12-15: "Build the skill expansion plus the orientation line without eval"). The session starts with no settings
// sources, so Claude Code loads no skill and the Skill tool is not allowed. When the USER's own chat message starts with `/<name>`, the server (not the session) reads
// `<name>/SKILL.md` and adds its instructions after the typed words; the session applies them with its own tools and limits. Only that one file is read, only after the user's typed
// slash, and a message of the main session, a card's question or a comment never reaches this module. Pure of the dashboard's context: the caller names the folders.

import { realpathSync } from 'node:fs';
import path from 'node:path';
import { skillExpansionHeader } from '@agent-planner/core/domain/ask-prompt.ts';
import { namesSecret } from '@agent-planner/core/domain/secret-names.ts';
import { ASK_SESSION_COMMANDS, BUILT_IN_COMMANDS, parseFrontMatter } from '@agent-planner/core/domain/slash-commands.ts';
import { listDirNoFollow, readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';

/** A skill's folder name as the session chat takes it: lower case letters, digits and `-`. */
export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** The most bytes of one SKILL.md the server adds to a message. */
export const SKILL_MAX_BYTES = 32 * 1024;
const SKILLS_LISTED_MAX = 200;
const FRONT_MATTER_FRONT = /^﻿?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

export interface SkillSources {
	/** The project's repos, the home repo first: each is searched in `<path>/.claude/skills/`, after the user's folder. */
	repos: readonly { name: string; path: string }[];
	/** The Claude config folder (`~/.claude`, or CLAUDE_CONFIG_DIR): searched in `<dir>/skills/` FIRST, so a repo cannot shadow the user's own skill of the same name. */
	claudeDir: string;
}

/** The names of the commands the chat runs itself or Claude Code has built in: a skill of the same name never wins over them. */
const BUILT_IN_NAMES: ReadonlySet<string> = new Set([...BUILT_IN_COMMANDS.map((command) => command.name), ...ASK_SESSION_COMMANDS.map((command) => command.name)]);

/** The skill a typed message names at its start: `/<name>` then optional arguments. null for anything else (also a built-in name, or a name the pattern refuses). */
export function skillCommandOf(text: string): { name: string; args: string } | null {
	const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
	const name = match?.[1];
	if (name === undefined || !SKILL_NAME_RE.test(name) || BUILT_IN_NAMES.has(name)) return null;
	return { name, args: (match?.[2] ?? '').trim() };
}

const realOf = (candidate: string): string | null => {
	try {
		return realpathSync(candidate);
	} catch {
		return null;
	}
};

const isInside = (root: string, candidate: string): boolean => {
	const relative = path.relative(root, candidate);
	return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** The skills folders in search order: the user's own first (a link may go anywhere but a secret), then each repo's `.claude/skills` (a link must stay inside the repo). */
interface Root {
	real: string;
	/** The repo's name (its links must stay inside it), or null for the user's own folder. */
	repo: string | null;
}

function skillRoots(sources: SkillSources): Root[] {
	const roots: Root[] = [];
	const userReal = realOf(path.join(sources.claudeDir, 'skills'));
	if (userReal !== null && !namesSecret(userReal)) roots.push({ real: userReal, repo: null });
	for (const repo of sources.repos) {
		const repoReal = realOf(repo.path);
		const real = repoReal === null ? null : realOf(path.join(repo.path, '.claude', 'skills'));
		if (repoReal !== null && real !== null && isInside(repoReal, real)) roots.push({ real, repo: repo.name });
	}
	return roots;
}

/** The real path of `<root>/<name>/SKILL.md` when it is a file the chat may read, else null. */
function skillFile(root: Root, name: string): string | null {
	const real = realOf(path.join(root.real, name, 'SKILL.md'));
	if (real === null || namesSecret(real)) return null;
	return root.repo === null || isInside(root.real, real) ? real : null;
}

/** Whose skill a root holds, as the header and the menu say it. */
const originOf = (root: Root): string => (root.repo === null ? "the user's own skill" : `a skill from repo ${root.repo}`);

export type SkillExpansion = { kind: 'none' } | { kind: 'expanded'; name: string; file: string; origin: string; expansion: string } | { kind: 'error'; error: string };

/**
 * The expansion for a message the user typed: `none` when it names no skill that exists (the message goes as typed), `expanded` with the text to add after it,
 * or `error` when the skill file is over the cap or cannot be read.
 */
export function expandSkill(typed: string, sources: SkillSources): SkillExpansion {
	const command = skillCommandOf(typed);
	if (!command) return { kind: 'none' };
	for (const root of skillRoots(sources)) {
		const file = skillFile(root, command.name);
		if (file === null) continue;
		const read = readFileCapped(file, SKILL_MAX_BYTES);
		if (read.status === 'too-large') return { kind: 'error', error: `the skill /${command.name} is ${Math.round(read.size / 1024)} KB, over the ${SKILL_MAX_BYTES / 1024} KB the chat adds to a message: shorten its SKILL.md or send the message without it` };
		if (read.status !== 'read') return { kind: 'error', error: `the skill /${command.name} could not be read (${read.status === 'refused' ? read.reason : read.status})` };
		const body = read.text.replace(FRONT_MATTER_FRONT, '').trim();
		const origin = originOf(root);
		const expansion = `${skillExpansionHeader(command.name, file, origin)}\n\n${body}${command.args ? `\n\nARGUMENTS: ${command.args}` : ''}`;
		return { kind: 'expanded', name: command.name, file, origin, expansion };
	}
	return { kind: 'none' };
}

export interface ListedSkill {
	name: string;
	description: string;
}

/** The skills the `/` menu lists: each folder of the roots holding a SKILL.md, the user's winning over a repo's, a repo's skill marked with its repo, a built-in name left out, with its front matter's description. */
export function listAskSkills(sources: SkillSources): ListedSkill[] {
	const found = new Map<string, ListedSkill>();
	for (const root of skillRoots(sources)) {
		for (const entry of listDirNoFollow(root.real, SKILLS_LISTED_MAX).entries) {
			if (found.size >= SKILLS_LISTED_MAX) return [...found.values()];
			if (found.has(entry.name) || !SKILL_NAME_RE.test(entry.name) || BUILT_IN_NAMES.has(entry.name)) continue;
			const file = skillFile(root, entry.name);
			if (file === null) continue;
			const head = readFileCapped(file, 16 * 1024, { part: 'head' });
			if (head.status !== 'read') continue;
			const described = parseFrontMatter(head.text).description;
			found.set(entry.name, { name: entry.name, description: root.repo === null ? described : `${described} (repo ${root.repo})`.trim() });
		}
	}
	return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}
