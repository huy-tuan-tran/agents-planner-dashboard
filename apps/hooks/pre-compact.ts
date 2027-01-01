#!/usr/bin/env bun
// Claude Code PreCompact hook: before a registered main session's context is compacted (manual /compact or automatic), save a resume doc to its
// project's or plan's Docs: its role, the standing decisions, the board, the peers in flight and the note it keeps with `remind.ts --note`
// (src/resume-doc.ts). After the compaction session-start.ts names the newest one. Any other session writes nothing. Reads the data folder and the
// registry only (no network, no claude) and never blocks a compaction: every error exits quietly.

import { dataDir } from '@agent-planner/core/storage/locations.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { readRegistry } from '@agent-planner/core/storage/sessions.ts';
import { readHookInput } from './src/hook-input.ts';
import { writeResumeDoc } from './src/resume-doc.ts';

try {
	const input = readHookInput();
	const sessionId = input?.sessionId ?? '';
	if (sessionId) {
		const stateDir = runtimeDir();
		writeResumeDoc({ base: dataDir(), stateDir, registry: readRegistry(stateDir), sessionId, trigger: input?.trigger ?? '' });
	}
} catch {
	// never block a compaction
}
