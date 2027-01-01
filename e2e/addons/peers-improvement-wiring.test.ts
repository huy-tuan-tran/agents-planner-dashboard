// `addons.ts off peers` and `off improvement` take effect on the dashboard they name (specs/addons/README.md, "Where it takes effect"), as the library's
// does in switch-wiring.test.ts: the peers route answers the plain 404 and peers.ts refuses with exit 3 there, improve.ts refuses with exit 3, the
// payload says off, and the other dashboard on the same machine server is unaffected; `on` brings each back.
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
// On, the route answers a JSON reply about the page it was not given; off, it is the router's plain "Not found".
const peerShowIsRoute = async (name: string): Promise<boolean> => {
	const response = await fetch(`${machine.origin}/d/${name}/api/peers/show`, { method: 'POST', headers: { origin: machine.origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' });
	return /json/.test(response.headers.get('content-type') ?? '');
};
const cli = (name: string, file: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli', file), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_PLANS_BASE: machine.dataOf(name) } });

test('peers off for shop: its route answers 404, its payload entry says off and peers.ts refuses; blog is untouched; on brings it back', async () => {
	assert.equal(await peerShowIsRoute('shop'), true);
	assert.notEqual(cli('shop', 'peers.ts', 'status', '--plan', 'x').status, 3, 'on: peers.ts runs');

	const off = flipper.flip(machine.dataOf('shop'), 'peers', false);
	assert.equal(off.status, 0, off.stderr);
	await waitFor(async () => !(await peerShowIsRoute('shop')), 'shop peers route off');
	assert.equal((await addonsOf('shop')).peers, false);
	assert.equal((await addonsOf('shop')).improvement, true, 'the other add-ons stay on');
	assert.equal(await peerShowIsRoute('blog'), true, 'the other dashboard is unaffected');
	const refused = cli('shop', 'peers.ts', 'status', '--plan', 'x');
	assert.equal(refused.status, 3);
	assert.match(refused.stderr, /peers\.ts belongs to the peers add-on, which is off for this dashboard/);
	assert.notEqual(cli('blog', 'peers.ts', 'status', '--plan', 'x').status, 3);

	const on = flipper.flip(machine.dataOf('shop'), 'peers', true);
	assert.equal(on.status, 0, on.stderr);
	await waitFor(() => peerShowIsRoute('shop'), 'shop peers route back');
	assert.notEqual(cli('shop', 'peers.ts', 'status', '--plan', 'x').status, 3);
});

test('improvement off for shop: improve.ts refuses with exit 3 and its payload entry says off; blog is untouched; on brings it back', async () => {
	assert.notEqual(cli('shop', 'improve.ts', 'list').status, 3, 'on: improve.ts runs');
	const off = flipper.flip(machine.dataOf('shop'), 'improvement', false);
	assert.equal(off.status, 0, off.stderr);
	await waitFor(async () => (await addonsOf('shop')).improvement === false, 'shop improvement off in the payload');
	assert.equal((await addonsOf('blog')).improvement, true);
	const refused = cli('shop', 'improve.ts', 'list');
	assert.equal(refused.status, 3);
	assert.match(refused.stderr, /improve\.ts belongs to the improvement add-on, which is off for this dashboard/);
	assert.notEqual(cli('blog', 'improve.ts', 'list').status, 3);
	const on = flipper.flip(machine.dataOf('shop'), 'improvement', true);
	assert.equal(on.status, 0, on.stderr);
	assert.notEqual(cli('shop', 'improve.ts', 'list').status, 3);
});
