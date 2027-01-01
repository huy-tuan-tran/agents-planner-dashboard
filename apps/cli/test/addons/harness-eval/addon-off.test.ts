// The harness-eval add-on (specs/addons/harness-eval.md): harness-eval.ts asks the CLI's gateway before it loads the runner, and with the add-on
// off (overrideAddonForTests) the gateway hands it the one line it prints before it exits 3: no session, no judge call, no results folder. The
// switch is per process, so the exit itself is read from harness-eval.ts's source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { offRefusal } from '../../../src/addons/installed.ts';

const entry = readFileSync(path.join(import.meta.dir, '..', '..', '..', 'harness-eval.ts'), 'utf8');

afterEach(() => overrideAddonForTests('harness-eval', null));

test('with the harness eval on, the gateway lets harness-eval.ts run', () => {
	assert.equal(offRefusal('harness-eval', 'harness-eval.ts'), null);
});

test('with the harness eval off, harness-eval.ts gets the one line, exits 3 before it loads the runner, and imports nothing of it statically', () => {
	overrideAddonForTests('harness-eval', false);
	assert.equal(offRefusal('harness-eval', 'harness-eval.ts'), 'harness-eval.ts belongs to the harness-eval add-on, which is off for this dashboard (addons.ts on harness-eval)');

	const code = entry.split('\n').filter((line) => !line.startsWith('//')).join('\n');
	const refuse = code.indexOf("offRefusal('harness-eval', 'harness-eval.ts')");
	const exit = code.indexOf('process.exit(3)');
	const run = code.indexOf('await runHarnessEvalCli()');
	assert.ok(refuse !== -1 && refuse < exit && exit < run, 'the check, then exit 3, then the runner');
	assert.deepEqual([...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]), ['./src/addons/installed.ts'], 'harness-eval.ts reaches the runner only through the gateway');
});
