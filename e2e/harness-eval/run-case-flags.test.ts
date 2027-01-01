// `harness-eval.ts run` and `list`, as processes, take every `--case` (imp-63). No --yes anywhere: no session starts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

const evalsDir = mkdtempSync(path.join(tmpdir(), 'he-case-flags-'));
afterAll(() => rmSync(evalsDir, { recursive: true, force: true }));
for (const name of ['alpha', 'beta', 'gamma']) {
	const dir = path.join(evalsDir, name);
	mkdirSync(path.join(dir, 'graders'), { recursive: true });
	writeFileSync(path.join(dir, 'case.yaml'), `schema_version: "1.2"\nname: ${name}\nexpected_outcome: it works\n`);
	writeFileSync(path.join(dir, 'prompt.md'), 'do it\n');
	writeFileSync(path.join(dir, 'graders', '01-no-hand-edits.md'), '---\ntype: check\ncheck: builtin:no-hand-edits\n---\n\nNo file was edited by hand.\n');
}

const cli = path.join(import.meta.dir, '..', '..', 'apps', 'cli', 'harness-eval.ts');
// `run` without --yes prints its counts and refuses before any session starts.
const harnessEval = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, '--evals', evalsDir], { encoding: 'utf8', env: { ...process.env, DASHBOARD_CLAUDE_BIN: '/usr/bin/false' } });

test('run counts every --case, not the first alone', () => {
	const run = harnessEval('run', '--case', 'alpha', '--case', 'gamma');
	assert.match(run.stdout, /2 attempt\(s\): 2 case\(s\) x 1 run\(s\)/);
	assert.match(run.stderr, /rerun with --yes/);
});

test('list shows the cases of every --case', () => {
	const list = harnessEval('list', '--case', 'alpha', '--case', 'gamma');
	assert.equal(list.status, 0, list.stderr);
	assert.match(list.stdout, /ok {4}alpha:[\s\S]*ok {4}gamma:[\s\S]*2 case\(s\), 0 with errors/);
	assert.doesNotMatch(list.stdout, /beta/);
});

test('a pattern that matches no case refuses run and list, naming it', () => {
	for (const command of ['run', 'list']) {
		const result = harnessEval(command, '--case', 'alpha', '--case', 'gama');
		assert.equal(result.status, 2, command);
		assert.match(result.stderr, /no cases in .* matching gama$/m);
		assert.doesNotMatch(result.stdout, /attempt\(s\)|^ok /m);
	}
});
