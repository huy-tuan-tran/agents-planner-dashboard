// plan.ts with a file that holds valid JSON of the wrong shape (null where an object belongs): an apply file, an operation or a split sub-task
// that is null gets the same usage error (exit 2) as one that is empty, and a plan.json or state.json holding null is read like a missing one.
// Runs the real CLI against a temp plan.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import type { PlanState } from '@agent-planner/core/types/plans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-plan-non-object-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const task = (id: string) => ({ id, wave: null, phase: 'Phase 1', title: `Task ${id}`, owner: 'MAIN', depends_on: [], owned_paths: [], acceptance_gates: [], status: 'pending', outcome: '', evidence: '', verified_by_coordinator: false });

describe('plan.ts reading JSON null', () => {
	let base: string;
	let dir: string;
	const env = () => {
		const vars: NodeJS.ProcessEnv = { ...process.env, DASHBOARD_PLANS_BASE: base, CLAUDE_CODE_SESSION_ID: 'non-object-session' };
		for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete vars[key];
		return vars;
	};
	const run = (...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps/cli/plan.ts'), '--plan', 'alpha', ...args], { encoding: 'utf8', env: env() });
	/** What a run shows the person: exit code and stderr (stack traces would show here). */
	const outcome = (result: ReturnType<typeof run>) => ({ status: result.status, stderr: result.stderr });
	const applyFile = (name: string, content: string) => {
		const file = path.join(tmp, name);
		writeFileSync(file, content);
		return file;
	};

	beforeEach(() => {
		base = mkdtempSync(path.join(tmp, 'base-'));
		dir = createPlan(base, { id: 'alpha', title: 'Alpha' });
		writeFileSync(path.join(dir, 'plan.json'), `${JSON.stringify({ tasks: [task('1-1'), task('1-2')] }, null, 2)}\n`);
	});

	test('an apply file holding null gets the usage error of a file without operations', () => {
		const empty = outcome(run('apply', applyFile('empty.json', '{}'), '--trace', 'new'));
		assert.equal(empty.status, 2);
		assert.deepEqual(outcome(run('apply', applyFile('null.json', 'null'), '--trace', 'new')), empty);
	});

	test('an operation that is null gets the usage error of an empty operation', () => {
		const empty = outcome(run('apply', applyFile('empty-op.json', '{"ops":[{}]}'), '--trace', 'new'));
		assert.equal(empty.status, 2);
		assert.deepEqual(outcome(run('apply', applyFile('null-op.json', '{"ops":[null]}'), '--trace', 'new')), empty);
	});

	test('a split sub-task that is null gets the usage error of an empty sub-task', () => {
		const empty = outcome(run('task', 'split', '1-2', '--into', '[{"title":"First half"},{}]', '--trace', 'new'));
		assert.equal(empty.status, 2);
		assert.deepEqual(outcome(run('task', 'split', '1-2', '--into', '[{"title":"First half"},null]', '--trace', 'new')), empty);
	});

	test('a plan.json holding null gets the message of a missing plan.json', () => {
		writeFileSync(path.join(dir, 'plan.json'), 'null');
		const nullFile = outcome(run('status'));
		rmSync(path.join(dir, 'plan.json'));
		const missing = outcome(run('status'));
		assert.equal(missing.status, 1);
		assert.deepEqual(nullFile, missing);
	});

	test('another plan whose plan.json and state.json hold null is skipped by a wildcard edit, like one without them', () => {
		const beta = createPlan(base, { id: 'beta', title: 'Beta' });
		rmSync(path.join(beta, 'plan.json'));
		rmSync(path.join(beta, 'state.json'));
		const withoutFiles = run('task', 'add', '--scope', 'wildcard', '--id', 'smoke', '--title', 'Smoke test', '--trace', 'new');
		assert.equal(withoutFiles.status, 0, withoutFiles.stderr);
		writeFileSync(path.join(beta, 'plan.json'), 'null');
		writeFileSync(path.join(beta, 'state.json'), 'null');
		const withNull = run('task', 'add', '--scope', 'wildcard', '--id', 'chore', '--title', 'Chore', '--trace', 'new');
		assert.equal(withNull.status, 0, withNull.stderr);
		assert.deepEqual([readFileSync(path.join(beta, 'plan.json'), 'utf8'), readFileSync(path.join(beta, 'state.json'), 'utf8')], ['null', 'null']);
	});

	test('a state.json holding null is read like a missing one: log starts a fresh one', () => {
		writeFileSync(path.join(dir, 'state.json'), 'null');
		const result = run('log', 'event', 'the board was empty', '--trace', 'new');
		assert.equal(result.status, 0, result.stderr);
		const state = parseJson<PlanState>(readFileSync(path.join(dir, 'state.json'), 'utf8'));
		assert.equal(state.log[0]?.text, 'the board was empty');
	});
});
