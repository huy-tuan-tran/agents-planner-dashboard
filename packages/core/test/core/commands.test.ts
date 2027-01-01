// packages/core/src/domain/commands.ts: the single place that turns a script name into the text agents are told to run.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, test } from 'bun:test';
import { cliCommand, cliPath, hookCommand } from '@agent-planner/core/domain/commands.ts';
import { HOME_DIR } from '@agent-planner/core/storage/locations.ts';

test('cliPath: absolute, unquoted script path under HOME_DIR/cli', () => {
	assert.equal(cliPath('pending'), path.join(HOME_DIR, 'apps', 'cli', 'pending.ts'));
});

test('cliCommand: no plan id -> no --plan flag', () => {
	assert.equal(cliCommand('pending'), `bun "${path.join(HOME_DIR, 'apps', 'cli', 'pending.ts')}"`);
});

test('cliCommand: plan id appended as --plan <id>', () => {
	assert.equal(cliCommand('close', 'alpha'), `bun "${path.join(HOME_DIR, 'apps', 'cli', 'close.ts')}" --plan alpha`);
});

test('hookCommand: script path under HOME_DIR/hooks', () => {
	assert.equal(hookCommand('remind'), `bun "${path.join(HOME_DIR, 'apps', 'hooks', 'remind.ts')}"`);
});

test('invalid names throw instead of printing something misleading', () => {
	for (const bad of ['Pending', 'pending_mjs', 'pending.ts', 'pending mjs', 'pending1', '../escape', '']) {
		assert.throws(() => cliCommand(bad), /invalid cli name/);
		assert.throws(() => hookCommand(bad), /invalid hooks name/);
		assert.throws(() => cliPath(bad), /invalid cli name/);
	}
});

// A HOME_DIR containing a space must still be quoted: this repo's own checkout has no space in its path, so
// prove it with a real copy of packages/core/src (locations.ts, commands.ts and what they import) living under a directory name with a space.
test('cliCommand: a HOME_DIR with a space in it is quoted', async () => {
	const root = mkdtempSync(path.join(tmpdir(), 'commands test '));
	afterAll(() => rmSync(root, { recursive: true, force: true }));
	const coreSrc = (layer: string, file: string) => path.join('packages', 'core', 'src', layer, file);
	cpSync(path.join(HOME_DIR, 'packages', 'core', 'src'), path.join(root, 'packages', 'core', 'src'), { recursive: true });
	// Copies of the two modules, loaded from the folder with a space: the same code, so the same exports.
	const copy: typeof import('@agent-planner/core/domain/commands.ts') = await import(pathToFileURL(path.join(root, coreSrc('domain', 'commands.ts'))).href);
	const copiedLocations: typeof import('@agent-planner/core/storage/locations.ts') = await import(pathToFileURL(path.join(root, coreSrc('storage', 'locations.ts'))).href);
	assert.ok(copiedLocations.HOME_DIR.includes(' '), 'precondition: the copied HOME_DIR must contain a space');
	assert.equal(copy.cliCommand('pending', 'alpha'), `bun "${path.join(copiedLocations.HOME_DIR, 'apps', 'cli', 'pending.ts')}" --plan alpha`);
});
