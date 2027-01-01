// The network-view add-on's CLI (specs/addons/network-view.md): daemon.ts asks the CLI's gateway before it loads the body, and with the add-on
// off (overrideAddonForTests) the gateway hands it the one line it prints before it exits 3, for `network on|mode|rotate|url` and for the
// `--network` flag of start, up and restart. The switch is per process, so the exit itself is read from daemon.ts's source; the command's own
// behaviour is e2e/main-session/network-daemon.test.ts. `network off` is the one command still served: it only clears the user's own setting.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { networkViewRefusal } from '../../../src/addons/installed.ts';

const entry = readFileSync(path.join(import.meta.dir, '..', '..', '..', 'daemon.ts'), 'utf8');
const code = entry.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');

afterEach(() => overrideAddonForTests('network-view', null));

test('with the add-on on, the gateway lets daemon.ts network run', () => {
	assert.equal(networkViewRefusal('daemon.ts network'), null);
});

test('with the add-on off, daemon.ts gets the one line', () => {
	overrideAddonForTests('network-view', false);
	assert.equal(networkViewRefusal('daemon.ts network'), 'daemon.ts network belongs to the network-view add-on, which is off for this dashboard (addons.ts on network-view)');
});

test('daemon.ts exits 3 for network (but off) and --network before the body is loaded, and reaches the add-on only through the gateway', () => {
	const refuse = code.indexOf("networkViewRefusal('daemon.ts network')");
	const exit = code.indexOf('process.exit(3)');
	const load = code.indexOf('await runNetworkViewCli(');
	assert.ok(refuse !== -1 && refuse < exit && exit < load, 'the check, then exit 3, then the body');
	assert.match(code, /command === 'network' && args\[0\] !== 'off'\) \|\| networkRequest\.asked/);
	assert.deepEqual(
		[...code.matchAll(/from '(\.[^']+)'/g)].map((match) => match[1]).filter((specifier) => specifier?.includes('addons')),
		['./src/addons/installed.ts'],
	);
});
