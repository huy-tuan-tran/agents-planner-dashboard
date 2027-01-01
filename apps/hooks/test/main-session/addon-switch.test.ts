// The hooks follow the dashboard's own add-on switch (specs/addons/README.md, "The switch"): `addons.ts off autopilot` in one data folder removes the
// "AUTOPILOT IS ON" line for that dashboard only, and `on` brings it back.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { addonFlipper } from '@agent-planner/test-support/addon-flip.ts';
import { autopilotExpiredLine, autopilotOnLine } from '../../src/addons/installed.ts';
import type { AutopilotReading } from '../../src/addons/autopilot/source.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-hook-addons-'));
const flipper = addonFlipper();
afterAll(() => {
	flipper.stop();
	rmSync(tmp, { recursive: true, force: true });
});
const folder = (name: string): string => {
	const dir = path.join(tmp, name);
	mkdirSync(path.join(dir, 'plans'), { recursive: true });
	return dir;
};
const reading: AutopilotReading = { on: true, file: { v: 1, on: true, since: '2026-12-01T09:00:00Z', nonce: 'n', plan: 'alpha', takes: [] } };

test('autopilot off in one data folder prints no AUTOPILOT IS ON line there, and the other dashboard still prints it', () => {
	const [shop, blog] = [folder('shop'), folder('blog')];
	const line = (dir: string) => autopilotOnLine('apd', reading, {}, dir);
	assert.match(line(shop), /^AUTOPILOT IS ON/);
	assert.equal(flipper.flip(shop, 'autopilot', false).status, 0);
	assert.equal(line(shop), '');
	assert.match(line(blog), /^AUTOPILOT IS ON/, 'the other dashboard is unaffected');
	assert.equal(flipper.flip(shop, 'autopilot', true).status, 0);
	assert.match(line(shop), /^AUTOPILOT IS ON/);
});

test('the expired line follows the add-on switch and DASHBOARD_AUTOPILOT=off too', () => {
	const dir = folder('expired');
	const expired: AutopilotReading = { on: false, file: null, cause: 'expired', endedAt: Date.parse('2026-12-08T06:56:00Z') };
	assert.match(autopilotExpiredLine(expired, {}, dir), /^autopilot expired at \d{2}:\d{2}; merges wait for the user\.$/);
	assert.equal(autopilotExpiredLine(expired, { DASHBOARD_AUTOPILOT: 'off' }, dir), '');
	assert.equal(flipper.flip(dir, 'autopilot', false).status, 0);
	assert.equal(autopilotExpiredLine(expired, {}, dir), '');
});
