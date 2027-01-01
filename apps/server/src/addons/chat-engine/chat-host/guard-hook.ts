// The chat session's PreToolUse guard. A chat session is driven by the dashboard, so a tool call that reaches back into it (its port on a
// loopback address, the chat hosts' sockets, a browser tool pointed at its port) is denied before it runs (AGENTS.md "Never message the main
// session through the dashboard UI"). It reads the call's input as text, so it is a tripwire, not a boundary: a command that builds the
// address at run time (a variable, arithmetic, a script it writes first) gets past it. It sits behind the POST guard (same Origin, the
// x-dashboard header); the session's commands also run under Claude Code's sandbox (sandbox.ts), which closes the chat hosts' sockets and
// folder for real but leaves local ports open, so this hook is what guards the dashboard's port.
//
// The decision itself is pure and shared (packages/core/src/domain/dashboard-guard.ts, which lists exactly what each tool is denied); this
// file only gives it the chat session's name and wraps it as the Agent SDK's hook callback.

import { guardDenial } from '@agent-planner/core/domain/dashboard-guard.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import type { SdkHookCallback } from './sdk.ts';

/** The network view as the guard sees it, read on each call (it can be turned on, moved or off while the session runs). */
export interface NetworkGuard {
	/** Its port, guarded like the dashboard's whether the view is on or off. */
	port: number;
	/** `<ip>:<port>` while on. */
	address: string | null;
	/** Its setting and token files, which the session may not read or write. */
	files: string[];
}

export interface GuardTarget {
	/** The dashboard's port. */
	port: number;
	/** The folder holding the chat hosts' sockets (the runtime folder's chat-hosts/). */
	socketDir: string;
	network?: () => NetworkGuard;
}

const CHAT_SESSION = 'the chat session';

/**
 * The hook as `query()` takes it. A denial answers `permissionDecision: deny`; anything else answers nothing, never `allow`, which would
 * skip the permission prompt the call would otherwise get.
 */
export function guardHook(target: GuardTarget): SdkHookCallback {
	return async (input) => {
		const fields = objectFields(input);
		if (fields?.hook_event_name !== 'PreToolUse') return {};
		const network = target.network?.();
		const rules = { port: target.port, socketDir: target.socketDir, caller: CHAT_SESSION, ...(network && { ports: [network.port], hosts: network.address ? [network.address] : [], denyPaths: network.files, denyWrites: network.files }) };
		const reason = guardDenial(typeof fields.tool_name === 'string' ? fields.tool_name : '', fields.tool_input, rules);
		return reason ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } } : {};
	};
}
