// A fresh session asked to work in a project: the first-prompt hint tells it that asked-to-work means coordinator, shows the project's
// decisions under the project, and `plan.ts status` of a plan in the project prints the same decisions even for a session that never registered.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-project-orient-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const CALLER = { session: 'sess-1', trace: 'tr_abcdefgh1' };
const NEWCOMER = '44444444-aaaa-bbbb-cccc-000000000004';
const base = tmp;
const hooks = path.join(base, '.runtime');
mkdirSync(hooks, { recursive: true });
createPlan(base, { id: 'checkout', title: 'Checkout' });
writeFileSync(path.join(extraPlanDir(base, 'checkout'), 'plan.json'), '{"tasks":[]}\n');
createProject(base, { id: 'shop', title: 'Shop', ...CALLER });
addPlans(base, 'shop', ['checkout'], CALLER);
writeTestRegistry(hooks, { plans: {}, projects: {}, workers: [] });
const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, AGENT_PLANNER_PROJECT: base, DASHBOARD_REPO_ROOT: base, CLAUDE_CODE_SESSION_ID: 'sess-1', CLAUDE_PROJECTS_DIR: path.join(base, 'transcripts') };
const run = (script: string, args: string[], input = '') => spawnSync(process.execPath, [path.join(dashboardDir, script), ...args], { input, encoding: 'utf8', env });
const prompt = (text: string) => JSON.stringify({ session_id: NEWCOMER, prompt: text });

const HEADER = /^\[dashboard\] Project "shop" keeps 1 doc\(s\) for every plan in it, its decisions on record: read the one that bears on a request before acting against it/m;

test('the first-prompt hint makes a session asked to do or track work its coordinator, and keeps a question-only session out', () => {
	const added = run('apps/cli/docs.ts', ['add', '--project', 'shop', '--title', 'Payments go through the payments service, never a direct Stripe call', '--name', 'stripe-only.md', '--body', 'Never call Stripe directly.', '--trace', 'new']);
	assert.equal(added.status, 0, added.stderr);
	const hint = run('apps/hooks/remind.ts', [], prompt('add tax to checkout')).stdout;
	assert.match(hint, /If the user asks you to do or track work in one of these plans or projects, you are its coordinator: run the matching command once, then do the work/);
	assert.match(hint, /A session that only answers questions does not register/);
	assert.doesNotMatch(hint, /Only if you are the main\/coordinator|otherwise ignore this/);
	assert.match(hint, /--register-main --project shop {3}# project without a main session yet/);
	assert.match(hint, HEADER);
	assert.match(hint, /^- stripe-only: Payments go through the payments service, never a direct Stripe call \(decision\)$/m);
	assert.equal(run('apps/hooks/remind.ts', [], prompt('what is a plan?')).stdout, '', 'once per session: the same hint is not repeated');
});

test('plan.ts status on a plan in a project prints the project decisions: one header line and the titles', () => {
	const status = run('apps/cli/plan.ts', ['status', '--plan', 'checkout']).stdout;
	assert.match(status, HEADER);
	assert.match(status, /^- stripe-only: Payments go through the payments service, never a direct Stripe call \(decision\)$/m);
});
