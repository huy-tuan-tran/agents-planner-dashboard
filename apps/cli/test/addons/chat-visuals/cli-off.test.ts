// The chat-visuals add-on's CLI (specs/addons/chat-visuals.md): chat-visual.ts asks the CLI's gateway before it loads its body, and with the
// add-on off (overrideAddonForTests) the gateway hands it the one line it prints before it exits 3. The switch is per process, so the exit itself
// is read from chat-visual.ts's source; `add` itself is e2e/main-session/chat-visual.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { offRefusal } from '../../../src/addons/installed.ts';

const entry = readFileSync(path.join(import.meta.dir, '..', '..', '..', 'chat-visual.ts'), 'utf8');

afterEach(() => overrideAddonForTests('chat-visuals', null));

test('with chat visuals on, the gateway lets chat-visual.ts run', () => {
	assert.equal(offRefusal('chat-visuals', 'chat-visual.ts'), null);
});

test('with chat visuals off, chat-visual.ts gets the one line, exits 3 before it loads the body, and imports nothing of the add-on statically', () => {
	overrideAddonForTests('chat-visuals', false);
	assert.equal(offRefusal('chat-visuals', 'chat-visual.ts'), 'chat-visual.ts belongs to the chat-visuals add-on, which is off for this dashboard (addons.ts on chat-visuals)');
	assert.equal(offRefusal('harness-eval', 'harness-eval.ts'), null, 'only the add-on that is off');

	const code = entry.split('\n').filter((line) => !line.startsWith('//')).join('\n');
	const refuse = code.indexOf("offRefusal('chat-visuals', 'chat-visual.ts')");
	const exit = code.indexOf('process.exit(3)');
	const run = code.indexOf('await runChatVisualCli()');
	assert.ok(refuse !== -1 && refuse < exit && exit < run, 'the check, then exit 3, then the body');
	assert.deepEqual([...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]), ['./src/addons/installed.ts'], 'chat-visual.ts reaches the add-on only through the gateway');
});
