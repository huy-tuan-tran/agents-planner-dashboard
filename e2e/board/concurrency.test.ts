// Several local writers at once: parallel plan.ts set, parallel --register-main, parallel moves.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import type { PlanManifest, PlanState } from '@agent-planner/core/types/plans.ts';
import type { SessionRegistry } from '@agent-planner/core/types/sessions.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-conc-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const runAsync = (script: string, args: string[], env: NodeJS.ProcessEnv) =>
	new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
		const child = spawn(process.execPath, [path.join(dashboardDir, script), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk) => (stdout += chunk));
		child.stderr.on('data', (chunk) => (stderr += chunk));
		child.on('close', (status) => resolve({ status, stdout, stderr }));
	});

describe('parallel plan.ts set', () => {
	const base = mkdtempSync(path.join(tmp, 'plan-base-'));
	const repo = mkdtempSync(path.join(tmp, 'plan-repo-'));
	mkdirSync(path.join(repo, '.agents', 'plans'), { recursive: true });
	const dir = createPlan(base, { id: 'alpha', title: 'Alpha', planFile: '.agents/plans/alpha.md' });
	const tasks = Array.from({ length: 8 }, (_, i) => ({ id: `t-${i}`, title: `Task ${i}`, owner: 'o', status: 'pending', depends_on: [] }));
	writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ planFile: '.agents/plans/alpha.md', tasks }));
	writeFileSync(path.join(repo, '.agents', 'plans', 'alpha.md'), '# Alpha\n\n## Progress Log\n\n### 2026-01-01\n\n- start\n');
	const env: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo, CLAUDE_CODE_SESSION_ID: 'conc-session' };
	for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete env[key];

	test('eight simultaneous updates all land in plan.json, state.json and history (no lost update)', async () => {
		const results = await Promise.all(tasks.map((task) => runAsync('apps/cli/plan.ts', ['--plan', 'alpha', 'set', task.id, 'done', `evidence ${task.id}`, '--trace', 'new'], env)));
		assert.ok(results.every((result) => result.status === 0), results.map((result) => result.stderr).join('\n'));
		const plan = parseJson<PlanManifest>(readFileSync(path.join(dir, 'plan.json'), 'utf8'));
		assert.deepEqual(plan.tasks.map((task) => task.status), Array(8).fill('done'));
		const state = parseJson<PlanState>(readFileSync(path.join(dir, 'state.json'), 'utf8'));
		assert.equal(state.tasks.filter((task) => task.status === 'done').length, 8);
		assert.equal(readFileSync(path.join(dir, 'history.jsonl'), 'utf8').trim().split('\n').length, 8);
		assert.ok(!existsSync(path.join(dir, '.plan.lock')), 'lock released');
	});

	test('a command that exits on a validation error does not leave the lock behind', () => {
		const bad = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', 'set', 't-0', 'bogus-status', 'x', '--trace', 'new'], { env, encoding: 'utf8' });
		assert.equal(bad.status, 1);
		assert.ok(!existsSync(path.join(dir, '.plan.lock')));
		const started = Date.now();
		const next = spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', 'log', 'event', 'after the error', '--trace', 'new'], { env, encoding: 'utf8' });
		assert.equal(next.status, 0, next.stderr);
		assert.ok(Date.now() - started < 5000, 'did not wait for a stale lock');
	});
});

describe('parallel --register-main', () => {
	test('four sessions registering four plans at once all stick', async () => {
		const base = mkdtempSync(path.join(tmp, 'reg-base-'));
		const hooks = mkdtempSync(path.join(tmp, 'reg-hooks-'));
		const ids = ['alpha', 'beta', 'gamma', 'delta'];
		for (const id of ids) createPlan(base, { id, title: id });
		const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks };
		const sessions = ids.map((id, i) => `${String(i + 1).repeat(8)}-aaaa-bbbb-cccc-00000000000${i + 1}`);
		const results = await Promise.all(ids.map((id, i) => runAsync('apps/hooks/remind.ts', ['--register-main', '--plan', id, defined(sessions[i], 'a session id')], { ...env, CLAUDE_CODE_SESSION_ID: sessions[i] })));
		assert.ok(results.every((result) => result.status === 0), results.map((result) => result.stderr).join('\n'));
		const registry = parseJson<SessionRegistry>(readFileSync(path.join(hooks, 'sessions.json'), 'utf8'));
		assert.deepEqual(Object.keys(registry.plans).sort(), [...ids].sort());
		for (const [i, id] of ids.entries()) assert.equal(registry.plans[id]?.sessionId, sessions[i]);
	});
});
