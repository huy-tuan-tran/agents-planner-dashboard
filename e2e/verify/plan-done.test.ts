// `plans.ts status <plan> done` refuses while a verify task is open or the user asked for one that does not exist yet.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { cliCommand } from '@agent-planner/core/domain/commands.ts';
import { newVerifyCard } from '@agent-planner/core/domain/verify-cards.ts';
import { createPlan, readPlanMeta } from '@agent-planner/core/storage/plans.ts';
import { writeVerifyChoice } from '@agent-planner/core/storage/verify-choice.ts';
import type { ManifestTask, VerifyCard } from '@agent-planner/core/types/plans.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-verify-done-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const base = mkdtempSync(path.join(tmp, 'base-'));
const hooks = mkdtempSync(path.join(tmp, 'state-'));
const planDir = createPlan(base, { id: 'alpha', title: 'Alpha' });
const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, CLAUDE_CODE_SESSION_ID: 'done-session' };
const markDone = () => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'plans.ts'), 'status', 'alpha', 'done', '--trace', 'new'], { encoding: 'utf8', env });
const card = (verify: Partial<VerifyCard>): ManifestTask => ({ id: 'v-1', status: 'pending', kind: 'verify', depends_on: ['1-1'], verify: { ...newVerifyCard(['1-1']), ...verify } });
const board = (...tasks: ManifestTask[]) => writeFileSync(path.join(planDir, 'plan.json'), JSON.stringify({ tasks }));
const planCommand = cliCommand('plan', 'alpha');
const done: ManifestTask = { id: '1-1', status: 'done' };

describe('plans.ts status done', () => {
	test('refuses while a card is open and names the way to run it', () => {
		board(done, card({}));
		const result = markDone();
		assert.equal(result.status, 1);
		assert.match(result.stderr, /cannot mark plan alpha done/);
		assert.ok(result.stderr.includes(`verify task v-1 is still open (open): run it with ${planCommand} start v-1 --agent <name> in a fresh subagent`), result.stderr);
		assert.equal(readPlanMeta(planDir).status, 'active');
	});

	test('a card waiting on the user names the question and how to carry out the answer', () => {
		board(done, card({ state: 'waiting-user', question: 'q-9' }));
		const result = markDone();
		assert.equal(result.status, 1);
		assert.ok(result.stderr.includes('verify task v-1 is waiting on the user (question q-9 in Pending review)'), result.stderr);
		assert.ok(result.stderr.includes(`${planCommand} verify v-1 ... --item q-9`), result.stderr);
	});

	test('refuses when the user asked for a card and none exists', () => {
		board(done);
		writeVerifyChoice(planDir, 'add');
		const result = markDone();
		assert.equal(result.status, 1);
		assert.match(result.stderr, /the user asked to verify the result and the plan has no verify task: add one with /);
	});

	test('passes with an old skip file, and with a closed card', () => {
		writeFileSync(path.join(planDir, 'verify-choice.json'), JSON.stringify({ choice: 'skip', at: 'x' }));
		board(done);
		assert.equal(markDone().status, 0);
		writeVerifyChoice(planDir, null);
		board(done, card({ state: 'accepted' }));
		assert.equal(markDone().status, 0);
		assert.equal(readPlanMeta(planDir).status, 'done');
	});
});
