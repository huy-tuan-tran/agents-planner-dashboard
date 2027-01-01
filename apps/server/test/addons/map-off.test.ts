// The Map add-on switched off on the server: its payload parts answer null, so a project snapshot carries no times and no mapOwn (specs/addons/map.md).
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { mapOwnOf, mapTimesOf } from '../../src/addons/installed.ts';
import type { PlanRuntime } from '../../src/types.ts';

afterEach(() => {
	overrideAddonForTests('map', null);
});

test('the Map\'s payload parts answer null while it is off, without reading the plan', () => {
	overrideAddonForTests('map', false);
	// Only the runtime's data folder is read (for the switch), never the plan itself while the add-on is off.
	const unread = { ctx: { dataDir: path.join(tmpdir(), 'no-such-dashboard') } } as PlanRuntime;
	assert.equal(mapTimesOf(unread), null);
	assert.equal(mapOwnOf(unread, []), null);
});
