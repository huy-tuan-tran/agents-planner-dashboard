// The chat-engine add-on off (specs/addons/chat-engine.md): brainstorm.ts exits 3 before it loads its body (the switch is per process, so the exit is read from the entry's
// source), and it reaches the add-on's body only through the CLI gateway.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { offRefusal } from '../../src/addons/installed.ts';

afterEach(() => overrideAddonForTests('chat-engine', null));

test('brainstorm.ts gets the one line, exits 3 before it loads its body, and imports nothing of the add-on statically', () => {
	overrideAddonForTests('chat-engine', false);
	assert.equal(offRefusal('chat-engine', 'brainstorm.ts'), 'brainstorm.ts belongs to the chat-engine add-on, which is off for this dashboard (addons.ts on chat-engine)');
	const entry = readFileSync(path.join(import.meta.dir, '..', '..', 'brainstorm.ts'), 'utf8');
	const code = entry.split('\n').filter((line) => !line.startsWith('//')).join('\n');
	const refuse = code.indexOf("offRefusal('chat-engine', 'brainstorm.ts')");
	const exit = code.indexOf('process.exit(3)');
	const run = code.indexOf('await runBrainstormCli()');
	assert.ok(refuse !== -1 && refuse < exit && exit < run, 'the check, then exit 3, then the body');
	assert.deepEqual(code.match(/^import .*$/gm), ["import { offRefusal, runBrainstormCli } from './src/addons/installed.ts';"]);
});
