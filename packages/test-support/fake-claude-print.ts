#!/usr/bin/env bun
// Stand-in for `claude -p` in tests: DASHBOARD_CLAUDE_BIN points the library worker and verifier (apps/cli/src/addons/library/library-worker.ts) at it,
// and they run it exactly as they run claude, environment allowlist (claudeEnv) included. So its settings cannot come from a FAKE_* variable;
// they come from the folder in CLAUDE_CONFIG_DIR, which the allowlist keeps:
//   <CLAUDE_CONFIG_DIR>/fake-claude-print.json    how to answer (FakeClaudeScript); absent: a valid answer to every schema
//   <CLAUDE_CONFIG_DIR>/fake-claude-print.jsonl   one line per call (FakeClaudeCall): argv, cwd, stdin and the environment's names
// It answers as `claude -p --output-format json` does (Step 0c): one JSON object with structured_output, total_cost_usd and session_id.
// It takes the ids to answer from --json-schema (contexts by chunk number, verdicts by candidate id), so it never parses the prompt.
// In-process tests import fakeClaudeAnswer instead.
//
// Canned stream mode, for the harness eval's sessions (argv has `--output-format stream-json`): it plays a short session instead. It asks the
// stand-in dashboard's /api/health as the SessionStart hook would (DASHBOARD_PORT), runs each of the script's `bash` commands with `sh -c` in its
// working folder, and prints the stream-json lines the real `claude -p --verbose --include-hook-events` prints for that: system init, a
// SessionStart hook_started/hook_response pair, one assistant tool_use and one user tool_result per command (a nonzero exit is `is_error` with
// "Exit code N"), and a result with the script's cost and final message (`streamSubtype: error_max_turns` plays a session that ran out of turns).
// It logs the call to FAKE_LOG (else to the call log above) as a FakeStreamCall: argv, cwd, the environment's names and a few non-secret values.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { jsonObject, listField } from '@agent-planner/core/storage/json-fields.ts';
import { parseJson } from './json.ts';

export type FakeClaudeMode = 'answer' | 'error' | 'invalid-json' | 'no-structured-output' | 'missing-ids' | 'hang' | 'exit';

export interface FakeClaudeScript {
	/** The mode of every call; `modes` overrides it per call, in order, its last entry repeating. */
	mode?: FakeClaudeMode;
	modes?: FakeClaudeMode[];
	/** total_cost_usd of each call (default 0.01). */
	costUsd?: number;
	/** Each chunk's context is "<context> <chunk number>." (default "Fake context for chunk"). */
	context?: string;
	summary?: string;
	tags?: string[];
	/** The verifier's verdict for c1, c2... in order; candidates past the list get `no`. */
	verdicts?: string[];
	/** What a fetch call says it read (readable defaults to true). */
	description?: string;
	readable?: boolean;
	/** What an eval-questions call (context.ts eval --generate) writes for every item. */
	questions?: { en?: string; vi?: string };
	/** The harness eval judge's answer (default pass, with a fake reason). */
	pass?: boolean;
	/** Stream mode: the Bash commands the session runs, in order (default one `echo fake session`). */
	bash?: string[];
	/** Stream mode: the result's text. */
	finalMessage?: string;
	/** Stream mode: the result's subtype (default success). */
	streamSubtype?: 'success' | 'error_max_turns' | 'error_during_execution';
}

/** One stream-mode call as FAKE_LOG records it: `vars` holds the values of the variables named in STREAM_LOGGED_VARS that were set. */
export interface FakeStreamCall {
	argv: string[];
	cwd: string;
	env: string[];
	vars: Record<string, string>;
}

// Non-secret variables whose values the stream mode logs (the login's variables are logged by name only).
const STREAM_LOGGED_VARS = /^(?:AGENT_PLANNER_[A-Z_]+|DASHBOARD_[A-Z_]+|PATH|HOME|CLAUDE_CONFIG_DIR)$/;

export interface FakeClaudeCall {
	argv: string[];
	cwd: string;
	stdin: string;
	/** The names of the variables it was started with (the allowlist's result), sorted. */
	env: string[];
}

export const FAKE_CLAUDE_SCRIPT = 'fake-claude-print.json';
export const FAKE_CLAUDE_LOG = 'fake-claude-print.jsonl';
// A hung call outlives no test: the caller's timeout kills it long before this.
const HANG_MS = 30_000;

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json => jsonObject(value) ?? {};
const requiredOf = (schema: unknown): string[] => listField(asObject(schema).required).filter((name): name is string => typeof name === 'string');

/** A valid answer to the schema the worker or verifier passed. */
function answerFor(schema: Json, script: FakeClaudeScript): Json {
	const properties = asObject(schema.properties);
	const answer: Json = {};
	if ('contexts' in properties) answer.contexts = Object.fromEntries(requiredOf(properties.contexts).map((id) => [id, `${script.context ?? 'Fake context for chunk'} ${id}.`]));
	if ('summary' in properties) answer.summary = script.summary ?? 'A fake summary of the whole document.';
	if ('tags' in properties) answer.tags = script.tags ?? ['fake-tag'];
	if ('verdicts' in properties) answer.verdicts = Object.fromEntries(requiredOf(properties.verdicts).map((id, index) => [id, { verdict: script.verdicts?.[index] ?? 'no', reason: `fake reason for ${id}` }]));
	if ('questions' in properties) answer.questions = { en: script.questions?.en ?? 'Which fake question does this item answer?', vi: script.questions?.vi ?? 'Mục này trả lời câu hỏi giả nào?' };
	if ('pass' in properties) {
		answer.pass = script.pass ?? true;
		answer.reason = `fake judge reason (${script.pass === false ? 'fail' : 'pass'})`;
	}
	if ('readable' in properties) {
		answer.readable = script.readable ?? true;
		answer.description = script.description ?? 'A fake description of the fetched page.';
	}
	return answer;
}

/** The structured output the fake gives for this argv (its --json-schema): for in-process tests that hand the worker a runner directly. */
export function fakeClaudeAnswer(argv: readonly string[], script: FakeClaudeScript = {}): Json {
	const schemaAt = argv.indexOf('--json-schema');
	return answerFor(asObject(schemaAt === -1 ? {} : parseJson<unknown>(argv[schemaAt + 1] ?? '{}')), script);
}

const isStreamCall = (argv: readonly string[]): boolean => argv.some((arg, index) => arg === '--output-format' && argv[index + 1] === 'stream-json');
const flagAfter = (argv: readonly string[], name: string): string | undefined => {
	const index = argv.indexOf(name);
	return index === -1 ? undefined : argv[index + 1];
};

/** The stream a session with these commands prints (each command really runs, in `cwd`). */
async function playSession(argv: readonly string[], script: FakeClaudeScript): Promise<string[]> {
	const sessionId = flagAfter(argv, '--session-id') ?? flagAfter(argv, '--resume') ?? 'fake-session';
	const line = (value: Json) => JSON.stringify({ ...value, session_id: sessionId });
	const lines = [line({ type: 'system', subtype: 'init', cwd: process.cwd(), tools: ['Bash'], model: flagAfter(argv, '--model') ?? '', permissionMode: 'dontAsk' })];
	let hookOutput = '';
	const port = process.env.DASHBOARD_PORT;
	if (port) {
		try {
			const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
			hookOutput = `health ${res.status}`;
		} catch {
			hookOutput = 'health unreachable';
		}
	}
	lines.push(line({ type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart' }));
	lines.push(line({ type: 'system', subtype: 'hook_response', hook_id: 'h1', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', output: hookOutput, stdout: hookOutput, stderr: '', exit_code: 0, outcome: 'success' }));
	(script.bash ?? ['echo fake session']).forEach((command, index) => {
		const id = `toolu_fake_${index + 1}`;
		const ran = spawnSync('sh', ['-c', command], { encoding: 'utf8' });
		const output = `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trimEnd();
		const code = ran.status ?? 1;
		lines.push(line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: `step ${index + 1}` } }] } }));
		const content = code === 0 ? output : `Exit code ${code}${output ? `\n${output}` : ''}`;
		lines.push(line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: code !== 0 }] }, tool_use_result: code === 0 ? { stdout: output, stderr: '', interrupted: false } : `Error: ${content}` }));
	});
	const subtype = script.streamSubtype ?? 'success';
	const finalMessage = script.finalMessage ?? 'Fake session finished.';
	lines.push(line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: finalMessage }] } }));
	lines.push(line({ type: 'result', subtype, is_error: subtype !== 'success', num_turns: (script.bash ?? ['x']).length + 1, result: subtype === 'success' ? finalMessage : undefined, total_cost_usd: script.costUsd ?? 0.01, terminal_reason: subtype === 'error_max_turns' ? 'max_turns' : 'completed' }));
	return lines;
}

if (import.meta.main) {
	const argv = process.argv.slice(2);
	const dir = process.env.CLAUDE_CONFIG_DIR ?? '';
	const scriptFile = dir ? path.join(dir, FAKE_CLAUDE_SCRIPT) : '';
	const logFile = dir ? path.join(dir, FAKE_CLAUDE_LOG) : '';
	const script: FakeClaudeScript = scriptFile && existsSync(scriptFile) ? parseJson<FakeClaudeScript>(readFileSync(scriptFile, 'utf8')) : {};
	if (isStreamCall(argv)) {
		const streamLog = process.env.FAKE_LOG || logFile;
		const vars = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => STREAM_LOGGED_VARS.test(entry[0]) && entry[1] !== undefined));
		if (streamLog) appendFileSync(streamLog, `${JSON.stringify({ argv, cwd: process.cwd(), env: Object.keys(process.env).sort(), vars } satisfies FakeStreamCall)}\n`);
		const lines = await playSession(argv, script);
		process.stdout.write(`${lines.join('\n')}\n`);
		if (script.streamSubtype === 'error_max_turns') process.stderr.write('Error: Reached max turns\n');
		process.exit(script.streamSubtype && script.streamSubtype !== 'success' ? 1 : 0);
	}
	const stdin = await Bun.stdin.text();
	const callNumber = logFile && existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length : 0;
	if (logFile) appendFileSync(logFile, `${JSON.stringify({ argv, cwd: process.cwd(), stdin, env: Object.keys(process.env).sort() } satisfies FakeClaudeCall)}\n`);
	const modes = script.modes ?? [];
	const mode = modes[Math.min(callNumber, modes.length - 1)] ?? script.mode ?? 'answer';
	const result: Json = { type: 'result', subtype: 'success', is_error: false, duration_ms: 5, num_turns: 1, result: '', session_id: `fake-${process.pid}`, total_cost_usd: script.costUsd ?? 0.01 };

	if (mode === 'hang') {
		await Bun.sleep(HANG_MS);
		process.exit(0);
	}
	if (mode === 'exit') process.exit(3);
	if (mode === 'invalid-json') {
		process.stdout.write('this is not JSON');
	} else if (mode === 'error') {
		process.stdout.write(JSON.stringify({ ...result, subtype: 'error_during_execution', is_error: true, result: 'fake failure' }));
	} else if (mode === 'no-structured-output') {
		process.stdout.write(JSON.stringify({ ...result, result: 'plain text instead' }));
	} else {
		const answer = fakeClaudeAnswer(argv, script);
		if (mode === 'missing-ids') {
			if (answer.contexts) answer.contexts = {};
			if (answer.verdicts) answer.verdicts = {};
		}
		process.stdout.write(JSON.stringify({ ...result, structured_output: answer }));
	}
}
