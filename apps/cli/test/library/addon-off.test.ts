// The library as an add-on (specs/addons/library.md, "The add-on and its off state"): context.ts asks the CLI's gateway before it loads any
// library code, and with the add-on off (overrideAddonForTests) the gateway hands it the one line it prints before it exits 3. The switch is
// per process, so the exit itself is read from context.ts's source; the e2e tests under e2e/library run it with the add-on on.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { offRefusal } from '../../src/addons/installed.ts';

const contextCli = readFileSync(path.join(import.meta.dir, '..', '..', 'context.ts'), 'utf8');

afterEach(() => overrideAddonForTests('library', null));

test('with the library on, the gateway lets context.ts run', () => {
	assert.equal(offRefusal('library', 'context.ts'), null);
});

test('with the library off, context.ts gets the one line, exits 3 before it loads the body, and imports nothing of the library statically', () => {
	overrideAddonForTests('library', false);
	assert.equal(offRefusal('library', 'context.ts'), 'context.ts belongs to the library add-on, which is off for this dashboard (addons.ts on library)');
	assert.equal(offRefusal('math', 'x.ts'), null, 'only the add-on that is off');

	const code = contextCli.split('\n').filter((line) => !line.startsWith('//')).join('\n');
	const refuse = code.indexOf("offRefusal('library', 'context.ts')");
	const exit = code.indexOf('process.exit(3)');
	const run = code.indexOf('await runLibraryCli()');
	assert.ok(refuse !== -1 && refuse < exit && exit < run, 'the check, then exit 3, then the body');
	assert.deepEqual([...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]), ['./src/addons/installed.ts'], 'context.ts reaches the library only through the gateway');
});
