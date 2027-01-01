// harness-eval.ts run with two schema 1.3 attempts at once (--jobs 2), as a process, with DASHBOARD_CLAUDE_BIN pointing at fake-claude-print.ts.
// The second case's scaffold sleeps while its sandbox is built, which blocks the runner's thread; the first attempt's session asks its
// stand-in's /api/health meanwhile (the fake does what the SessionStart hook does, with a 2 s timeout) and must get its answer.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { parseJson, parseJsonLines } from '@agent-planner/test-support/json.ts';
import type { FakeClaudeScript } from '@agent-planner/test-support/fake-claude-print.ts';
import type { AttemptRecord } from '../../apps/cli/src/addons/harness-eval/attempt.ts';
import type { RunFile } from '../../apps/cli/src/addons/harness-eval/results.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'harness-eval.ts');
const fakeClaude = path.join(repoRoot, 'packages', 'test-support', 'fake-claude-print.ts');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'he-parallel-e2e-')));
const evals = path.join(scratch, 'evals');
const config = path.join(scratch, 'claude-config');

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function write(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

function writeCase(name: string, scaffold: string): void {
	const dir = path.join(evals, name);
	write(
		path.join(dir, 'case.yaml'),
		`schema_version: "1.3"
name: ${name}
expected_outcome: The session runs.
context:
  scaffold_script: place.sh
  repos:
    fe: { home: true, files: files/fe }
    server: { files: files/server }
  cwd: fe
  init: none
`,
	);
	write(path.join(dir, 'prompt.md'), '---\nmax_turns: 5\nallowed_tools: [Bash]\n---\n\nGo.\n');
	write(path.join(dir, 'files', 'fe', 'README.md'), '# fe\n');
	write(path.join(dir, 'files', 'server', 'README.md'), '# server\n');
	write(path.join(dir, 'place.sh'), `set -eu\n${scaffold}\n`);
	write(path.join(dir, 'checks.ts'), 'export function ran() {\n\treturn { pass: true, detail: "" };\n}\n');
	write(path.join(dir, 'graders', '01-ran.md'), '---\ntype: check\ncheck: checks.ts#ran\n---\n\nThe session ran.\n');
}

/** What the fake session's SessionStart step got from its stand-in: "health 200", or "health unreachable" when the probe timed out. */
function hookOutput(runDir: string, caseName: string): string {
	const lines = parseJsonLines<{ type?: string; subtype?: string; output?: string }>(readFileSync(path.join(runDir, caseName, '1', 'stream.jsonl'), 'utf8'));
	return lines.find((line) => line.type === 'system' && line.subtype === 'hook_response')?.output ?? '(no hook response)';
}

describe('harness-eval.ts run, two 1.3 attempts at once, one with a slow sandbox build', () => {
	let result: ReturnType<typeof spawnSync>;
	let runDir = '';
	beforeAll(() => {
		writeCase('a-fast', 'true');
		writeCase('b-slow', 'sleep 5');
		const script: FakeClaudeScript = { bash: ['echo ok'], costUsd: 0.01, finalMessage: 'Done.' };
		write(path.join(config, 'fake-claude-print.json'), JSON.stringify(script));
		result = spawnSync(process.execPath, [cli, 'run', '--jobs', '2', '--model', 'haiku', '--yes', '--evals', evals], {
			encoding: 'utf8',
			env: { ...process.env, DASHBOARD_CLAUDE_BIN: fakeClaude, CLAUDE_CONFIG_DIR: config, DASHBOARD_EVAL_CACHE: path.join(scratch, 'cache') },
			timeout: 120_000,
		});
		const runsDir = path.join(evals, '_runs');
		runDir = path.join(runsDir, existsSync(runsDir) ? (readdirSync(runsDir).sort()[0] ?? '') : '');
	}, 120_000);

	test('both attempts finish', () => {
		assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
		const run = parseJson<RunFile>(readFileSync(path.join(runDir, 'run.json'), 'utf8'));
		assert.deepEqual(run.attempts.map((attempt) => [attempt.case, attempt.status]), [['a-fast', 'done'], ['b-slow', 'done']]);
	});

	test('each session\'s health probe got its stand-in\'s answer, the fast one\'s while the slow sandbox was being built', () => {
		assert.equal(hookOutput(runDir, 'a-fast'), 'health 200');
		assert.equal(hookOutput(runDir, 'b-slow'), 'health 200');
	});

	test('no attempt left a dashboard server', () => {
		for (const name of ['a-fast', 'b-slow']) {
			const record = parseJson<AttemptRecord>(readFileSync(path.join(runDir, name, '1', 'attempt.json'), 'utf8'));
			assert.deepEqual(record.strayServers, [], name);
		}
	});
});
