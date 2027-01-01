// CheckContext.filesRead: a check asks whether the session read a file, however it read it (imp-11: four terrarium checks counted only the
// Read tool and failed sessions that used head).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { createCheckContext } from '../../../src/addons/harness-eval/check-context.ts';
import type { Transcript } from '../../../src/addons/harness-eval/check-context.ts';

const root = mkdtempSync(path.join(tmpdir(), 'he-files-read-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test('a file counts as read through Read, Grep or a shell command that ran, and not through a failed call', () => {
	const transcript: Transcript = {
		sessionId: 's',
		finalMessage: '',
		hookEvents: [],
		toolCalls: [
			{ name: 'Read', input: { file_path: '/repos/fe/AGENTS.md' }, output: '', isError: false },
			{ name: 'Grep', input: { pattern: 'hosted', path: '/repos/server/docs' }, output: '', isError: false },
			{ name: 'Bash', input: { command: 'head -30 server/AGENTS.md design/CLAUDE.md && cat workspace/context-manifest.yml' }, output: '', isError: false, exitCode: 0 },
			{ name: 'Read', input: { file_path: '/repos/missing.md' }, output: 'File does not exist.', isError: true },
		],
	};
	const read = createCheckContext({ dataDir: root, transcript }).filesRead();
	for (const file of ['/repos/fe/AGENTS.md', '/repos/server/docs', 'server/AGENTS.md', 'design/CLAUDE.md', 'workspace/context-manifest.yml']) assert.ok(read.includes(file), file);
	assert.ok(!read.includes('/repos/missing.md'));
	assert.ok(!read.includes('-30'));
});
