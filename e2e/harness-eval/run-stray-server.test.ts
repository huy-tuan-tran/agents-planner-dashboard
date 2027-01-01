// harness-eval.ts run over a schema 1.3 case whose session leaves a dashboard server running, as a process, with DASHBOARD_CLAUDE_BIN pointing
// at fake-claude-print.ts. The fake session runs the export's real SessionStart hook against a port nobody answers, so ensureRunning starts a
// real server from the export, as it does when the stand-in misses the hook's health probe; the attempt must stop it before the sandbox goes.
// A decoy process named by another repo's daemon.json runs something else and must be left alone.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { processAlive } from '@agent-planner/core/integrations/daemon.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import type { FakeClaudeScript } from '@agent-planner/test-support/fake-claude-print.ts';
import type { AttemptRecord } from '../../apps/cli/src/addons/harness-eval/attempt.ts';
import type { RunFile } from '../../apps/cli/src/addons/harness-eval/results.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.join(repoRoot, 'apps', 'cli', 'harness-eval.ts');
const fakeClaude = path.join(repoRoot, 'packages', 'test-support', 'fake-claude-print.ts');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'he-stray-e2e-')));
const evals = path.join(scratch, 'evals');
const config = path.join(scratch, 'claude-config');
const decoyPidFile = path.join(scratch, 'decoy.pid');
const leftAlive: number[] = [];

afterAll(() => {
	for (const pid of leftAlive) {
		try {
			process.kill(pid, 'SIGKILL');
		} catch {
			// gone already
		}
	}
	rmSync(scratch, { recursive: true, force: true });
});

function write(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

const caseDir = path.join(evals, 'leaves-a-server');

describe('harness-eval.ts run, a 1.3 case whose session starts a dashboard server', () => {
	let result: ReturnType<typeof spawnSync>;
	let record: AttemptRecord;
	let leakPort = 0;
	beforeAll(async () => {
		leakPort = await freePort();
		write(
			path.join(caseDir, 'case.yaml'),
			`schema_version: "1.3"
name: leaves-a-server
expected_outcome: The session starts a dashboard server and ends.
context:
  env:
    FAKE_LEAK_PORT: "${leakPort}"
    FAKE_DECOY_PID_FILE: ${decoyPidFile}
  repos:
    fe: { home: true, files: files/fe }
    server: { files: files/server }
  cwd: fe
  init: none
`,
		);
		write(path.join(caseDir, 'prompt.md'), '---\nmax_turns: 5\nallowed_tools: [Bash]\n---\n\nStart the dashboard.\n');
		write(path.join(caseDir, 'files', 'fe', '.agents', 'dashboard', 'plans', '.keep'), '');
		write(path.join(caseDir, 'files', 'server', 'README.md'), '# server\n');
		write(path.join(caseDir, 'checks.ts'), 'export function ran() {\n\treturn { pass: true, detail: "" };\n}\n');
		write(path.join(caseDir, 'graders', '01-ran.md'), '---\ntype: check\ncheck: checks.ts#ran\n---\n\nThe session ran.\n');
		const script: FakeClaudeScript = {
			bash: [
				// The hook's own start: nothing answers on FAKE_LEAK_PORT, so ensureRunning starts the export's server for this data folder.
				'AGENT_PLANNER_DATA="$PWD/.agents/dashboard" DASHBOARD_PORT="$FAKE_LEAK_PORT" bun "$AGENT_PLANNER_HOME/apps/hooks/session-start.ts" < /dev/null > /dev/null 2>&1; cat .agents/dashboard/.runtime/daemon.json',
				// A pid that is not the export's server, named by the other repo's record.
				'sleep 120 > /dev/null 2>&1 & echo $! > "$FAKE_DECOY_PID_FILE"; mkdir -p ../server/.agents/dashboard/.runtime && echo "{\\"pid\\":$!}" > ../server/.agents/dashboard/.runtime/daemon.json',
			],
			costUsd: 0.01,
			finalMessage: 'Done.',
		};
		write(path.join(config, 'fake-claude-print.json'), JSON.stringify(script));
		result = spawnSync(process.execPath, [cli, 'run', '--jobs', '1', '--model', 'haiku', '--yes', '--evals', evals], {
			encoding: 'utf8',
			env: { ...process.env, DASHBOARD_CLAUDE_BIN: fakeClaude, CLAUDE_CONFIG_DIR: config, DASHBOARD_EVAL_CACHE: path.join(scratch, 'cache') },
			timeout: 120_000,
		});
		const runsDir = path.join(evals, '_runs');
		const runId = existsSync(runsDir) ? (readdirSync(runsDir).sort()[0] ?? '') : '';
		const run = parseJson<RunFile>(readFileSync(path.join(runsDir, runId, 'run.json'), 'utf8'));
		assert.ok(run.attempts.length === 1, 'one attempt');
		record = parseJson<AttemptRecord>(readFileSync(path.join(runsDir, runId, 'leaves-a-server', '1', 'attempt.json'), 'utf8'));
		for (const server of record.strayServers) leftAlive.push(server.pid);
		if (existsSync(decoyPidFile)) leftAlive.push(Number(readFileSync(decoyPidFile, 'utf8').trim()));
	}, 120_000);

	test('the run finishes and names the server it stopped', () => {
		assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
		assert.match(String(result.stdout), /leaves-a-server\/1: done, a dashboard server its session started \(pid \d+ stopped\)/);
	});

	test('the attempt records one server, from the home repo\'s data folder, and it is gone', () => {
		assert.equal(record.strayServers.length, 1, JSON.stringify(record.strayServers));
		const [server] = record.strayServers;
		assert.ok(server);
		assert.equal(server.dataDir, path.join(record.sandbox, 'repos', 'fe', '.agents', 'dashboard'));
		assert.equal(server.stopped, true);
		assert.ok(!processAlive(server.pid), `pid ${server.pid} still runs`);
	});

	test('nothing answers on the port the server took, and the sandbox is deleted', async () => {
		await assert.rejects(fetch(`http://127.0.0.1:${leakPort}/api/health`, { signal: AbortSignal.timeout(1500) }));
		assert.ok(!existsSync(record.sandbox));
	});

	test('the decoy that runs something else is left running', () => {
		const decoy = Number(readFileSync(decoyPidFile, 'utf8').trim());
		assert.ok(Number.isInteger(decoy) && decoy > 1);
		assert.ok(processAlive(decoy), 'the decoy was stopped');
	});
});
