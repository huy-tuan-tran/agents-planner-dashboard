// A finished peer still open is named wherever its opener looks: plans.ts status <plan> done, plan.ts drift, the Stop hook (finish-check.ts,
// blocking) and the session-start and prompt lines, each with its peers.ts close command, once its branch is merged into the checkout's branch.
// Run as processes against a scratch data folder and a real git checkout with the peer's child worktree.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';
import { writeTestRegistry } from '@agent-planner/test-support/registry.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-peer-close-lines-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const PROJECT_MAIN = '22222222-aaaa-bbbb-cccc-000000000002';
const PLAN_SESSION = '55555555-aaaa-bbbb-cccc-000000000005';
const KEY = 'beefbeefbeefbeefbeefbeefbeefbeef';
const WORKTREE = 'beta-session-ab12';
const CLOSE = new RegExp(`peers\\.ts" close ${KEY} --trace new`);

const git = (cwd: string, ...args: string[]) => {
	const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
	assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
};

/** Project apd (PROJECT_MAIN's) with plan beta, all its tasks done, and beta's plan session peer on branch WORKTREE with one commit, merged or not. */
function setup({ merged }: { merged: boolean }) {
	const root = mkdtempSync(path.join(tmp, 'case-'));
	const checkout = path.join(root, 'repo');
	const base = path.join(checkout, '.agents', 'dashboard');
	const hooks = path.join(base, '.runtime');
	const transcripts = path.join(root, 'transcripts', 'p1');
	mkdirSync(transcripts, { recursive: true });
	for (const session of [PROJECT_MAIN, PLAN_SESSION]) writeFileSync(path.join(transcripts, `${session}.jsonl`), '{}');
	mkdirSync(checkout, { recursive: true });
	git(checkout, 'init', '-q', '-b', 'main');
	writeFileSync(path.join(checkout, '.gitignore'), '.agents/\n');
	git(checkout, 'add', '-A');
	git(checkout, 'commit', '-q', '-m', 'base');
	writeFileSync(path.join(createPlan(base, { id: 'beta', title: 'Beta' }), 'plan.json'), JSON.stringify({ tasks: [{ id: 'b1', title: 'b1', status: 'done' }] }));
	createProject(base, { id: 'apd', title: 'Agent planner', session: PROJECT_MAIN, trace: 'tr_abcdefgh1' });
	addPlans(base, 'apd', ['beta'], { session: PROJECT_MAIN, trace: 'tr_abcdefgh1' });
	const worktree = path.join(root, WORKTREE);
	git(checkout, 'worktree', 'add', '-q', '-b', WORKTREE, worktree);
	writeFileSync(path.join(worktree, 'beta.ts'), 'export const beta = 1;\n');
	git(worktree, 'add', 'beta.ts');
	git(worktree, 'commit', '-q', '-m', 'beta');
	if (merged) git(checkout, 'merge', '-q', '--no-ff', WORKTREE, '-m', 'merge beta');
	const peer: PeerEntry = { key: KEY, owner: { kind: 'project', id: 'apd' }, role: 'plan-session', plan: 'beta', taskPlan: 'beta', tasks: [], dispatchIds: ['ctx_0123456789ab'], orcaTask: 'task_0123456789ab', worktree: WORKTREE, mode: 'terminal', openedBy: PROJECT_MAIN, openedAt: '2026-11-30T08:00:00.000Z', trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [PLAN_SESSION], transcriptPaths: [] };
	writeTestRegistry(hooks, { plans: { beta: { sessionId: PLAN_SESSION, terminal: null, registeredAt: '2026-11-30T08:01:00.000Z', project: 'apd' } }, projects: { apd: { sessionId: PROJECT_MAIN, terminal: null, orcaRun: 'run_0123456789ab', peers: { [KEY]: peer } } }, workers: [] });
	const env = { ...process.env, DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: hooks, DASHBOARD_REPO_ROOT: checkout, CLAUDE_PROJECTS_DIR: path.dirname(transcripts), CLAUDE_CODE_SESSION_ID: PROJECT_MAIN };
	const cli = (tool: string, args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', `${tool}.ts`), ...args], { encoding: 'utf8', env });
	const hook = (name: string, input: Record<string, unknown>) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', `${name}.ts`)], { input: JSON.stringify(input), encoding: 'utf8', env }).stdout;
	return { cli, hook };
}

describe('a finished plan session whose branch is merged', () => {
	const { cli, hook } = setup({ merged: true });

	test('plans.ts status done names its peers.ts close command, to run in this turn', () => {
		const done = cli('plans', ['status', 'beta', 'done', '--trace', 'new']);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /Peers of plan beta still open \(close each in this turn, without asking the user\):/);
		assert.match(done.stdout, /plan session for plan beta \(beefbeef, child worktree beta-session-ab12\) is still open and its branch is merged: close it now/);
		assert.match(done.stdout, CLOSE);
	});

	test('plan.ts drift lists it with the fix', () => {
		const drift = cli('plan', ['--plan', 'beta', 'drift']);
		assert.match(drift.stdout, /plan session for plan beta .* is finished and its branch is merged into main, but it is still open/);
		assert.match(drift.stdout, new RegExp(`fix: .*${CLOSE.source}`));
	});

	test("the Stop hook blocks its opener's turn once on it, even while the plan session still reads as alive", () => {
		const first = JSON.parse(hook('finish-check', { session_id: PROJECT_MAIN })) as { decision?: string; reason?: string };
		assert.equal(first.decision, 'block');
		assert.match(first.reason ?? '', /FINISHED PEER STILL OPEN: the plan session for plan beta .* project apd's main session closes it now, in this turn, without asking the user/);
		assert.match(first.reason ?? '', CLOSE);
		assert.equal(hook('finish-check', { session_id: PROJECT_MAIN }).trim(), '', 'raised once');
	});

	test('the session-start and prompt lines name it', () => {
		assert.match(hook('session-start', { session_id: PROJECT_MAIN, source: 'startup' }), CLOSE);
		assert.match(hook('remind', { session_id: PROJECT_MAIN, prompt: 'hi' }), CLOSE);
	});
});

describe('a finished plan session whose branch is not merged', () => {
	const { cli, hook } = setup({ merged: false });

	test('plans.ts status done says to merge it, then close it; drift and the hooks wait for the merge', () => {
		const done = cli('plans', ['status', 'beta', 'done', '--trace', 'new']);
		assert.equal(done.status, 0, done.stderr);
		assert.match(done.stdout, /its branch beta-session-ab12 is not merged into main: merge it, then close it in the same turn/);
		assert.doesNotMatch(cli('plan', ['--plan', 'beta', 'drift']).stdout, CLOSE);
		assert.doesNotMatch(hook('finish-check', { session_id: PROJECT_MAIN }), /FINISHED PEER/);
		assert.doesNotMatch(hook('session-start', { session_id: PROJECT_MAIN, source: 'startup' }), CLOSE);
	});
});
