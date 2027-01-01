// A plan's plan.json, state.json or plan-meta.json that holds valid JSON of the wrong shape (null, a number, a string, an array) reads
// exactly like a missing one: the sub plan readers fall back instead of throwing a TypeError, and a plan-meta.json update starts afresh.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { updatePlanMeta } from '@agent-planner/core/storage/plans.ts';
import { planTasks, progressOf } from '@agent-planner/core/storage/subplans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const base = mkdtempSync(path.join(tmpdir(), 'dashboard-plans-non-object-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const NOT_OBJECTS = ['null', '42', '"text"', '[1, 2]'];

/** A plan folder holding one file with `content`; -> the plan id. */
function planHolding(id: string, file: string, content: string): string {
	const dir = path.join(base, 'plans', id);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, file), content);
	return id;
}

test('planTasks reads a plan.json holding no object like a missing one: no tasks', () => {
	assert.deepEqual(planTasks(base, 'no-such-plan'), []);
	for (const [index, content] of NOT_OBJECTS.entries()) assert.deepEqual(planTasks(base, planHolding(`tasks-${index}`, 'plan.json', content)), [], content);
});

test('progressOf reads a state.json holding no object like a missing one: nothing counted', () => {
	const none = { total: 0, done: 0, running: 0 };
	assert.deepEqual(progressOf(base, 'no-such-plan'), none);
	for (const [index, content] of NOT_OBJECTS.entries()) assert.deepEqual(progressOf(base, planHolding(`progress-${index}`, 'state.json', content)), none, content);
});

test('updatePlanMeta replaces a plan-meta.json holding no object, as it creates a missing one', () => {
	for (const [index, content] of NOT_OBJECTS.entries()) {
		const dir = path.join(base, 'plans', planHolding(`meta-${index}`, 'plan-meta.json', content));
		updatePlanMeta(dir, { status: 'done' });
		assert.deepEqual(parseJson(readFileSync(path.join(dir, 'plan-meta.json'), 'utf8')), { status: 'done' }, content);
	}
});
