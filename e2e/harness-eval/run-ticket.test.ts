// harness-eval.ts run --ticket <item>, as a process: an eval round an improvement ticket asked for starts only once the user approved that ticket,
// and the ticket id is recorded in run.json. The runner's `claude` is the fake (DASHBOARD_CLAUDE_BIN), so no real session starts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createProject, setImprovementsProject } from '@agent-planner/core/storage/projects.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import type { FakeClaudeScript } from '@agent-planner/test-support/fake-claude-print.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import type { RunFile } from '../../apps/cli/src/addons/harness-eval/results.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'harness-eval.ts');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'he-ticket-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const evals = path.join(scratch, 'evals');
const config = path.join(scratch, 'claude-config');
const data = path.join(scratch, 'data');
const caseDir = path.join(evals, 'demo');
mkdirSync(path.join(caseDir, 'graders'), { recursive: true });
mkdirSync(config, { recursive: true });
writeFileSync(path.join(caseDir, 'case.yaml'), 'schema_version: "1.2"\nname: demo\nexpected_outcome: The session ends.\nrules: [cli:pending]\n');
writeFileSync(path.join(caseDir, 'prompt.md'), '---\nmax_turns: 3\nallowed_tools: [Bash]\n---\n\nDo nothing.\n');
writeFileSync(path.join(caseDir, 'graders', '01-no-hand-edits.md'), '---\ntype: check\ncheck: builtin:no-hand-edits\n---\n\nNo hand edits.\n');
const script: FakeClaudeScript = { bash: [], costUsd: 0.01, finalMessage: 'done' };
writeFileSync(path.join(config, 'fake-claude-print.json'), JSON.stringify(script));

const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
createProject(data, { id: 'apd', title: 'APD', ...CALLER });
setImprovementsProject(data, 'apd', CALLER);
const store = createPendingStore({ root: projectDir(data, 'apd'), useDb: false });
const ticket = (title: string) => store.addItem({ kind: 'ticket', title, body: '## What\n\nx', improves: ['imp-1'] });

const harnessEval = (...args: string[]) =>
	spawnSync(process.execPath, [cli, 'run', ...args, '--case', 'demo', '--runs', '1', '--model', 'haiku', '--yes', '--evals', evals], {
		encoding: 'utf8',
		timeout: 120_000,
		env: { ...process.env, AGENT_PLANNER_DATA: data, DASHBOARD_CLAUDE_BIN: path.join(repoRoot, 'packages', 'test-support', 'fake-claude-print.ts'), CLAUDE_CONFIG_DIR: config, DASHBOARD_EVAL_CACHE: path.join(scratch, 'cache') },
	});
const runCount = () => (existsSync(path.join(evals, '_runs')) ? readdirSync(path.join(evals, '_runs')).length : 0);

describe('run --ticket', () => {
	test('a ticket that waits, was discarded or does not exist starts nothing', () => {
		const waiting = ticket('Improvement: waiting');
		const discarded = ticket('Improvement: discarded');
		assert.equal(store.discard(discarded).ok, true);
		for (const [id, pattern] of [[waiting, /is waiting in project apd/], [discarded, /is rejected in project apd/], ['20260101-ticket-none', /is not in project apd/]] as const) {
			const result = harnessEval('--ticket', id);
			assert.equal(result.status, 2, `${id}: ${result.stdout}`);
			assert.match(result.stderr, pattern);
		}
		assert.equal(runCount(), 0);
	});

	test('an approved ticket (in pickup) starts the run and run.json records its id', () => {
		const approved = ticket('Improvement: approved');
		assert.equal(store.moveToPickup(approved).ok, true);
		const result = harnessEval('--ticket', approved);
		assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
		const [id] = readdirSync(path.join(evals, '_runs'));
		assert.equal(parseJson<RunFile>(readFileSync(path.join(evals, '_runs', id ?? '', 'run.json'), 'utf8')).ticket, approved);
	}, 120_000);
});
