// init.ts end to end: running it against a throwaway project directory, print-only by default,
// merging into .claude/settings.local.json with --write-settings, and the bad-path exit code.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { parseJson } from '@agent-planner/test-support/json.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'init.ts');

let project: string;

// The settings block init.ts prints and merges into .claude/settings.local.json: the hook commands per event, and the env it sets.
type Settings = { env: Record<string, string>; hooks: Record<string, { hooks: { type?: string; command: string; timeout?: number }[] }[]>; permissions?: unknown };

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), 'agent-planner-init-'));
});

afterEach(() => {
	rmSync(project, { recursive: true, force: true });
});

const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

function parsePrintedSettings(stdout: string): Settings {
	const start = stdout.indexOf('--- settings.local.json ---');
	const end = stdout.indexOf('--- end ---');
	assert.ok(start !== -1 && end !== -1 && end > start, `missing markers in:\n${stdout}`);
	const json = stdout.slice(start + '--- settings.local.json ---'.length, end).trim();
	return parseJson<Settings>(json);
}

test('creates plans/ and .runtime/, never a plan folder, and prints a parseable settings block', () => {
	const result = run(project);
	assert.equal(result.status, 0, result.stderr);

	const dataDir = path.join(project, '.agents', 'dashboard');
	assert.ok(existsSync(path.join(dataDir, 'plans')));
	assert.ok(existsSync(path.join(dataDir, '.runtime')));
	assert.deepEqual(readdirSorted(path.join(dataDir, 'plans')), []);

	const settings = parsePrintedSettings(result.stdout);
	assert.equal(settings.env.AGENT_PLANNER_HOME, repoRoot);
	assert.ok(existsSync(settings.env.AGENT_PLANNER_HOME));
	assert.equal(settings.env.AGENT_PLANNER_DATA, dataDir);

	for (const [event, script] of [
		['UserPromptSubmit', 'remind.ts'],
		['Stop', 'finish-check.ts'],
		['SessionStart', 'session-start.ts'],
		['SessionEnd', 'session-end.ts'],
	] as const) {
		const entry = settings.hooks[event];
		assert.ok(Array.isArray(entry) && entry.length === 1, `${event} should have one hook entry`);
		const command = entry[0]?.hooks[0]?.command;
		assert.match(command ?? '', new RegExp(`\\$AGENT_PLANNER_HOME/apps/hooks/${script.replace('.', '\\.')}`));
		assert.ok(existsSync(path.join(repoRoot, 'apps', 'hooks', script)), `${script} should exist in the code repo`);
	}

	// no .claude/settings.local.json is written without --write-settings
	assert.ok(!existsSync(path.join(project, '.claude', 'settings.local.json')));
});

test('running init twice is a no-op: same folders, same printed block, nothing wiped', () => {
	const first = run(project);
	assert.equal(first.status, 0, first.stderr);

	const dataDir = path.join(project, '.agents', 'dashboard');
	const sentinel = path.join(dataDir, 'plans', '.sentinel');
	writeFileSync(sentinel, 'keep me');

	const second = run(project);
	assert.equal(second.status, 0, second.stderr);
	assert.equal(parseNormalized(second.stdout), parseNormalized(first.stdout), 'printed settings block should be identical');
	assert.ok(existsSync(sentinel), 'a file already in plans/ must survive a second init');
});

test('--write-settings merges into a pre-existing settings file without losing keys, and is idempotent', () => {
	const settingsPath = path.join(project, '.claude', 'settings.local.json');
	mkdirSync(path.dirname(settingsPath), { recursive: true });
	const existing = {
		env: { FOO: 'bar' },
		hooks: {
			SessionStart: [{ hooks: [{ type: 'command', command: 'echo custom-session-start', timeout: 5 }] }],
		},
		permissions: { allow: ['Bash(ls:*)'] },
	};
	writeFileSync(settingsPath, JSON.stringify(existing, null, 2));

	const first = run(project, '--write-settings');
	assert.equal(first.status, 0, first.stderr);
	let settings = parseJson<Settings>(readFileSync(settingsPath, 'utf8'));

	// nothing pre-existing was lost
	assert.equal(settings.env.FOO, 'bar');
	assert.deepEqual(settings.permissions, { allow: ['Bash(ls:*)'] });
	// our env keys were set
	assert.equal(settings.env.AGENT_PLANNER_DATA, path.join(project, '.agents', 'dashboard'));
	assert.equal(settings.env.AGENT_PLANNER_HOME, repoRoot);
	// the pre-existing SessionStart hook is kept, and ours is appended alongside it
	assert.equal(settings.hooks.SessionStart?.length, 2);
	assert.ok(settings.hooks.SessionStart?.some((entry) => entry.hooks[0]?.command === 'echo custom-session-start'));
	assert.ok(settings.hooks.SessionStart?.some((entry) => entry.hooks[0]?.command.includes('session-start.ts')));
	// the other three hooks were added once each
	for (const event of ['UserPromptSubmit', 'Stop', 'SessionEnd']) assert.equal(settings.hooks[event]?.length, 1);

	const second = run(project, '--write-settings');
	assert.equal(second.status, 0, second.stderr);
	const settingsAfterSecond = parseJson<Settings>(readFileSync(settingsPath, 'utf8'));
	assert.deepEqual(settingsAfterSecond, settings, 're-running --write-settings must change nothing');
});

test('a missing or non-directory project path exits 2 with a clear message', () => {
	const missing = run(path.join(project, 'does-not-exist'));
	assert.equal(missing.status, 2);
	assert.match(missing.stderr, /no such project directory/);

	const filePath = path.join(project, 'a-file');
	writeFileSync(filePath, 'not a directory');
	const notADir = run(filePath);
	assert.equal(notADir.status, 2);
	assert.match(notADir.stderr, /no such project directory/);
});

test('no positional argument prints usage and exits 2', () => {
	const result = run();
	assert.equal(result.status, 2);
	assert.match(result.stderr, /usage: init\.ts/);
});

function readdirSorted(dir: string): string[] {
	try {
		return readdirSync(dir).sort();
	} catch {
		return [];
	}
}

function parseNormalized(stdout: string): string {
	return JSON.stringify(parsePrintedSettings(stdout));
}
