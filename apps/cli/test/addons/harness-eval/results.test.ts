// The results folder: run.json written up front, grades per attempt, an unfinished attempt counted as an error, and the summary round trip.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import type { GraderResult } from '../../../src/addons/harness-eval/grade.ts';
import { RUN_SCHEMA, buildSummary, hasRun, loadRunGrades, readGrades, readRun, readSummary, runDir, runId, updateAttempt, writeGrades, writeRun, writeSummary } from '../../../src/addons/harness-eval/results.ts';
import type { RunFile } from '../../../src/addons/harness-eval/results.ts';

const evalsDir = mkdtempSync(path.join(tmpdir(), 'harness-eval-results-'));
afterAll(() => rmSync(evalsDir, { recursive: true, force: true }));

const grader = (id: string, pass: boolean | null): GraderResult => ({ id, type: 'check', rules: ['rule:1'], weight: 1, pass, detail: '', costUsd: 0.01 });

const run: RunFile = {
	schema: RUN_SCHEMA,
	id: runId('20261125-1200', 'base', 'cc5155e'),
	variant: 'base',
	harness: { sha: 'cc5155e', dirty: false, fingerprint: 'fp1', files: { 'skills/agent-planner/SKILL.md': 'aa' } },
	model: 'sonnet',
	runs: 2,
	cases: ['alpha'],
	attempts: [
		{ case: 'alpha', n: 1, sandbox: '/tmp/s1', sessionId: 'S1', status: 'pending' },
		{ case: 'alpha', n: 2, sandbox: '/tmp/s2', sessionId: 'S2', status: 'pending' },
	],
	costUsd: 0.5,
};
const dir = runDir(evalsDir, run.id);

test('the run id and folder follow <stamp>-<variant>-<sha> under _runs', () => {
	assert.equal(run.id, '20261125-1200-base-cc5155e');
	assert.equal(dir, path.join(evalsDir, '_runs', run.id));
	assert.equal(hasRun(evalsDir, run.id), false);
});

test('run.json round trips and an attempt is updated in place', () => {
	writeRun(dir, run);
	assert.equal(hasRun(evalsDir, run.id), true);
	assert.deepEqual(readRun(dir), run);
	updateAttempt(dir, 'alpha', 1, { status: 'done' });
	assert.equal(readRun(dir)?.attempts[0]?.status, 'done');
	assert.throws(() => updateAttempt(dir, 'alpha', 9, { status: 'done' }));
	assert.equal(readRun(path.join(evalsDir, 'nowhere')), null);
});

test('grades round trip, and an attempt without grades or not done counts as unfinished', () => {
	writeGrades(dir, 'alpha', 1, { graders: [grader('a', true), grader('b', null)] });
	assert.deepEqual(readGrades(dir, 'alpha', 1)?.graders.map((entry) => entry.pass), [true, null]);
	assert.equal(readGrades(dir, 'alpha', 2), null);
	const loaded = loadRunGrades(dir);
	assert.deepEqual(loaded.map((entry) => [entry.n, entry.unfinished ?? false, entry.graders.length]), [[1, false, 2], [2, true, 0]]);
	writeGrades(dir, 'alpha', 2, { graders: [grader('a', true)] });
	assert.equal(loadRunGrades(dir)[1]?.unfinished, true);
});

test('the summary holds the roll-up and the cost, and round trips', () => {
	updateAttempt(dir, 'alpha', 2, { status: 'done' });
	const summary = buildSummary(readRun(dir) ?? run, loadRunGrades(dir));
	assert.equal(summary.attempts, 2);
	assert.equal(summary.errors, 1);
	assert.equal(summary.score, 1);
	assert.ok(Math.abs(summary.costUsd - 0.53) < 1e-9);
	writeSummary(dir, summary);
	assert.deepEqual(readSummary(dir), summary);
});
