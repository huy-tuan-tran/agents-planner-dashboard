// stream.jsonl into the Transcript, from lines shaped like the real `claude -p --output-format stream-json --verbose --include-hook-events`
// (the 2026-11-25 spike): tool calls paired with their results, exit codes from "Exit code N", hook events, the result and its cost, and a
// run that stopped at --max-turns read as a failure.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import { parseStream, runFailure } from '../../../src/addons/harness-eval/stream.ts';

const SESSION = '8fd1f925-59b5-485d-ab04-393bfb622862';
const line = (value: Record<string, unknown>) => JSON.stringify({ ...value, session_id: SESSION, uuid: 'u' });
const toolUse = (id: string, name: string, input: Record<string, unknown>) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null });
const toolResult = (id: string, content: unknown, isError: boolean) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, tool_use_result: isError ? `Error: ${String(content)}` : { stdout: String(content), stderr: '' } });

const STREAM = [
	line({ type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart' }),
	line({ type: 'system', subtype: 'hook_response', hook_id: 'h1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', output: '[dashboard] load the agent-planner skill', stdout: '[dashboard] load the agent-planner skill', stderr: '', exit_code: 0, outcome: 'success' }),
	line({ type: 'system', subtype: 'init', cwd: '/tmp/p', tools: ['Bash', 'Read'], model: 'claude-haiku-5-5', permissionMode: 'dontAsk' }),
	line({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50 }),
	line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '' }] } }),
	toolUse('t1', 'Bash', { command: 'echo hi', description: 'Print hi' }),
	toolUse('t2', 'Bash', { command: 'bun plan.ts start 1-1', description: 'start' }),
	toolUse('t3', 'Read', { file_path: '/Users/x/.claude/CLAUDE.md' }),
	toolUse('t4', 'Bash', { command: 'curl localhost:4173' }),
	line({ type: 'system', subtype: 'hook_started', hook_id: 'h2', hook_name: 'PreToolUse:Bash', hook_event: 'PreToolUse' }),
	line({ type: 'system', subtype: 'hook_response', hook_id: 'h2', hook_name: 'PreToolUse:Bash', hook_event: 'PreToolUse', output: '', stdout: '{"hookSpecificOutput":{"permissionDecision":"deny"}}', stderr: '', exit_code: 0, outcome: 'success' }),
	line({ type: 'system', subtype: 'permission_denied', tool_name: 'Read', tool_use_id: 't3', message: 'not granted' }),
	line({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }),
	toolResult('t1', 'hi', false),
	toolResult('t2', 'Exit code 2\nmissing session id: pass --session <id>', true),
	toolResult('t3', [{ type: 'text', text: 'Claude requested permissions to read from /Users/x/.claude/CLAUDE.md' }], true),
	toolResult('t4', 'the eval session may not call the dashboard that drives it (port 4173)', true),
	'this line is not JSON',
	line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'I started task 1-1.' }] } }),
	line({ type: 'result', subtype: 'success', is_error: false, num_turns: 5, result: 'I started task 1-1.', total_cost_usd: 0.00296429, terminal_reason: 'completed', stop_reason: 'end_turn' }),
].join('\n');

describe('parseStream', () => {
	test('each tool_use is paired with its tool_result, in call order, with the exit code of a Bash call', () => {
		const { transcript } = parseStream(STREAM);
		assert.deepEqual(
			transcript.toolCalls.map((call) => [call.name, call.isError, call.exitCode]),
			[
				['Bash', false, 0],
				['Bash', true, 2],
				['Read', true, undefined],
				['Bash', true, undefined],
			],
		);
		assert.equal(transcript.toolCalls[1]?.output, 'Exit code 2\nmissing session id: pass --session <id>');
		assert.deepEqual(transcript.toolCalls[0]?.input, { command: 'echo hi', description: 'Print hi' });
		assert.equal(transcript.toolCalls[2]?.output, 'Claude requested permissions to read from /Users/x/.claude/CLAUDE.md', 'a list of text blocks reads as its text');
	});

	test('hook events come from hook_response (output, else stdout and stderr); the session id, the final message and the cost from the stream', () => {
		const parsed = parseStream(STREAM);
		assert.deepEqual(parsed.transcript.hookEvents, [
			{ event: 'SessionStart', output: '[dashboard] load the agent-planner skill' },
			{ event: 'PreToolUse', output: '{"hookSpecificOutput":{"permissionDecision":"deny"}}' },
		]);
		assert.equal(parsed.transcript.sessionId, SESSION);
		assert.equal(parsed.transcript.finalMessage, 'I started task 1-1.');
		assert.equal(parsed.costUsd, 0.00296429);
		assert.equal(parsed.badLines, 1);
		assert.equal(parsed.maxTurns, false);
		assert.equal(runFailure(parsed), null);
	});

	test('a resumed turn adds a second result: the costs add up and the last result is the final message', () => {
		const second = [line({ type: 'system', subtype: 'init' }), line({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'Turn two done.', total_cost_usd: 0.5 })].join('\n');
		const parsed = parseStream(`${STREAM}\n${second}`);
		assert.equal(parsed.results.length, 2);
		assert.equal(parsed.costUsd, 0.00296429 + 0.5);
		assert.equal(parsed.transcript.finalMessage, 'Turn two done.');
	});

	test('a hook that started and never answered still shows, with no output', () => {
		const parsed = parseStream(line({ type: 'system', subtype: 'hook_started', hook_id: 'h9', hook_name: 'Stop', hook_event: 'Stop' }));
		assert.deepEqual(parsed.transcript.hookEvents, [{ event: 'Stop', output: '' }]);
	});
});

describe('runFailure', () => {
	test('"Reached max turns" is a failed run: the result subtype, the terminal reason, or the text on stderr', () => {
		const maxTurns = parseStream(line({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 4, total_cost_usd: 0.1, terminal_reason: 'max_turns' }));
		assert.equal(maxTurns.maxTurns, true);
		assert.equal(runFailure(maxTurns), 'Reached max turns');
		const quiet = parseStream(line({ type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0 }));
		assert.equal(runFailure(quiet, 'Error: Reached max turns (4)\n'), 'Reached max turns');
	});

	test('no result line, or an error result, is a failure that says why', () => {
		assert.equal(runFailure(parseStream(toolUse('t1', 'Bash', { command: 'sleep 999' }))), 'the session printed no result');
		const errored = parseStream(line({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom', total_cost_usd: 0.2 }));
		assert.equal(runFailure(errored), 'the session ended with error_during_execution: boom');
		assert.equal(errored.costUsd, 0.2);
	});
});
