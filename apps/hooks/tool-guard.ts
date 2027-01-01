#!/usr/bin/env bun
// Claude Code PreToolUse hook for any `claude` this repo starts that must not reach into the dashboard or the repo's own state (the harness
// eval's sessions): give it through `--settings` as a PreToolUse command hook. It reads the hook JSON on stdin and, for a call the rules
// deny, prints the same decision the chat host's guard answers (`permissionDecision: deny` with a reason); for any other call it prints
// nothing, never `allow`, so the permission checks the call would get anyway still apply.
//
//   bun $AGENT_PLANNER_HOME/apps/hooks/tool-guard.ts [--port <n>] [--socket-dir <dir>] [--deny-path <path>] [--deny-cli <name>] [--deny-write <dir>] [--caller <label>]
//
// Every flag but --socket-dir and --caller repeats (the harness eval guards the live dashboard's port and its stand-in's). The rules and what each tool is denied are in
// packages/core/src/domain/dashboard-guard.ts; this file only reads the flags and stdin.
//   --port         deny any tool call naming the dashboard's port (a loopback address in any spelling; for Bash, WebFetch and mcp__ tools the port anywhere)
//   --socket-dir   deny calls naming that folder or a chat host's socket
//   --deny-path    deny Read, Glob, Grep and Bash naming a path under it (for example skills/agent-planner/evals)
//   --deny-cli     deny Bash commands naming that repo CLI (plan.ts, pending.ts)
//   --deny-write   deny Write, Edit, MultiEdit and NotebookEdit under that folder (the session's own settings and hooks)
//   --caller       who is guarded, as the messages name it (default "this session")
//
// It reads a call's input as text, so it is a tripwire, not a boundary: a command that builds the address or path at run time (a variable,
// arithmetic, a script it writes first) gets past it; the real boundary would be Claude Code's network sandbox. A flag that cannot be read
// exits 2 with the problem on stderr, which blocks the call, so a mistyped guard never guards nothing. Needs no `bun install`.

import { readFileSync } from 'node:fs';
import { guardDenial, guardRulesFromArgs } from '@agent-planner/core/domain/dashboard-guard.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';

const rules = guardRulesFromArgs(process.argv.slice(2));
if ('problem' in rules) {
	process.stderr.write(`tool-guard: ${rules.problem}\n`);
	process.exit(2);
}

let input: unknown = null;
try {
	input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
	// no readable hook input: no decision
}
const fields = objectFields(input);
if (fields?.hook_event_name === 'PreToolUse') {
	const reason = guardDenial(typeof fields.tool_name === 'string' ? fields.tool_name : '', fields.tool_input, rules);
	if (reason) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })}\n`);
}
