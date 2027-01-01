// importSpecPaths (apps/cli/src/spec-import.ts): a spec value with a path becomes the name it is stored under, with the copy it needs; the
// CLI round trip (plan.ts task add|edit|apply --spec, then plan.ts spec) runs in e2e/board/plan-edit.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { PlanEditError, type PlanOp } from '../../src/plan-edit.ts';
import { importSpecPaths } from '../../src/spec-import.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-spec-import-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const specsDir = path.join(tmp, 'plan', 'specs');
mkdirSync(specsDir, { recursive: true });
writeFileSync(path.join(specsDir, 'kept.md'), '# kept');
writeFileSync(path.join(tmp, 'outside.md'), '# outside');
const context = { specsDir, cwd: tmp, wildcard: false };

test('a plain name stays; a path to an .md file becomes <task>.md with a copy; one already in specs/ keeps its name without a copy', () => {
	const ops: PlanOp[] = [
		{ op: 'edit', id: 'a', spec: 'plain.md' },
		{ op: 'edit', id: 'b', spec: './outside.md' },
		{ op: 'add', id: 'c', phase: 'P', spec_file: path.join(specsDir, 'kept.md') },
	];
	const { ops: rewritten, copies } = importSpecPaths(ops, context);
	assert.deepEqual(rewritten, [{ op: 'edit', id: 'a', spec: 'plain.md' }, { op: 'edit', id: 'b', spec: 'b.md' }, { op: 'add', id: 'c', phase: 'P', spec_file: 'kept.md' }]);
	assert.deepEqual(copies, [{ task: 'b', from: path.join(tmp, 'outside.md'), to: path.join(specsDir, 'b.md'), name: 'b.md' }]);
});

test("a split's sub-tasks are rewritten too: the first under the split task's id", () => {
	const { ops, copies } = importSpecPaths([{ op: 'split', id: 's', into: [{ spec: path.join(tmp, 'outside.md') }, { id: 's2', spec: 'x.md' }] }], context);
	assert.deepEqual(ops, [{ op: 'split', id: 's', into: [{ spec: 's.md' }, { id: 's2', spec: 'x.md' }] }]);
	assert.deepEqual(copies.map((copy) => copy.name), ['s.md']);
});

test('refused: a path that is not an existing .md file, a path for a wildcard task, a path with no usable task id', () => {
	assert.throws(() => importSpecPaths([{ op: 'edit', id: 'a', spec: './missing.md' }], context), PlanEditError);
	assert.throws(() => importSpecPaths([{ op: 'edit', id: 'a', spec: tmp }], context), /is a path but not an existing \.md file/);
	assert.throws(() => importSpecPaths([{ op: 'edit', id: 'w', spec: './outside.md' }], { ...context, wildcard: true }), /wildcard task's spec is a file name/);
	assert.throws(() => importSpecPaths([{ op: 'edit', id: '../x', spec: './outside.md' }], context), /needs a valid task id/);
});
