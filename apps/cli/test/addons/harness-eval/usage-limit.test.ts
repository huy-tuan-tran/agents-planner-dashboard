// A usage-limit end of an attempt: detected in the failure text, the launch queue stops, the rest are recorded as not started, and the report counts them apart from failures.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { runLaunchQueue } from '../../../src/addons/harness-eval/launch-queue.ts';
import { RUN_SCHEMA, buildSummary, loadRunGrades, runDir, updateAttempt, writeRun } from '../../../src/addons/harness-eval/results.ts';
import type { RunFile } from '../../../src/addons/harness-eval/results.ts';
import { poolByHarness } from '../../../src/addons/harness-eval/rollup.ts';
import { usageLimitOf } from '../../../src/addons/harness-eval/stream.ts';

const evalsDir = mkdtempSync(path.join(tmpdir(), 'harness-eval-usage-limit-'));
afterAll(() => rmSync(evalsDir, { recursive: true, force: true }));

const LIMIT = "the session ended with success: You've hit your 5-hour limit · resets 2:30pm (Asia/Saigon)";

test('the 2026-12-17 failure text is a usage limit with its reset time; other failures are not', () => {
	assert.deepEqual(usageLimitOf(LIMIT), { message: LIMIT, resetsAt: '2:30pm (Asia/Saigon)' });
	assert.equal(usageLimitOf('Claude usage limit reached')?.resetsAt, null);
	assert.equal(usageLimitOf('Reached max turns'), null);
	assert.equal(usageLimitOf('timed out after 600s'), null);
	assert.equal(usageLimitOf(null), null);
});

test('after an attempt ends on the usage limit no later attempt is launched', async () => {
	const launched: number[] = [];
	const queue = await runLaunchQueue(6, 1, async (index) => {
		launched.push(index);
		return index === 1 ? LIMIT : null;
	});
	assert.deepEqual(launched, [0, 1]);
	assert.deepEqual(queue.notStarted, [2, 3, 4, 5]);
	assert.equal(queue.limit?.index, 1);
	assert.equal(queue.limit?.resetsAt, '2:30pm (Asia/Saigon)');
});

test('with jobs at once the attempts in flight finish and nothing new starts', async () => {
	const launched: number[] = [];
	const queue = await runLaunchQueue(8, 3, async (index) => {
		launched.push(index);
		return LIMIT;
	});
	assert.deepEqual(launched, [0, 1, 2]);
	assert.deepEqual(queue.notStarted, [3, 4, 5, 6, 7]);
});

test('a run with no usage limit launches everything', async () => {
	const queue = await runLaunchQueue(4, 2, async (index) => (index === 2 ? 'Reached max turns' : null));
	assert.deepEqual([queue.limit, queue.notStarted], [null, []]);
});

test('not started attempts are counted apart from failures and left out of the score and of pooling', () => {
	const run: RunFile = {
		schema: RUN_SCHEMA,
		id: '20261217-0715-current-04dd88ea',
		variant: 'current',
		harness: { sha: '04dd88ea', dirty: false, fingerprint: 'fp', files: {} },
		model: 'sonnet',
		runs: 3,
		cases: ['alpha'],
		attempts: [1, 2, 3].map((n) => ({ case: 'alpha', n, sandbox: '', sessionId: `S${n}`, status: 'pending' as const })),
		costUsd: 0,
	};
	const dir = runDir(evalsDir, run.id);
	writeRun(dir, run);
	updateAttempt(dir, 'alpha', 1, { status: 'error' });
	updateAttempt(dir, 'alpha', 2, { status: 'not-started' });
	updateAttempt(dir, 'alpha', 3, { status: 'not-started' });
	const grades = loadRunGrades(dir);
	const summary = buildSummary({ ...run }, grades);
	assert.deepEqual([summary.attempts, summary.unfinished, summary.notStarted, summary.errors], [3, 1, 2, 1]);
	assert.deepEqual(poolByHarness([{ id: run.id, fingerprint: 'fp', attempts: grades }]).get('fp')?.map((attempt) => attempt.n), [1]);
});
