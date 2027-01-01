// The PreToolUse guard that asks before a session edits a file of another listed project, run as the hook process (apps/hooks/other-project-guard.ts).
// The pure decision (otherProjectAsk and the asked state) is unit tested in apps/hooks/test/main-session/other-project-guard.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import type { DashboardEntry } from '@agent-planner/core/types/dashboards.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'other-project-guard-e2e-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const entry = (name: string): DashboardEntry => {
	const projectRoot = path.join(root, name);
	const dataDir = path.join(projectRoot, '.agents', 'dashboard');
	mkdirSync(path.join(projectRoot, 'src'), { recursive: true });
	mkdirSync(path.join(dataDir, 'plans'), { recursive: true });
	return { name, projectRoot, dataDir, port: 4173, addedAt: '2026-12-09T00:00:00.000Z' };
};
const alpha = entry('alpha');
const beta = entry('beta');
const entries = [alpha, beta];

const run = (registryText: string | null, file: string, session: string) => {
	const registry = path.join(root, `${session}.json`);
	if (registryText !== null) writeFileSync(registry, registryText);
	return spawnSync('bun', [path.join(repoRoot, 'apps', 'hooks', 'other-project-guard.ts')], {
		input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: session, tool_name: 'Edit', tool_input: { file_path: file } }),
		env: { ...process.env, AGENT_PLANNER_DATA: alpha.dataDir, AGENT_PLANNER_REGISTRY: registry, DASHBOARD_HOOK_STATE_DIR: path.join(root, 'state') },
		encoding: 'utf8',
	});
};

test('as a process: denied once for another project and allowed after; an unreadable or missing list allows', () => {
	const file = path.join(beta.projectRoot, 'src', 'plots.ts');
	const good = JSON.stringify({ version: 1, dashboards: entries });
	const first = run(good, file, 'sess-a');
	assert.equal(first.status, 0);
	assert.equal(JSON.parse(first.stdout).hookSpecificOutput.permissionDecision, 'deny');
	assert.equal(run(null, file, 'sess-a').stdout.trim(), '', 'the same session is not asked again for the project');
	assert.equal(run('{not json', file, 'sess-b').stdout.trim(), '');
	assert.equal(run(null, file, 'sess-c').stdout.trim(), '');
});
