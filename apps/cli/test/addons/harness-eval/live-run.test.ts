// `run` refuses a duplicate of a live run: same cases, variant and harness fingerprint, and a runner process still alive.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { RUNNER_PID_FILE, liveDuplicate } from '../../../src/addons/harness-eval/live-run.ts';
import { RUN_SCHEMA, runDir, writeRun } from '../../../src/addons/harness-eval/results.ts';
import type { RunFile } from '../../../src/addons/harness-eval/results.ts';

const evalsDir = mkdtempSync(path.join(tmpdir(), 'harness-eval-live-run-'));
afterAll(() => rmSync(evalsDir, { recursive: true, force: true }));
const runsFolder = path.join(evalsDir, '_runs');

const FINGERPRINT = 'abc123-current';
const key = { cases: ['b-case', 'a-case'], variant: 'current', fingerprint: FINGERPRINT };

function writeLiveRun(id: string, overrides: Partial<RunFile> = {}, pid: number | null = 4242): string {
	const run: RunFile = {
		schema: RUN_SCHEMA,
		id,
		variant: 'current',
		harness: { sha: 'abc', dirty: false, fingerprint: FINGERPRINT, files: {} },
		model: 'sonnet',
		runs: 1,
		cases: ['a-case', 'b-case'],
		attempts: [],
		costUsd: 0,
		...overrides,
	};
	const dir = runDir(evalsDir, id);
	writeRun(dir, run);
	rmSync(path.join(dir, RUNNER_PID_FILE), { force: true });
	if (pid !== null) writeFileSync(path.join(dir, RUNNER_PID_FILE), `${pid}\n`);
	return dir;
}

const alive = (pid: number) => pid === 4242;

test('a run with the same cases, variant and harness is refused while its runner is alive, naming the live run', () => {
	writeLiveRun('run-live');
	assert.equal(liveDuplicate(runsFolder, key, alive), 'run-live');
});

test('a run is allowed once the first finished (no runner file) or its runner is gone', () => {
	writeLiveRun('run-live', {}, null);
	assert.equal(liveDuplicate(runsFolder, key, alive), null);
	writeLiveRun('run-live', {}, 9999);
	assert.equal(liveDuplicate(runsFolder, key, alive), null);
});

test('a different case set, variant or harness is allowed beside a live run', () => {
	writeLiveRun('run-live');
	assert.equal(liveDuplicate(runsFolder, { ...key, cases: ['a-case'] }, alive), null);
	assert.equal(liveDuplicate(runsFolder, { ...key, variant: 'without-skill' }, alive), null);
	assert.equal(liveDuplicate(runsFolder, { ...key, fingerprint: 'other-current' }, alive), null);
});

test('no runs folder is no duplicate', () => {
	assert.equal(liveDuplicate(path.join(evalsDir, 'missing'), key, alive), null);
});
