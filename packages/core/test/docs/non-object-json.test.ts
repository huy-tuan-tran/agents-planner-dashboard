// The task ids a doc can follow come from plan.json and state.json; a file holding valid JSON of the wrong shape (null, a number, a string, an
// array) adds no ids, exactly like a missing file, instead of throwing a TypeError.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { taskIdsOf } from '@agent-planner/core/storage/doc-store.ts';

const base = mkdtempSync(path.join(tmpdir(), 'dashboard-docs-non-object-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const NOT_OBJECTS = ['null', '42', '"text"', '[1, 2]'];

test('taskIdsOf reads a plan.json or state.json holding no object like a missing one', () => {
	assert.deepEqual([...taskIdsOf(base, 'no-such-plan')], []);
	for (const [index, content] of NOT_OBJECTS.entries()) {
		const id = `ids-${index}`;
		const dir = path.join(base, 'plans', id);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'plan.json'), content);
		writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ tasks: [{ id: 's-1' }] }));
		assert.deepEqual([...taskIdsOf(base, id)], ['s-1'], `plan.json ${content}`);
		writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ tasks: [{ id: 'p-1' }] }));
		writeFileSync(path.join(dir, 'state.json'), content);
		assert.deepEqual([...taskIdsOf(base, id)], ['p-1'], `state.json ${content}`);
	}
});
