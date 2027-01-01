// The autopilot add-on (specs/addons/autopilot.md): pending.ts, plan.ts, improve.ts and plans.ts call the CLI gateway's named gates, and with the add-on
// off (overrideAddonForTests, or DASHBOARD_AUTOPILOT=off as its alias) each answers `off`, "the user decides": it reads no switch, runs no
// archive and takes nothing, so every card, ticket, unlock and merge waits as with the user's own switch off. The reopened gate is a guard on the
// user's own undo and stays enforced. merge.ts exits 3 before it loads its body (the switch is per process, so the exit is read from its source).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { autopilotAddonOn } from '../../src/addons/autopilot/addon-on.ts';
import { offRefusal, reopenedGateRefusals, runAutopilotGate, runAutopilotMergeGate, runAutopilotRecordGate, runAutopilotTicketGate, runAutopilotVerifyGate, writeAutopilotSummaries } from '../../src/addons/installed.ts';

afterEach(() => overrideAddonForTests('autopilot', null));

const never = (): never => {
	throw new Error('an off add-on ran an archive');
};
const scope = { dataBase: '/nowhere', planId: 'alpha', planDir: '/nowhere/alpha', commentsPath: '/nowhere/alpha/comments.jsonl', repoRoot: '/nowhere', repoFolder: null, itemId: 'q-1', title: 'T', body: 'B', task: 't1', now: new Date() };

test('the add-on switch and DASHBOARD_AUTOPILOT=off both make it off', () => {
	assert.equal(autopilotAddonOn({}), true);
	assert.equal(autopilotAddonOn({ DASHBOARD_AUTOPILOT: 'off' }), false);
	overrideAddonForTests('autopilot', false);
	assert.equal(autopilotAddonOn({}), false);
});

test('with the add-on off every gate answers off and runs no archive', () => {
	overrideAddonForTests('autopilot', false);
	const off = { state: 'off' };
	assert.deepEqual(runAutopilotGate({ ...scope, kind: 'naming', archive: never }), off);
	assert.deepEqual(runAutopilotRecordGate({ ...scope, kind: undefined, archive: never }), off);
	assert.deepEqual(runAutopilotTicketGate({ ...scope, archive: never }), off);
	assert.deepEqual(runAutopilotVerifyGate({ ...scope, stopReason: '', failing: [], previousFailing: [], archive: never }), off);
	assert.deepEqual(runAutopilotMergeGate({ ...scope, commit: 'a'.repeat(40), archive: never }), off);
	assert.deepEqual(writeAutopilotSummaries({ dataDir: '/nowhere', stateDir: '/nowhere/.runtime', projectId: 'terra', reason: 'plan done' }), []);
});

test('with the add-on off the reopened gate still holds a task whose choice the user reopened', () => {
	overrideAddonForTests('autopilot', false);
	const refusals = reopenedGateRefusals([{ id: 't1', status: 'pending' }], [{ id: 't1', status: 'running' }], new Map([['t1', ['q-1']]]));
	assert.equal(refusals.length, 1);
	assert.match(refusals[0] ?? '', /task t1 cannot start/);
});

test('merge.ts gets the one line, exits 3 before it loads its body, and imports nothing of the add-on statically', () => {
	overrideAddonForTests('autopilot', false);
	assert.equal(offRefusal('autopilot', 'merge.ts'), 'merge.ts belongs to the autopilot add-on, which is off for this dashboard (addons.ts on autopilot)');
	const entry = readFileSync(path.join(import.meta.dir, '..', '..', 'merge.ts'), 'utf8');
	const code = entry.split('\n').filter((line) => !line.startsWith('//')).join('\n');
	const refuse = code.indexOf("offRefusal('autopilot', 'merge.ts')");
	const exit = code.indexOf('process.exit(3)');
	const run = code.indexOf('await runAutopilotMergeCli()');
	assert.ok(refuse !== -1 && refuse < exit && exit < run, 'the check, then exit 3, then the body');
	assert.deepEqual([...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]), ['./src/addons/installed.ts']);
});
