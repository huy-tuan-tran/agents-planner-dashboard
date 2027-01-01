// apps/hooks/tool-guard.ts as a process: the PreToolUse hook JSON on stdin, the deny decision on stdout (the shape the chat host's guard
// answers), nothing for a call that names nothing the flags guard, and exit 2 for a flag it cannot read.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'bun:test';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'hooks', 'tool-guard.ts');
const FLAGS = ['--port', '4173', '--deny-path', 'skills/agent-planner/evals', '--deny-cli', 'plan.ts', '--caller', 'the eval session'];

function run(args: string[], stdin: string) {
	const result = spawnSync('bun', [script, ...args], { input: stdin, encoding: 'utf8' });
	return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}
const preToolUse = (tool_name: string, tool_input: unknown) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input });

describe('tool-guard.ts', () => {
	test('a denied call prints the deny decision with the caller named', () => {
		const { stdout, status } = run(FLAGS, preToolUse('Bash', { command: 'curl http://localhost:4173/api/state' }));
		assert.equal(status, 0);
		assert.deepEqual(JSON.parse(stdout), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'the eval session may not call the dashboard that drives it (port 4173)' } });
	});

	test('a repeated --port guards every port given (the live dashboard and an eval stand-in)', () => {
		const flags = ['--port', '4173', '--port', '51234', '--caller', 'the eval session'];
		for (const [port, command] of [['4173', 'curl http://127.0.0.1:4173/'], ['51234', 'curl http://localhost:51234/api/health']] as const) {
			const { stdout, status } = run(flags, preToolUse('Bash', { command }));
			assert.equal(status, 0);
			assert.equal(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason, `the eval session may not call the dashboard that drives it (port ${port})`);
		}
	});

	test('each flag denies its own call: a path, a CLI', () => {
		const path = JSON.parse(run(FLAGS, preToolUse('Read', { file_path: '/repo/skills/agent-planner/evals/a.md' })).stdout);
		assert.equal(path.hookSpecificOutput.permissionDecision, 'deny');
		const cli = JSON.parse(run(FLAGS, preToolUse('Bash', { command: 'bun apps/cli/plan.ts add x' })).stdout);
		assert.equal(cli.hookSpecificOutput.permissionDecisionReason, 'the eval session may not run plan.ts');
	});

	test('a call that names nothing guarded, another event, or unreadable input prints nothing and exits 0', () => {
		for (const stdin of [preToolUse('Bash', { command: 'ls /tmp' }), preToolUse('Read', { file_path: 'README.md' }), JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'curl localhost:4173' } }), 'not json', '']) {
			const { stdout, status } = run(FLAGS, stdin);
			assert.equal(stdout, '', stdin);
			assert.equal(status, 0, stdin);
		}
	});

	test('a flag it cannot read exits 2 with the problem on stderr', () => {
		const { stdout, stderr, status } = run(['--port', 'abc'], preToolUse('Bash', { command: 'ls' }));
		assert.equal(status, 2);
		assert.equal(stdout, '');
		assert.match(stderr, /--port needs a port number/);
	});
});
