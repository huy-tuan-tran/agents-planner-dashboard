#!/usr/bin/env bun
// Claude Code SessionEnd hook: when the registered MAIN session of any plan or project ends, stop the
// dashboard server, but only if a hook started it (.runtime/daemon.json says startedBy "hook"). A
// server started by hand (`daemon.ts start`, or any other way) is left alone, and so is every
// other session ending. Never blocks. A dashboard chat session (DASHBOARD_HEADLESS_SESSION=1) never stops the server: it runs under the
// dashboard, and its host clears its registration when it ends. After /clear (or a /resume) the same terminal goes on with another
// conversation that takes the registration over (session-start.ts), so the server stays up.
// A repo on the machine's list is served by the machine server (plan j-one-port): a hook-started one is stopped only when no other listed
// dashboard still has a live main session; otherwise it stays up for them.

import { readDaemonInfo, stopServer } from '@agent-planner/core/integrations/daemon.ts';
import { listedEntryOf, readMachineInfo, stopMachineServer } from '@agent-planner/core/integrations/machine-server.ts';
import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { readRegistry, rolesOf } from '@agent-planner/core/storage/sessions.ts';
import { isHeadlessSession, readHookInput } from './src/hook-input.ts';

const stateDir = runtimeDir();
const TERMINAL_GOES_ON = new Set(['clear', 'resume']);

if (isHeadlessSession()) process.exit(0);

try {
	// No usable stdin, or no string session id: ''.
	const input = readHookInput();
	const sessionId = input?.sessionId ?? '';
	const isMain = rolesOf(readRegistry(stateDir), sessionId).length > 0;
	if (sessionId && isMain && !TERMINAL_GOES_ON.has(input?.reason ?? '')) {
		const listed = listedEntryOf(dataDir());
		// The machine server: only one a hook started, and only when no other listed dashboard's main session is alive (stopMachineServer refuses).
		if (listed) {
			if (readMachineInfo()?.startedBy === 'hook') await stopMachineServer({ exceptDataDir: listed.dataDir });
		} else if (readDaemonInfo(stateDir)?.startedBy === 'hook') await stopServer(stateDir);
	}
} catch {
	// never block a session from ending
}
