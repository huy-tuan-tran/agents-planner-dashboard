// plan.ts CLI end to end: status / ready / spec / set / log, run as subprocesses
// against a throwaway fixture tree shaped like the real repo
// (<root>/.agents/dashboard, <root>/.agents/plans, <root>/.agents/reviews) so
// plan.ts's repoRoot = path.resolve(dashboardDir, '..', '..') math lines up.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import type { PlanManifest, PlanState } from '@agent-planner/core/types/plans.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/cli/plan.ts');

const root = mkdtempSync(path.join(tmpdir(), 'plan-cli-'));
const dashboardDir = path.join(root, '.agents', 'dashboard');
const specsDir = path.join(dashboardDir, 'specs');
const plansDir = path.join(root, '.agents', 'plans');
const reviewsDir = path.join(root, '.agents', 'reviews');
const planPath = path.join(dashboardDir, 'plan.json');
const statePath = path.join(dashboardDir, 'state.json');
const commentsPath = path.join(dashboardDir, 'comments.jsonl');
const planMetaPath = path.join(dashboardDir, 'plan-meta.json');
const planMdPath = path.join(plansDir, '20261012-refactor-tera-design-system.md');
const verifyLogPath = path.join(reviewsDir, '20261012-tera-migration-verify-log.md');
const historyPath = path.join(reviewsDir, 'plan-state', 'history.jsonl');

afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeAll(() => {
	mkdirSync(specsDir, { recursive: true });
	mkdirSync(plansDir, { recursive: true });
	mkdirSync(reviewsDir, { recursive: true });

	writeFileSync(
		planPath,
		JSON.stringify(
			{
				planFile: '.agents/plans/20261012-refactor-tera-design-system.md',
				tasks: [
					{ id: '0-1', wave: null, phase: 'Phase 0', title: 'Foundations', owner: 'coordinator', depends_on: [], status: 'done', outcome: 'linked', evidence: 'package.json', spec_file: null },
					{ id: '3-C1', wave: 'C', phase: 'Phase 3', title: 'Axies', owner: 'wc1-axies-land-items', depends_on: ['0-1'], status: 'pending', outcome: 'not started', evidence: 'spec.md', spec_file: 'wc1.md' },
				],
			},
			null,
			2,
		),
	);
	writeFileSync(statePath, JSON.stringify({ meta: { phase: 'Phase 0' }, tasks: [{ id: '0-1', order: 1, phase: 'Phase 0', title: 'Foundations', owner: 'coordinator', status: 'done', note: 'linked', updatedAt: '2020-01-01T00:00:00Z' }], findings: [], log: [] }, null, 2));
	writeFileSync(commentsPath, `${JSON.stringify({ type: 'comment', id: 'c1', doc: 'state:tasks:3-C1', block: 0, quote: '', text: 'should this use AxieCard?', at: '2026-01-01T00:00:00Z' })}\n`);
	writeFileSync(specsDir + '/wc1.md', '# WC1 spec\nOwned dirs: src/ui/modules/axies/**\n');
	writeFileSync(
		planMdPath,
		['# Plan', '', '- **C1:** `axies`, `land-items`.', '', '## Progress Log', '', '### 2020-01-01', '', '- older entry', ''].join('\n'),
	);
	writeFileSync(verifyLogPath, '| Time | Task | Iteration | Verdict | Notes |\n| --- | --- | --- | --- | --- |\n');
	// plan-meta.json points history/verify-log at the project's review files, outside the plan folder.
	writeFileSync(planMetaPath, JSON.stringify({ title: 'Refactor tera design system', historyFile: path.relative(root, historyPath), verifyLogFile: path.relative(root, verifyLogPath) }, null, 2));
});

const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { env: { ...process.env, DASHBOARD_ROOT: dashboardDir, DASHBOARD_REPO_ROOT: root, DASHBOARD_COMMENTS_PATH: commentsPath, CLAUDE_CODE_SESSION_ID: 'test-session' }, encoding: 'utf8' });

test('status prints counts, ready tasks and open task comments', () => {
	const { stdout, status } = run('status');
	assert.equal(status, 0);
	assert.match(stdout, /Tasks: 2 total/);
	assert.match(stdout, /Ready to dispatch \(1\):/);
	assert.match(stdout, /3-C1\s+Axies\s+\[wc1-axies-land-items\]\s+spec: wc1\.md/);
	assert.match(stdout, /c1\s+state:tasks:3-C1/);
});

test('ready lists only tasks whose dependencies are done and that have not started', () => {
	const { stdout, status } = run('ready');
	assert.equal(status, 0);
	assert.match(stdout, /^3-C1\tAxies\twc1-axies-land-items\twc1\.md$/m);
	assert.doesNotMatch(stdout, /0-1/);
});

test('spec prints the spec file content for a task that has one', () => {
	const { stdout, status } = run('spec', '3-C1');
	assert.equal(status, 0);
	assert.match(stdout, /# WC1 spec/);
});

test('spec fails for an unknown id or a task without a spec file', () => {
	assert.equal(run('spec', '9-9').status, 1);
	assert.equal(run('spec', '0-1').status, 1);
});

test('spec refuses a spec_file that leaves the plan\'s specs folder: a climb out, an absolute path or a symlink out', () => {
	const before = readFileSync(planPath, 'utf8');
	writeFileSync(path.join(root, 'outside-secret.md'), 'OUTSIDE-SECRET\n');
	symlinkSync(path.join(root, 'outside-secret.md'), path.join(specsDir, 'link.md'));
	const manifest = parseJson<{ tasks: Record<string, unknown>[] }>(before);
	const hostile = [['x-1', '../../outside-secret.md'], ['x-2', '../plan.json'], ['x-3', path.join(root, 'outside-secret.md')], ['x-4', 'link.md']] as const;
	for (const [id, spec_file] of hostile) manifest.tasks.push({ ...manifest.tasks[1], id, spec_file, depends_on: [] });
	writeFileSync(planPath, JSON.stringify(manifest, null, 2));
	try {
		for (const [id] of hostile) {
			const result = run('spec', id);
			assert.equal(result.status, 1, id);
			assert.match(result.stderr, /outside the plan's specs folder/, id);
			assert.doesNotMatch(result.stdout, /OUTSIDE-SECRET|planFile/, id);
		}
		assert.match(run('spec', '3-C1').stdout, /# WC1 spec/, 'a spec inside still prints');
		// A secret's name inside specs/ is not printed either.
		mkdirSync(path.join(specsDir, 'keys'), { recursive: true });
		writeFileSync(path.join(specsDir, '.env'), 'SPEC-ENV-SECRET\n');
		writeFileSync(path.join(specsDir, 'keys', 'id_rsa'), 'SPEC-RSA-SECRET\n');
		const withSecrets = parseJson<{ tasks: Record<string, unknown>[] }>(before);
		for (const [id, spec_file] of [['s-1', '.env'], ['s-2', 'keys/id_rsa']] as const) withSecrets.tasks.push({ ...withSecrets.tasks[1], id, spec_file, depends_on: [] });
		writeFileSync(planPath, JSON.stringify(withSecrets, null, 2));
		for (const id of ['s-1', 's-2']) {
			const result = run('spec', id);
			assert.equal(result.status, 1, id);
			assert.match(result.stderr, /has a secret file's name/, id);
			assert.doesNotMatch(result.stdout, /SPEC-ENV-SECRET|SPEC-RSA-SECRET/, id);
		}
	} finally {
		writeFileSync(planPath, before);
		rmSync(path.join(specsDir, 'link.md'));
		rmSync(path.join(specsDir, '.env'), { force: true });
		rmSync(path.join(specsDir, 'keys'), { recursive: true, force: true });
	}
});

test('set rejects an invalid status without touching any file', () => {
	const before = readFileSync(planPath, 'utf8');
	const result = run('set', '3-C1', 'bogus', 'note', '--trace', 'new');
	assert.equal(result.status, 1);
	assert.equal(readFileSync(planPath, 'utf8'), before);
});

test('set updates plan.json, state.json, history, plan.md and the generated doc', () => {
	const result = run('set', '3-C1', 'ready', 'dispatched as wc1-axies-land-items', '--trace', 'new');
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /3-C1: pending -> ready/);

	const plan = parseJson<PlanManifest>(readFileSync(planPath, 'utf8'));
	const task = defined(plan.tasks.find((t) => t.id === '3-C1'), 'task 3-C1 in plan.json');
	assert.equal(task.status, 'ready');
	assert.equal(task.evidence, 'dispatched as wc1-axies-land-items');

	const state = parseJson<PlanState>(readFileSync(statePath, 'utf8'));
	const stateTask = defined(state.tasks.find((t) => t.id === '3-C1'), 'task 3-C1 in state.json');
	assert.equal(stateTask.status, 'pending', 'ready maps onto state.json pending');
	assert.equal(stateTask.note, 'dispatched as wc1-axies-land-items');
	assert.equal(state.tasks.find((t) => t.id === '0-1')?.order, 1, 'untouched row keeps its order');

	assert.ok(existsSync(historyPath));
	const historyLines = readFileSync(historyPath, 'utf8').trim().split('\n');
	assert.equal(historyLines.length, 1);
	assert.equal(parseJson<{ to: string }>(defined(historyLines[0], 'the history line')).to, 'ready');

	const planMd = readFileSync(planMdPath, 'utf8');
	assert.match(planMd, /- \*\*C1:\*\* `axies`, `land-items`\. — \*\*status: ready\*\*/);
	assert.match(planMd, /- \[plan\.ts\] 3-C1 Axies -> ready\. dispatched as wc1-axies-land-items/);
	assert.equal((planMd.match(/### 2020-01-01/g) ?? []).length, 1, 'no duplicate heading for an existing day');

	const doc = readFileSync(path.join(dashboardDir, 'docs', 'plan-status.md'), 'utf8');
	assert.match(doc, /## Wave C/);
	assert.match(doc, /\| 3-C1 \| Axies \| wc1-axies-land-items \| ready \|/);
});

test('set on an unknown id fails without creating partial side effects', () => {
	const historyBefore = existsSync(historyPath) ? readFileSync(historyPath, 'utf8') : '';
	const result = run('set', '9-9', 'done', 'x', '--trace', 'new');
	assert.equal(result.status, 1);
	assert.equal(existsSync(historyPath) ? readFileSync(historyPath, 'utf8') : '', historyBefore);
});

test('log appends to the verify log table and prepends to state.json log', () => {
	const result = run('log', 'decision', 'User approved the wave C dispatch order.', '--trace', 'new');
	assert.equal(result.status, 0);
	const verifyLog = readFileSync(verifyLogPath, 'utf8');
	assert.match(verifyLog, /\| .+ \| - \| - \| decision \| User approved the wave C dispatch order\. \|/);
	const state = parseJson<PlanState>(readFileSync(statePath, 'utf8'));
	assert.equal(state.log[0]?.kind, 'decision');
	assert.equal(state.log[0]?.text, 'User approved the wave C dispatch order.');
});

test('bogus commands and missing arguments exit with usage status 2', () => {
	assert.equal(run('bogus').status, 2);
	assert.equal(run('spec').status, 2);
	assert.equal(run('set', '3-C1').status, 2);
	assert.equal(run('log', 'kind-only').status, 2);
});
