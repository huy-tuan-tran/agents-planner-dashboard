// The daemon's files in .runtime/ that hold valid JSON of the wrong shape (null, a number, a string, an array) read exactly like missing ones:
// the default settings, and no daemon info, instead of a TypeError or a value of the wrong type.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { daemonPaths, readDaemonInfo, readSettings, writeSetting } from '@agent-planner/core/integrations/daemon.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-daemon-non-object-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const NOT_OBJECTS = ['null', '42', '"text"', '[1, 2]'];
const DEFAULTS = { autoNudge: false, openBrowser: false, transport: 'auto', switches: {} };

test('readSettings reads a daemon-settings.json holding no object like a missing one: the defaults', () => {
	assert.deepEqual(readSettings(mkdtempSync(path.join(tmp, 'none-'))), DEFAULTS);
	for (const content of NOT_OBJECTS) {
		const stateDir = mkdtempSync(path.join(tmp, 'settings-'));
		writeFileSync(daemonPaths(stateDir).settings, content);
		assert.deepEqual(readSettings(stateDir), DEFAULTS, content);
	}
});

test('writeSetting replaces a daemon-settings.json holding no object, as it creates a missing one', () => {
	for (const content of NOT_OBJECTS) {
		const stateDir = mkdtempSync(path.join(tmp, 'write-'));
		writeFileSync(daemonPaths(stateDir).settings, content);
		writeSetting(stateDir, 'auto-nudge', true);
		assert.deepEqual(readSettings(stateDir), { ...DEFAULTS, autoNudge: true }, content);
	}
});

test('readDaemonInfo reads a daemon.json holding no object like a missing one: null', () => {
	assert.equal(readDaemonInfo(mkdtempSync(path.join(tmp, 'none-'))), null);
	for (const content of NOT_OBJECTS) {
		const stateDir = mkdtempSync(path.join(tmp, 'info-'));
		writeFileSync(daemonPaths(stateDir).info, content);
		assert.equal(readDaemonInfo(stateDir), null, content);
	}
});
