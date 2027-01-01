// `--case` repeats (imp-63): the runner takes a case that matches any pattern. The command line is e2e/harness-eval/run-case-flags.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { loadCases, unmatchedPatterns } from '../../../src/addons/harness-eval/case-format.ts';

const evalsDir = mkdtempSync(path.join(tmpdir(), 'harness-eval-case-flags-'));
afterAll(() => rmSync(evalsDir, { recursive: true, force: true }));
for (const name of ['alpha', 'beta', 'gamma']) {
	const dir = path.join(evalsDir, name);
	mkdirSync(path.join(dir, 'graders'), { recursive: true });
	writeFileSync(path.join(dir, 'case.yaml'), `schema_version: "1.2"\nname: ${name}\nexpected_outcome: it works\n`);
	writeFileSync(path.join(dir, 'prompt.md'), 'do it\n');
	writeFileSync(path.join(dir, 'graders', '01-no-hand-edits.md'), '---\ntype: check\ncheck: builtin:no-hand-edits\n---\n\nNo file was edited by hand.\n');
}

test('loadCases takes a case that matches any of the patterns, each once', () => {
	assert.deepEqual(loadCases(evalsDir, ['gamma', 'alpha', 'al*']).map((evalCase) => evalCase.name), ['alpha', 'gamma']);
});

test('unmatchedPatterns names the patterns no case matches', () => {
	assert.deepEqual(unmatchedPatterns(['alpha', 'beta'], ['al*', 'gama', 'beta']), ['gama']);
});
