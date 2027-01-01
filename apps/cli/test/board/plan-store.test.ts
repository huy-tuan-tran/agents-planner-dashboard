// Pure-ish apps/cli/src/plan-store.ts helpers: ready computation, status mapping, state.json
// sync, the plan.md table/Progress-Log updater, and the generated dashboard doc.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import type { StateFile } from '../../src/plan-store.ts';
import type { PlanManifest } from '@agent-planner/core/types/plans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';
import {
	appendHistory,
	appendVerifyLogRow,
	computeReady,
	findTask,
	loadPlan,
	renderPlanMarkdown,
	savePlan,
	summarize,
	syncStateTask,
	toStateStatus,
	updatePlanMarkdown,
	writePlanStatusDoc,
} from '../../src/plan-store.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'plan-store-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function samplePlan(): PlanManifest {
	return {
		planFile: '.agents/plans/sample.md',
		tasks: [
			{ id: '0-1', wave: null, phase: 'Phase 0', title: 'Foundations', owner: 'coordinator', depends_on: [], status: 'done', outcome: 'ok', evidence: 'a.md' },
			{ id: '1-A1', wave: 'A', phase: 'Phase 1', title: 'Shells', owner: 'wa1', depends_on: ['0-1'], status: 'done', outcome: 'ok', evidence: 'b.md' },
			{ id: '2-B1', wave: 'B', phase: 'Phase 2', title: 'HUD', owner: 'wb1', depends_on: ['1-A1'], status: 'running', outcome: 'mid-flight' },
			{ id: '3-C1', wave: 'C', phase: 'Phase 3', title: 'Axies', owner: 'wc1', depends_on: ['1-A1'], status: 'pending', outcome: 'not started', evidence: 'spec.md' },
			{ id: '3-C2', wave: 'C', phase: 'Phase 3', title: 'Lands', owner: 'wc2', depends_on: ['3-C1'], status: 'pending', outcome: 'blocked on C1', evidence: 'spec2.md' },
		],
	};
}

test('computeReady: satisfied deps and not already started/finished', () => {
	const plan = samplePlan();
	const ready = computeReady(plan).map((task) => task.id);
	assert.deepEqual(ready, ['3-C1']);
});

test('summarize counts every status bucket, including zero ones', () => {
	const counts = summarize(samplePlan());
	assert.equal(counts.done, 2);
	assert.equal(counts.running, 1);
	assert.equal(counts.pending, 2);
	assert.equal(counts.blocked, 0);
	assert.equal(counts['needs-rerun'], 0);
});

test('findTask returns undefined for an unknown id', () => {
	assert.equal(findTask(samplePlan(), '9-9'), undefined);
	assert.equal(findTask(samplePlan(), '0-1')?.title, 'Foundations');
});

test('toStateStatus collapses plan.json statuses onto state.json ones', () => {
	assert.equal(toStateStatus('done'), 'done');
	assert.equal(toStateStatus('running'), 'running');
	assert.equal(toStateStatus('needs-rerun'), 'running');
	assert.equal(toStateStatus('ready'), 'pending');
	assert.equal(toStateStatus('blocked'), 'blocked');
	assert.equal(toStateStatus('pending'), 'pending');
	assert.equal(toStateStatus('made-up'), 'pending');
});

test('syncStateTask updates an existing row in place and preserves unrelated fields', () => {
	const state: StateFile = { tasks: [{ id: '3-C1', order: 18, phase: 'Phase 3', title: 'old title', owner: 'old', status: 'pending', note: 'old note', updatedAt: '2020-01-01T00:00:00Z' }] };
	syncStateTask(state, { id: '3-C1', phase: 'Phase 3', title: 'Axies', owner: 'wc1', status: 'ready', outcome: 'dispatched' });
	assert.equal(state.tasks?.length, 1);
	assert.equal(state.tasks?.[0]?.order, 18, 'order is preserved from the existing row');
	assert.equal(state.tasks?.[0].status, 'pending', 'ready maps to pending for state.json');
	assert.equal(state.tasks?.[0].note, 'dispatched');
	assert.notEqual(state.tasks?.[0].updatedAt, '2020-01-01T00:00:00Z');
});

test('syncStateTask appends a new row when the task is not yet in state.json', () => {
	const state: StateFile = { tasks: [] };
	syncStateTask(state, { id: '4-1', phase: 'Phase 4', title: 'Phaser UI', owner: 'p4', status: 'running', outcome: 'started' });
	assert.equal(state.tasks?.length, 1);
	assert.equal(state.tasks?.[0]?.id, '4-1');
	assert.equal(state.tasks?.[0].status, 'running');
});

test('loadPlan / savePlan round-trip', () => {
	const file = path.join(dir, 'plan.json');
	const plan = samplePlan();
	savePlan(file, plan);
	const reloaded = loadPlan(file);
	assert.deepEqual(reloaded, plan);
	assert.ok(readFileSync(file, 'utf8').endsWith('\n'));
});

test('appendHistory appends one JSON line per call and creates the parent dir', () => {
	const file = path.join(dir, 'nested', 'history.jsonl');
	appendHistory(file, { at: 't1', id: 'a', from: 'pending', to: 'running' });
	appendHistory(file, { at: 't2', id: 'a', from: 'running', to: 'done' });
	const lines = readFileSync(file, 'utf8').trim().split('\n');
	assert.equal(lines.length, 2);
	assert.equal(parseJson<{ to: string }>(defined(lines[1], 'the second history line')).to, 'done');
});

test('appendVerifyLogRow adds a markdown table row and fixes a missing trailing newline', () => {
	const file = path.join(dir, 'verify-log.md');
	writeFileSync(file, '| Time | Task | Iteration | Verdict | Notes |\n| --- | --- | --- | --- | --- |\n| 2026-01-01 | X | 1 | PASS | first'); // no trailing \n
	appendVerifyLogRow(file, { date: '2026-01-02', task: '-', iteration: '-', verdict: 'decision', notes: 'second' });
	const content = readFileSync(file, 'utf8');
	const lines = content.trim().split('\n');
	assert.equal(lines.length, 4, 'header + separator + the pre-existing row + the appended row');
	assert.equal(lines.at(-1), '| 2026-01-02 | - | - | decision | second |');
});

test('updatePlanMarkdown updates the Phase 0 table row and appends a Progress Log line', () => {
	const file = path.join(dir, 'plan-phase0.md');
	writeFileSync(
		file,
		['# Plan', '', '| # | Task | Output |', '|---|---|---|', '| 0.1 | Build the DS locally. | `package.json` |', '', '## Progress Log', '', '### 2020-01-01', '', '- old entry', ''].join('\n'),
	);
	const now = '2026-10-12T06:00:00.000Z';
	const result = updatePlanMarkdown(file, { id: '0-1', title: 'Build DS locally', status: 'done', outcome: 'linked' }, now);
	assert.equal(result.tableUpdated, true);
	const content = readFileSync(file, 'utf8');
	assert.match(content, /\| 0\.1 \| Build the DS locally\. \| `package\.json` \(status: done\) \|/);
	assert.match(content, /### 2026-10-12/);
	assert.match(content, /- \[plan\.ts\] 0-1 Build DS locally -> done\. linked/);
});

test('updatePlanMarkdown is idempotent on the table cell across repeated calls for the same id', () => {
	const file = path.join(dir, 'plan-idempotent.md');
	writeFileSync(file, ['| # | Task | Output |', '|---|---|---|', '| 0.2 | Spike. | `spike.md` |', '', '## Progress Log', ''].join('\n'));
	updatePlanMarkdown(file, { id: '0-2', title: 'Spike', status: 'running', outcome: 'started' }, '2026-10-12T00:00:00.000Z');
	updatePlanMarkdown(file, { id: '0-2', title: 'Spike', status: 'done', outcome: 'finished' }, '2026-10-12T01:00:00.000Z');
	const content = readFileSync(file, 'utf8');
	assert.match(content, /\| 0\.2 \| Spike\. \| `spike\.md` \(status: done\) \|/);
	assert.doesNotMatch(content, /status: running/);
	// two calls on the same day append two Progress Log lines under one heading, not two headings
	assert.equal((content.match(/### 2026-10-12/g) ?? []).length, 1);
	assert.equal((content.match(/\[plan\.ts\] 0-2/g) ?? []).length, 2);
});

test('updatePlanMarkdown matches wave A table rows and wave B/C bullet lines', () => {
	const file = path.join(dir, 'plan-waves.md');
	writeFileSync(
		file,
		[
			'| Worker | Owns | Maps to |',
			'|---|---|---|',
			'| A1 Shells | `components/wood-frame-dialog` | `Dialog.WoodFrame` |',
			'',
			'- **B1:** `app-shell/hud/**` and `components/app-toast`.',
			'- **C1:** `axies`, `land-items`.',
			'',
			'## Progress Log',
			'',
		].join('\n'),
	);
	updatePlanMarkdown(file, { id: '1-A1', title: 'Shells', status: 'done', outcome: 'ok' }, '2026-10-12T00:00:00.000Z');
	updatePlanMarkdown(file, { id: '2-B1', title: 'HUD', status: 'running', outcome: 'mid-flight' }, '2026-10-12T00:00:00.000Z');
	updatePlanMarkdown(file, { id: '3-C1', title: 'Axies', status: 'ready', outcome: 'dispatched' }, '2026-10-12T00:00:00.000Z');
	const content = readFileSync(file, 'utf8');
	assert.match(content, /\| A1 Shells \| `components\/wood-frame-dialog` \| `Dialog\.WoodFrame` \(status: done\) \|/);
	assert.match(content, /- \*\*B1:\*\* `app-shell\/hud\/\*\*` and `components\/app-toast`\. — \*\*status: running\*\*/);
	assert.match(content, /- \*\*C1:\*\* `axies`, `land-items`\. — \*\*status: ready\*\*/);
});

test('updatePlanMarkdown with no matching row (Phase 4/5) still appends a Progress Log line', () => {
	const file = path.join(dir, 'plan-phase4.md');
	writeFileSync(file, ['Phase 4 is prose, not a table.', '', '## Progress Log', ''].join('\n'));
	const result = updatePlanMarkdown(file, { id: '4-1', title: 'Phaser UI', status: 'ready', outcome: 'drafted' }, '2026-10-12T00:00:00.000Z');
	assert.equal(result.tableUpdated, false);
	assert.match(readFileSync(file, 'utf8'), /- \[plan\.ts\] 4-1 Phaser UI -> ready\. drafted/);
});

test('updatePlanMarkdown is a no-op when the plan file does not exist', () => {
	const result = updatePlanMarkdown(path.join(dir, 'does-not-exist.md'), { id: '0-1', title: 'x', status: 'done' }, '2026-10-12T00:00:00.000Z');
	assert.deepEqual(result, { tableUpdated: false, logAppended: false });
});

test('renderPlanMarkdown groups by wave (falling back to phase) and flags ready tasks', () => {
	const md = renderPlanMarkdown(samplePlan(), 'tera');
	assert.match(md, /^# Plan status/);
	assert.match(md, /## Wave C/);
	assert.match(md, /## Phase 0/);
	assert.match(md, /\| 3-C1 \| Axies \| wc1 \| pending \| ready \| `spec\.md` \|/);
	assert.match(md, /\| 3-C2 \| Lands \| wc2 \| pending \| - \| `spec2\.md` \|/);
	assert.match(md, /Ready: 1 \|/);
	assert.ok(md.includes(`Generated by \`${cliCommand('plan', 'tera')}\``), 'the generated-by line goes through cliCommand, not a hardcoded path');
});

test('savePlan drops verified_by from a task that is no longer done', () => {
	const file = path.join(dir, 'verified.json');
	savePlan(file, { tasks: [{ id: 'a', status: 'done', verified_by: 'v-1 round 1' }, { id: 'b', status: 'needs-rerun', verified_by: 'v-1 round 1' }] });
	const saved = parseJson<PlanManifest>(readFileSync(file, 'utf8'));
	assert.equal(saved.tasks.find((task) => task.id === 'a')?.verified_by, 'v-1 round 1');
	assert.equal(saved.tasks.find((task) => task.id === 'b')?.verified_by, undefined);
});

test('writePlanStatusDoc writes docs/plan-status.md under the dashboard dir', () => {
	const dashboardDir = path.join(dir, 'dash');
	writePlanStatusDoc(dashboardDir, 'tera', samplePlan());
	const content = readFileSync(path.join(dashboardDir, 'docs', 'plan-status.md'), 'utf8');
	assert.match(content, /# Plan status/);
});
