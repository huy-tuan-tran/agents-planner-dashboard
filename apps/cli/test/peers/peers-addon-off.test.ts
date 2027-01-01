// The peers add-on off (specs/addons/peers.md): peers.ts exits 3 before it loads its body (the switch is per process, so the exit is read from the
// entry's source), the plan-done line that tells a session to close its peers is not printed, and the improvement gate peers.ts checks stays enforced.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { improvementGateRefusal, offRefusal, openPeersDoneLine } from '../../src/addons/installed.ts';

afterEach(() => overrideAddonForTests('peers', null));

test('peers.ts gets the one line, exits 3 before it loads its body, and imports nothing of the add-on statically', () => {
	overrideAddonForTests('peers', false);
	assert.equal(offRefusal('peers', 'peers.ts'), 'peers.ts belongs to the peers add-on, which is off for this dashboard (addons.ts on peers)');
	const entry = readFileSync(path.join(import.meta.dir, '..', '..', 'peers.ts'), 'utf8');
	const code = entry.split('\n').filter((line) => !line.startsWith('//')).join('\n');
	const refuse = code.indexOf("offRefusal('peers', 'peers.ts')");
	const exit = code.indexOf('process.exit(3)');
	const run = code.indexOf('await runPeersCli()');
	assert.ok(refuse !== -1 && refuse < exit && exit < run, 'the check, then exit 3, then the body');
	assert.deepEqual([...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]), ['./src/addons/installed.ts']);
});

test('the done-plan line for peers still open is printed while the add-on is on and not while it is off', () => {
	const open = [{ peer: { key: 'a'.repeat(32), tasks: ['t1'], role: 'task-peer', taskPlan: 'alpha', plan: 'alpha' }, base: 'main', state: 'done' }] as never;
	assert.match(openPeersDoneLine('alpha', open), /^Peers of plan alpha still open/);
	overrideAddonForTests('peers', false);
	assert.equal(openPeersDoneLine('alpha', open), '');
});

test('with the add-on off the improvement gate peers.ts uses still holds a task whose ticket is not approved', () => {
	overrideAddonForTests('peers', false);
	overrideAddonForTests('improvement', false);
	const task = { id: 'imp-1', status: 'pending', kind: 'improvement', improvement: { ticket: 'ticket-1' } } as never;
	assert.match(improvementGateRefusal(task, { kind: 'status', from: 'pending', to: 'running' }, () => null) ?? '', /cannot start/);
	overrideAddonForTests('improvement', null);
});
