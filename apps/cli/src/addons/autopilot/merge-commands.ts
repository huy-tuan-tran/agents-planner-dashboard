// The commands merge.ts runs on the merged tree (specs/addons/autopilot.md, "The commands of a merge"): typecheck, tests, build, and the optional install
// and check. Today's defaults are `bun run typecheck`, `bun run test:changed --since <first parent>` and `bun run build`; a repo that uses another runner,
// or has no `test:changed`, is read from the project's `merge` settings (project.json, per repo name) and from the merged tree's own package.json and lockfile.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { projectRepos, repoContaining } from '@agent-planner/core/storage/project-repos.ts';
import { readProjectMergeField } from '@agent-planner/core/storage/projects.ts';

export const RUNNERS = ['bun', 'pnpm', 'npm'] as const;
export type Runner = (typeof RUNNERS)[number];

/** One repo's `merge` entry of project.json. A command is words split on spaces (no shell); `{base}` is the merge's first parent. */
export interface MergeSettings {
	runner?: Runner;
	install?: string;
	typecheck?: string;
	test?: string;
	build?: string;
	check?: string;
}

const COMMAND_KEYS = ['install', 'typecheck', 'test', 'build', 'check'] as const;
const MAX_COMMAND_CHARS = 300;
const LOCKFILES: readonly (readonly [string, Runner])[] = [['pnpm-lock.yaml', 'pnpm'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']];
/** The lockfile names, for "did the merge change one" (git diff --name-only). */
export const LOCKFILE_NAMES: readonly string[] = LOCKFILES.map(([file]) => file);

type SettingsRead = { ok: true; settings: MergeSettings | undefined } | { ok: false; message: string };

/** The settings of the repo at `repoDir` in the project `projectId` (`merge.<repo name>` of project.json): undefined when there are none, a message when they are malformed (merge.ts refuses before git). */
export function mergeSettingsOf(base: string, projectId: string, repoDir: string, env: NodeJS.ProcessEnv = process.env): SettingsRead {
	if (!projectId) return { ok: true, settings: undefined };
	const all = objectFields(readProjectMergeField(base, projectId));
	if (!all) return { ok: true, settings: undefined };
	const repo = repoContaining(projectRepos(projectId, base, env), repoDir);
	const entry = repo ? all[repo.name] : undefined;
	if (entry === undefined) return { ok: true, settings: undefined };
	const where = `project ${projectId}'s merge.${repo?.name} in project.json`;
	const fields = objectFields(entry);
	if (!fields || Array.isArray(entry)) return { ok: false, message: `${where} must be an object with runner, install, typecheck, test, build or check` };
	const settings: MergeSettings = {};
	for (const [key, value] of Object.entries(fields)) {
		if (key === 'runner') {
			if (!RUNNERS.some((runner) => runner === value)) return { ok: false, message: `${where}: runner must be one of ${RUNNERS.join(', ')}` };
			settings.runner = value as Runner;
			continue;
		}
		const commandKey = COMMAND_KEYS.find((name) => name === key);
		if (!commandKey) return { ok: false, message: `${where} has an unknown key "${key}" (runner, install, typecheck, test, build, check)` };
		if (typeof value !== 'string' || !value.trim() || value.length > MAX_COMMAND_CHARS || value.includes('\0')) return { ok: false, message: `${where}: ${key} must be a command of up to ${MAX_COMMAND_CHARS} characters` };
		settings[commandKey] = value.trim();
	}
	return { ok: true, settings };
}

/** The runner: the settings', else the lockfile of the tree, else bun (today's behaviour). */
export function runnerOf(settings: MergeSettings | undefined, repoDir: string): Runner {
	if (settings?.runner) return settings.runner;
	return LOCKFILES.find(([file]) => existsSync(path.join(repoDir, file)))?.[1] ?? 'bun';
}

/** The `scripts` of the tree's package.json, or null when there is none to read. */
export function packageScripts(repoDir: string): Record<string, unknown> | null {
	try {
		return objectFields(objectFields(JSON.parse(readFileSync(path.join(repoDir, 'package.json'), 'utf8')))?.scripts);
	} catch {
		return null;
	}
}

export interface MergeStepCommand {
	step: 'install' | 'typecheck' | 'tests' | 'check' | 'build';
	argv: string[];
}

export interface MergeCommands {
	runner: Runner;
	/** In order; install only when the lockfile changed, check only when configured. */
	steps: MergeStepCommand[];
	/** The build, for the rebuild after a revert. */
	build: string[];
	/** Set when the tests step ran the whole `test` script instead of the tests the change reaches: why, for the record. */
	testScope: string;
	/** The per-file rerun of failing tests is `bun test`, so it only exists for bun. */
	rerun: boolean;
}

const words = (command: string, base: string): string[] => command.split(/\s+/).filter(Boolean).map((word) => word.replaceAll('{base}', base));

/** The script's command line in the runner (`npm run <script> -- <args>`: npm needs the `--` to pass a flag on). */
const script = (runner: Runner, name: string, rest: readonly string[] = []): string[] => [runner, 'run', name, ...(runner === 'npm' && rest.length ? ['--'] : []), ...rest];

const installOf = (runner: Runner): string => (runner === 'pnpm' ? 'pnpm install --offline --frozen-lockfile' : runner === 'npm' ? 'npm ci --offline' : 'bun install --frozen-lockfile');

/**
 * What to run on the merged tree. `lockfileChanged` is whether the merge changes a lockfile (then the repo's install runs first, so the checks see
 * the merged dependencies). Without settings and with bun the commands are today's. A tree with no package.json to read keeps today's too (the tests
 * of merge-run fake the repo). Refuses when the tree has no test:changed, no test script and no configured test command.
 */
export function mergeCommands(input: { settings: MergeSettings | undefined; repoDir: string; base: string; lockfileChanged: boolean }): { ok: true; commands: MergeCommands } | { ok: false; message: string } {
	const { settings, base } = input;
	const runner = runnerOf(settings, input.repoDir);
	const scripts = packageScripts(input.repoDir);
	const has = (name: string): boolean => scripts !== null && typeof scripts[name] === 'string';
	const steps: MergeStepCommand[] = [];
	if (input.lockfileChanged) steps.push({ step: 'install', argv: words(settings?.install ?? installOf(runner), base) });
	steps.push({ step: 'typecheck', argv: settings?.typecheck ? words(settings.typecheck, base) : script(runner, 'typecheck') });
	let testScope = '';
	if (settings?.test) steps.push({ step: 'tests', argv: words(settings.test, base) });
	else if (scripts === null || has('test:changed')) steps.push({ step: 'tests', argv: script(runner, 'test:changed', ['--since', base]) });
	else if (has('test')) {
		steps.push({ step: 'tests', argv: script(runner, 'test') });
		testScope = `full: no test:changed script, ran ${script(runner, 'test').join(' ')}`;
	} else return { ok: false, message: 'the merged tree has no test:changed script, no test script and no "test" command in the project\'s merge settings: there is nothing to run as the tests step (add a test script, or set merge.<repo>.test in project.json)' };
	if (settings?.check) steps.push({ step: 'check', argv: words(settings.check, base) });
	const build = settings?.build ? words(settings.build, base) : script(runner, 'build');
	steps.push({ step: 'build', argv: build });
	return { ok: true, commands: { runner, steps, build, testScope, rerun: runner === 'bun' } };
}
