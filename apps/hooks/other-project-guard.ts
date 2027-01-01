#!/usr/bin/env bun
// Claude Code PreToolUse hook (matcher Edit|Write|MultiEdit|NotebookEdit): the first edit, in a session, of a file in a repo that belongs to
// ANOTHER dashboard on the machine's list is denied once per project, with a reason that tells the session to ask the user: switch to a session
// there (the `! ... dashboards.ts open <name> --run` line), or confirm a one-off edit here. The next edit of that project goes through, because
// the user has been asked. It never touches this project's own files, and it fails open: an unreadable list or state, or any error, prints
// nothing and lets the call through. A nudge, not security (apps/hooks/src/other-project-guard.ts; specs/core/daemon-and-hooks.md).

import { readFileSync } from 'node:fs';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { readDashboards } from '@agent-planner/core/storage/dashboard-list.ts';
import { objectFields } from '@agent-planner/core/storage/json-fields.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { otherProjectAsk, readAsked, recordAsked } from './src/other-project-guard.ts';

try {
	const input = objectFields(JSON.parse(readFileSync(0, 'utf8')));
	const filePath = objectFields(input?.tool_input)?.file_path ?? objectFields(input?.tool_input)?.notebook_path;
	if (input?.hook_event_name === 'PreToolUse' && typeof filePath === 'string' && typeof input.session_id === 'string') {
		const list = readDashboards();
		if (!list.problem && list.entries.length > 0) {
			const runtime = runtimeDir();
			const ask = otherProjectAsk({ filePath, entries: list.entries, ownDataDir: dataDir(), asked: readAsked(runtime, input.session_id), openCommand: `${cliCommand('dashboards')} open` });
			if (ask) {
				recordAsked(runtime, input.session_id, ask.project);
				process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: ask.reason } })}\n`);
			}
		}
	}
} catch {
	// fail open
}
