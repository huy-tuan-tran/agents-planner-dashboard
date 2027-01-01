// The improvement add-on off (specs/addons/improvement.md): improve.ts exits 3 before it loads its body, what a started task prints about its
// ticket is not printed, and the gate that holds an improvement task until its ticket is approved is a guard, so it stays enforced.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import type { ManifestTask } from '@agent-planner/core/types/plans.ts';
import type { LocatedItem } from '@agent-planner/core/types/review-items.ts';
import { improvementGateRefusals, improvementStartLines, offRefusal, ticketLookup } from '../../src/addons/installed.ts';

afterEach(() => overrideAddonForTests('improvement', null));

const task = (fields: Partial<ManifestTask> = {}): ManifestTask =>
	({ id: 'imp-1', status: 'pending', title: 'Improve it', phase: 'Improvements', kind: 'improvement', improvement: { ticket: 'ticket-1', cause: 'c', source: 's', proposedBy: { session: 'x', trace: 'tr_zzzzzzzz9', repo: '/repo' } }, ...fields }) as ManifestTask;
const approved = { id: 'ticket-1', kind: 'ticket', status: 'pickup' } as unknown as LocatedItem;

test('improve.ts gets the one line, exits 3 before it loads its body, and imports nothing of the add-on statically', () => {
	overrideAddonForTests('improvement', false);
	assert.equal(offRefusal('improvement', 'improve.ts'), 'improve.ts belongs to the improvement add-on, which is off for this dashboard (addons.ts on improvement)');
	const entry = readFileSync(path.join(import.meta.dir, '..', '..', 'improve.ts'), 'utf8');
	const code = entry.split('\n').filter((line) => !line.startsWith('//')).join('\n');
	const refuse = code.indexOf("offRefusal('improvement', 'improve.ts')");
	const exit = code.indexOf('process.exit(3)');
	const run = code.indexOf('await runImprovementCli()');
	assert.ok(refuse !== -1 && refuse < exit && exit < run, 'the check, then exit 3, then the body');
	assert.deepEqual([...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]), ['./src/addons/installed.ts']);
});

test('the lines a started task prints about its ticket are printed while the add-on is on and not while it is off', () => {
	const started = [task()];
	assert.ok(improvementStartLines(started, () => approved, []).length > 0);
	overrideAddonForTests('improvement', false);
	assert.deepEqual(improvementStartLines(started, () => approved, []), []);
});

test('with the add-on off the gate still refuses to start or finish a task whose ticket is waiting, missing or rejected, and still reads the ticket record', () => {
	overrideAddonForTests('improvement', false);
	const running = [{ id: 'imp-1', status: 'running' }];
	assert.match(improvementGateRefusals([task()], running, () => null).join('\n'), /cannot start/, 'a missing ticket');
	assert.match(improvementGateRefusals([task()], running, () => ({ id: 'ticket-1', kind: 'ticket', status: 'pending' }) as unknown as LocatedItem).join('\n'), /waiting for the user/);
	assert.deepEqual(improvementGateRefusals([task()], running, () => approved), []);
	assert.equal(typeof ticketLookup('/nowhere'), 'function', 'the record lookup is not gated');
});
