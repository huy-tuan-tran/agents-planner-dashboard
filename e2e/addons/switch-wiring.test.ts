// The add-on switch takes effect (specs/addons/README.md, "The switch", "Where it takes effect"): `addons.ts off <add-on>` with the user's words turns
// the add-on off for that dashboard only, on the machine server's routes and payload and in the CLI's refusal, and `on` brings it back; the other
// dashboard on the same machine server is unaffected throughout. The server follows a flip within its refresh time.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, test } from 'bun:test';
import { addonFlipper } from '@agent-planner/test-support/addon-flip.ts';
import { waitFor } from '@agent-planner/test-support/eventually.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { type MachineServer, startMachineServer } from '@agent-planner/test-support/machine-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const flipper = addonFlipper();
let machine: MachineServer;

beforeAll(async () => {
	machine = await startMachineServer({ dashboards: ['shop', 'blog'] });
});
afterAll(() => {
	machine?.stop();
	flipper.stop();
});

const addonsOf = async (name: string): Promise<Record<string, boolean>> => {
	const reply = await jsonBody<{ addons: { name: string; on: boolean }[] }>(await fetch(`${machine.origin}/d/${name}/api/addons`));
	return Object.fromEntries(reply.addons.map((addon) => [addon.name, addon.on]));
};
const libraryStatus = async (name: string): Promise<number> => (await fetch(`${machine.origin}/d/${name}/api/library`)).status;
const contextCli = (name: string) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/context.ts'), 'search', 'x'], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: machine.dataOf(name) } });

test('library off for shop: its route answers 404, its payload entry says off and context.ts refuses; blog is untouched; on brings it all back', async () => {
	assert.equal(await libraryStatus('shop'), 200);
	assert.equal(await libraryStatus('blog'), 200);
	assert.equal(contextCli('shop').status !== 3, true, 'on: context.ts runs');

	const off = flipper.flip(machine.dataOf('shop'), 'library', false);
	assert.equal(off.status, 0, off.stderr);
	await waitFor(async () => (await libraryStatus('shop')) === 404, 'shop library route off');
	assert.equal((await addonsOf('shop')).library, false);
	assert.equal((await addonsOf('shop')).math, true, 'the other add-ons stay on');
	assert.equal(await libraryStatus('blog'), 200, 'the other dashboard is unaffected');
	assert.equal((await addonsOf('blog')).library, true);
	const refused = contextCli('shop');
	assert.equal(refused.status, 3);
	assert.match(refused.stderr, /context\.ts belongs to the library add-on, which is off for this dashboard/);
	assert.notEqual(contextCli('blog').status, 3, 'context.ts of the other dashboard still runs');

	const on = flipper.flip(machine.dataOf('shop'), 'library', true);
	assert.equal(on.status, 0, on.stderr);
	await waitFor(async () => (await libraryStatus('shop')) === 200, 'shop library route back');
	assert.equal((await addonsOf('shop')).library, true);
	assert.notEqual(contextCli('shop').status, 3);
});
