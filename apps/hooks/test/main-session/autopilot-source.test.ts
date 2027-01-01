// readAutopilot (apps/hooks/src/addons/autopilot/source.ts) against the real switch reader: a switch file counts as on only with the matching `autopilot.on`
// trace event in the project's trace.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { readAutopilot } from '../../src/addons/autopilot/source.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-autopilot-source-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const NONCE = 'ab'.repeat(16);

function world(name: string, { traced }: { traced: boolean }) {
	const dataDir = path.join(tmp, name, 'data');
	const stateDir = path.join(tmp, name, 'state');
	mkdirSync(path.join(dataDir, 'projects', 'apd'), { recursive: true });
	mkdirSync(path.join(stateDir, 'autopilot'), { recursive: true });
	const file = { v: 1, on: true, since: new Date().toISOString(), nonce: NONCE, plan: '', takes: [] };
	writeFileSync(path.join(stateDir, 'autopilot', 'apd.json'), JSON.stringify(file));
	if (traced) {
		const event = { at: new Date().toISOString(), trace: 'tr_autopilot', plan: 'project:apd', actor: 'user', session: null, action: 'autopilot.on', target: 'project:apd', detail: `nonce ${NONCE}` };
		writeFileSync(path.join(dataDir, 'projects', 'apd', 'trace.jsonl'), `${JSON.stringify(event)}\n`);
	}
	return { stateDir, dataDir, projectId: 'apd' };
}

test('a switch file with its autopilot.on trace event reads as on, with the file', () => {
	const reading = readAutopilot(world('traced', { traced: true }));
	assert.equal(reading.on, true);
	assert.equal(reading.file?.nonce, NONCE);
	assert.ok(reading.endsAt && reading.endsAt > Date.now() + 23 * 3600_000, 'endsAt is the click plus 24 h');
});

test('a switch whose 24 h ran out reads as off with cause expired and when it ended, the file kept for its takes', () => {
	const w = world('expired', { traced: true });
	const old = new Date(Date.now() - 25 * 3600_000).toISOString();
	const file = path.join(w.stateDir, 'autopilot', 'apd.json');
	writeFileSync(file, JSON.stringify({ v: 1, on: true, since: old, nonce: NONCE, plan: '', takes: [] }));
	const event = { at: old, trace: 'tr_autopilot', plan: 'project:apd', actor: 'user', session: null, action: 'autopilot.on', target: 'project:apd', detail: `nonce ${NONCE}` };
	writeFileSync(path.join(w.dataDir, 'projects', 'apd', 'trace.jsonl'), `${JSON.stringify(event)}\n`);
	const reading = readAutopilot(w);
	assert.deepEqual([reading.on, reading.cause, reading.endedAt], [false, 'expired', Date.parse(old) + 24 * 3600_000]);
	assert.equal(reading.file?.on, true, 'the raw file still says on: the verdict is the reader\'s');
});

test('the same file without the event reads as off (the file is still returned for its takes)', () => {
	const reading = readAutopilot(world('untraced', { traced: false }));
	assert.equal(reading.on, false);
	assert.equal(reading.file?.nonce, NONCE);
});

test('no switch file reads as off with no file', () => {
	assert.deepEqual(readAutopilot({ stateDir: path.join(tmp, 'none'), dataDir: path.join(tmp, 'none'), projectId: 'apd' }), { file: null, on: false });
});
