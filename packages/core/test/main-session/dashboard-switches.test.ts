// A dashboard's switches in its daemon-settings.json (packages/core/src/integrations/daemon.ts, plan j-one-port D7): `daemon.ts set` stores
// each one checked, a hand-edited bad value reads as unset, and withDashboardSwitches makes the environment they stand for.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { SETTING_USAGE, daemonPaths, readSettings, withDashboardSwitches, writeSetting } from '../../src/integrations/daemon.ts';

const root = mkdtempSync(path.join(tmpdir(), 'dashboard-switches-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
const stateDir = () => path.join(root, String((count += 1)));

test('set stores each switch checked, next to the settings already there', () => {
	const dir = stateDir();
	writeSetting(dir, 'auto-nudge', true);
	writeSetting(dir, 'headless', 'on');
	writeSetting(dir, 'session-start', 'off');
	writeSetting(dir, 'claude-bin', '/opt/claude');
	writeSetting(dir, 'peer-poll-ms', '30000');
	assert.deepEqual(readSettings(dir), { autoNudge: true, openBrowser: false, transport: 'auto', switches: { headless: 'on', sessionStart: 'off', claudeBin: '/opt/claude', peerPollMs: 30000 } });
	assert.throws(() => writeSetting(dir, 'chat', 'maybe'), /chat must be on or off/);
	assert.throws(() => writeSetting(dir, 'claude-bin', 'claude'), /absolute path/);
	assert.throws(() => writeSetting(dir, 'peer-poll-ms', '10'), /1000 to 600000/);
	assert.throws(() => writeSetting(dir, 'colour', 'red'), /unknown setting/);
	assert.match(SETTING_USAGE, /headless on\|off .*peer-poll-ms <1000-600000>/);
});

test('a bad value written by hand reads as unset', () => {
	const dir = stateDir();
	writeSetting(dir, 'nudge', 'off');
	writeFileSync(daemonPaths(dir).settings, JSON.stringify({ switches: { headless: 'yes', nudge: 'off', claudeBin: 'relative', peerPollMs: 5 } }));
	assert.deepEqual(readSettings(dir).switches, { nudge: 'off' });
});

test('withDashboardSwitches replaces every switch variable with what the settings say', () => {
	const dir = stateDir();
	writeSetting(dir, 'headless', 'on');
	writeSetting(dir, 'transport', 'tmux');
	const env = withDashboardSwitches({ PATH: '/bin', DASHBOARD_HEADLESS: 'off', DASHBOARD_NUDGE: 'off', DASHBOARD_CLAUDE_BIN: '/starter/claude' }, readSettings(dir));
	assert.deepEqual(env, { PATH: '/bin', DASHBOARD_HEADLESS: 'on', DASHBOARD_TRANSPORT: 'tmux' });
});
