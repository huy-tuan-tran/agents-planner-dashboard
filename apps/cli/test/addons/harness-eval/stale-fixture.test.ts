// `harness-eval.ts list` warns about stale running tasks in a case fixture (imp-49).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { staleFixtureWarnings } from '../../../src/addons/harness-eval/stale-fixture.ts';

const root = mkdtempSync(path.join(tmpdir(), 'he-stale-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const NOW = Date.parse('2026-12-21T12:00:00.000Z');

function makeCase(name: string, updatedAt: string, script?: string): string {
	const dir = path.join(root, name);
	const board = path.join(dir, 'files/.agents/dashboard/plans/p');
	mkdirSync(board, { recursive: true });
	writeFileSync(path.join(board, 'state.json'), JSON.stringify({ tasks: [{ id: '1-1', status: 'running', updatedAt }, { id: '1-2', status: 'done', updatedAt: '2020-01-01T00:00:00.000Z' }] }));
	if (script !== undefined) writeFileSync(path.join(dir, 'place-files.sh'), script);
	return dir;
}

test('a stale running task warns with the case and the file', () => {
	const dir = makeCase('stale', '2026-11-25T06:55:09.440Z', '#!/bin/sh\ncp -R files/. .\n');
	const warnings = staleFixtureWarnings(dir, 'stale', null, NOW);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0] ?? '', /case stale: files\/\.agents\/dashboard\/plans\/p\/state\.json .*stamp the time in place-files\.sh/);
});

test('a fresh task does not warn', () => {
	assert.deepEqual(staleFixtureWarnings(makeCase('fresh', '2026-12-21T11:00:00.000Z'), 'fresh', null, NOW), []);
});

test('a stale task does not warn when place-files.sh stamps updatedAt', () => {
	const dir = makeCase('stamped', '2026-11-25T06:55:09.440Z', 'sed -i "s/\\"updatedAt\\": \\"[^\\"]*\\"/x/" f\n');
	assert.deepEqual(staleFixtureWarnings(dir, 'stamped', null, NOW), []);
});
