// init.ts and the dashboard's own old hook commands (hooks/<script>.mjs run by node, hooks/<script>.ts run by node or bun: files that
// no longer exist): --write-settings upgrades them in place, print-only mode lists them, and no other hook is touched.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { parseJson } from '@agent-planner/test-support/json.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'init.ts');

const OLD_REMIND = 'node "$AGENT_PLANNER_HOME/hooks/remind.mjs"';
const NEW_REMIND = 'bun "$AGENT_PLANNER_HOME/apps/hooks/remind.ts"';
const OLD_FINISH = 'bun "$AGENT_PLANNER_HOME/hooks/finish-check.ts"';
const NEW_FINISH = 'bun "$AGENT_PLANNER_HOME/apps/hooks/finish-check.ts"';

type Hook = { type?: string; command: string; timeout?: number };
type Settings = { env: Record<string, string>; hooks: Record<string, { matcher?: string; hooks: Hook[] }[]>; permissions?: unknown };

let project: string;
let settingsPath: string;

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), 'agent-planner-init-upgrade-'));
	settingsPath = path.join(project, '.claude', 'settings.local.json');
	mkdirSync(path.dirname(settingsPath), { recursive: true });
});

afterEach(() => {
	rmSync(project, { recursive: true, force: true });
});

const run = (...args: string[]) => spawnSync(process.execPath, [cli, project, ...args], { encoding: 'utf8' });
const writeSettings = (settings: unknown) => writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
const readSettings = () => parseJson<Settings>(readFileSync(settingsPath, 'utf8'));

// A project set up before the move to apps/hooks: its own hook first, then the dashboard's old reminder command in the same entry.
const oldProject = {
	env: { AGENT_PLANNER_HOME: '/old/home', FOO: 'bar' },
	hooks: {
		UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo my-own-hook', timeout: 3 }, { type: 'command', command: OLD_REMIND, timeout: 7 }] }],
	},
	permissions: { allow: ['Bash(ls:*)'] },
};

test('--write-settings upgrades an old node .mjs hook command in place and leaves the other hook of the event untouched', () => {
	writeSettings(oldProject);
	const result = run('--write-settings');
	assert.equal(result.status, 0, result.stderr);
	assert.ok(result.stdout.includes(`upgraded UserPromptSubmit hook: ${OLD_REMIND} -> ${NEW_REMIND}`), result.stdout);
	assert.doesNotMatch(result.stdout, /added UserPromptSubmit hook|UserPromptSubmit hook already present/);

	const settings = readSettings();
	assert.deepEqual(settings.hooks.UserPromptSubmit, [{ hooks: [{ type: 'command', command: 'echo my-own-hook', timeout: 3 }, { type: 'command', command: NEW_REMIND, timeout: 7 }] }], 'same entry, same place, its own timeout kept');
	assert.equal(settings.env.FOO, 'bar');
	assert.deepEqual(settings.permissions, { allow: ['Bash(ls:*)'] });
	for (const event of ['Stop', 'SessionStart', 'SessionEnd']) assert.equal(settings.hooks[event]?.length, 1, `${event} was added once`);
});

test('a second --write-settings run changes nothing', () => {
	writeSettings(oldProject);
	assert.equal(run('--write-settings').status, 0);
	const first = readFileSync(settingsPath, 'utf8');

	const second = run('--write-settings');
	assert.equal(second.status, 0, second.stderr);
	assert.equal(readFileSync(settingsPath, 'utf8'), first);
	assert.match(second.stdout, /UserPromptSubmit hook already present, left alone/);
	assert.doesNotMatch(second.stdout, /upgraded|removed the old/);
});

test('print-only mode lists the old commands it would upgrade and writes nothing', () => {
	writeSettings(oldProject);
	const before = readFileSync(settingsPath, 'utf8');
	const result = run();
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /old dashboard hook commands in .*settings\.local\.json .*--write-settings upgrades them in place/);
	assert.ok(result.stdout.includes(`  UserPromptSubmit: ${OLD_REMIND}`), result.stdout);
	assert.equal(readFileSync(settingsPath, 'utf8'), before);

	writeSettings({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: NEW_REMIND, timeout: 5 }] }] } });
	assert.doesNotMatch(run().stdout, /old dashboard hook commands/, 'nothing to report for current commands');
});

test('only an exact old command of the event\'s own script is changed; one next to the current command is dropped, not doubled', () => {
	const nearMiss = 'node "$AGENT_PLANNER_HOME/hooks/remind.mjs" --verbose';
	const wrongEvent = 'node "$AGENT_PLANNER_HOME/hooks/session-start.mjs"';
	writeSettings({
		hooks: {
			UserPromptSubmit: [{ hooks: [{ type: 'command', command: nearMiss, timeout: 5 }] }],
			SessionEnd: [{ matcher: '', hooks: [{ type: 'command', command: wrongEvent }] }],
			Stop: [{ hooks: [{ type: 'command', command: OLD_FINISH, timeout: 11 }] }, { hooks: [{ type: 'command', command: NEW_FINISH, timeout: 10 }] }],
		},
	});
	const result = run('--write-settings');
	assert.equal(result.status, 0, result.stderr);
	const settings = readSettings();
	assert.deepEqual(settings.hooks.UserPromptSubmit?.[0], { hooks: [{ type: 'command', command: nearMiss, timeout: 5 }] }, 'not an exact old command: untouched');
	assert.deepEqual(settings.hooks.SessionEnd?.[0], { matcher: '', hooks: [{ type: 'command', command: wrongEvent }] }, 'another script\'s command: untouched');
	assert.deepEqual(settings.hooks.Stop, [{ hooks: [{ type: 'command', command: NEW_FINISH, timeout: 10 }] }], 'the dead duplicate and its now empty entry are gone');
	assert.ok(result.stdout.includes(`removed the old Stop hook ${OLD_FINISH} (${NEW_FINISH} is already there)`), result.stdout);
});
