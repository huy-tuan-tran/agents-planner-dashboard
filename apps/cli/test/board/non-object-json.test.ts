// plan.ts reads plan.json and state.json through loadPlan / loadState. A file that holds valid JSON of the wrong shape (null, a number, a
// string, an array) reads as null, which plan.ts treats exactly like a missing file; the round trip of a real file is in plan-store.test.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { loadPlan, loadState } from '../../src/plan-store.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'dashboard-plan-store-non-object-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NOT_OBJECTS = ['null', '42', '"text"', '[1, 2]'];

test('loadPlan reads a plan.json holding no object as null', () => {
	for (const content of NOT_OBJECTS) {
		const file = path.join(dir, 'plan.json');
		writeFileSync(file, content);
		assert.equal(loadPlan(file), null, content);
	}
});

test('loadState reads a state.json holding no object as null', () => {
	for (const content of NOT_OBJECTS) {
		const file = path.join(dir, 'state.json');
		writeFileSync(file, content);
		assert.equal(loadState(file), null, content);
	}
});
