// The decisions of `peers.ts open` (apps/cli/src/addons/peers/open.ts): the cap, which tasks may be opened, the workspace choice, and the child
// worktree's name. Which peers count is in packages/core/test/peers/peer-state.test.ts; the command itself runs in e2e/peers/peers-cli.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'bun:test';
import type { ManifestTask, PlanManifest } from '@agent-planner/core/types/plans.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';
import { PEERS_PER_PLAN, PEERS_TOTAL, capRefusal, childWorktreeName, chooseWorkspace, pathsOverlap, peerRepo, taskRefusals } from '../../src/addons/peers/open.ts';

const now = Date.parse('2026-11-23T12:00:00Z');
const MAIN = '11111111-aaaa-bbbb-cccc-000000000001';
const LIVE = '22222222-aaaa-bbbb-cccc-000000000002';
const peer = (key: string, extra: Partial<PeerEntry> = {}): PeerEntry => ({ key, owner: { kind: 'plan', id: 'alpha' }, role: 'task-peer', plan: 'alpha', taskPlan: 'alpha', tasks: ['t1'], dispatchIds: [], worktree: 'current', mode: 'terminal', openedBy: MAIN, openedAt: new Date(now - 60000).toISOString(), trace: 'tr_abcdefgh1', state: 'opened', sessionIds: [], transcriptPaths: [], ...extra });
const task = (id: string, extra: Partial<ManifestTask> = {}): ManifestTask => ({ id, status: 'pending', ...extra });

describe('the cap', () => {
	test('the cap: 4 per plan, 8 in total', () => {
		const many = (count: number, plan: string) => Array.from({ length: count }, (_, index) => peer(`${plan}${index}`, { plan }));
		assert.equal(capRefusal(many(PEERS_PER_PLAN - 1, 'alpha'), 'alpha'), null);
		assert.match(capRefusal(many(PEERS_PER_PLAN, 'alpha'), 'alpha') ?? '', /already has 4 open peers \(at most 4 per plan\)/);
		const total = [...many(3, 'alpha'), ...many(3, 'beta'), ...many(2, 'gamma')];
		assert.equal(total.length, PEERS_TOTAL);
		assert.match(capRefusal(total, 'delta') ?? '', /8 peers are open \(at most 8 in total\)/);
	});

	test("a project's own tasks have a bucket of 4 of their own, and count toward the 8", () => {
		const own = Array.from({ length: PEERS_PER_PLAN }, (_, index) => peer(`p${index}`, { owner: { kind: 'project', id: 'apd' }, plan: 'project:apd', taskPlan: 'project:apd' }));
		assert.match(capRefusal(own, 'project:apd') ?? '', /project apd's own tasks already have 4 open peers \(at most 4, as per plan\): wait for one to finish \(peers\.ts status --project apd\)/);
		assert.equal(capRefusal(own, 'apd'), null, 'a plan named like the project keeps its own bucket');
		assert.equal(capRefusal(own.slice(1), 'project:apd'), null);
		const full = [...own, ...Array.from({ length: PEERS_TOTAL - PEERS_PER_PLAN }, (_, index) => peer(`b${index}`, { plan: `beta${index}` }))];
		assert.match(capRefusal(full, 'gamma') ?? '', /8 peers are open/);
	});
});

describe('which tasks may be opened', () => {
	const plan: PlanManifest = {
		tasks: [task('base', { status: 'done' }), task('t1', { depends_on: ['base'] }), task('t2', { depends_on: ['t1'] }), task('t3', { status: 'running', agent: LIVE, agent_kind: 'peer' }), task('t4', { status: 'running', agent: MAIN, agent_kind: 'peer' }), task('t5', { status: 'waiting-user' })],
	};
	const holders = { peers: new Map([['t5', 'abcdef0123456789abcdef0123456789']]), liveSession: (id: string) => id === LIVE };

	test('a ready task passes; a running task of a dead peer session passes', () => {
		assert.deepEqual(taskRefusals(plan, ['t1', 't4'], holders), []);
	});

	test('unknown, done, held by a counting peer, running in a live peer session, waiting on a dependency', () => {
		assert.deepEqual(taskRefusals(plan, ['nope', 'base', 't5', 't3', 't2'], holders), ['unknown task nope', 'task base is done', 'task t5 is held by peer abcdef01 (peers.ts status shows it)', 'task t3 is running in peer session 22222222', 'task t2 waits on t1 (not done)']);
	});
});

describe('the workspace', () => {
	test('paths overlap when one is the other or inside its folder', () => {
		assert.ok(pathsOverlap('apps/cli/peers.ts', 'apps/cli/peers.ts'));
		assert.ok(pathsOverlap('apps/cli/', 'apps/cli/peers.ts'));
		assert.ok(pathsOverlap('apps/web/ui/*', 'apps/web/ui/chats/ChatsTab.svelte'));
		assert.ok(pathsOverlap('apps/web/**', 'apps/web/ui/x.ts'));
		assert.ok(!pathsOverlap('apps/cli/peers.ts', 'apps/cli/peers.tsx'));
		assert.ok(!pathsOverlap('apps/cli', 'apps/client'));
	});

	test("current when every task owns paths that overlap no counting peer's there; otherwise a child worktree", () => {
		const owning = [task('t1', { owned_paths: ['apps/cli/peers.ts'] }), task('t2', { owned_paths: ['packages/core/src/x.ts'] })];
		assert.equal(chooseWorkspace(owning, ['apps/web/ui/'], false), 'current');
		assert.equal(chooseWorkspace(owning, ['apps/cli/'], false), 'child', 'overlap');
		assert.equal(chooseWorkspace([...owning, task('t3')], [], false), 'child', 'a task with no owned paths');
		assert.equal(chooseWorkspace(owning, [], true), 'child', '--own-worktree');
	});

	test("the child worktree's name", () => {
		assert.equal(childWorktreeName('alpha', 't1', '3f2a'), 'alpha-t1-3f2a');
		assert.equal(childWorktreeName('project:apd', 'p1', '3f2a'), 'apd-p1-3f2a', "a project's own tasks: the project id, no colon");
		assert.equal(childWorktreeName('alpha', null, '3f2a'), 'alpha-session-3f2a');
	});
});

test("in a project across repos, a peer works in its tasks' repo: none when it is the opener's, the repo's name otherwise, a refusal when the tasks span repos", () => {
	const task = (id: string, repo?: string) => ({ id, phase: 'p', title: id, ...(repo && { repo }) }) as ManifestTask;
	assert.deepEqual(peerRepo([task('a', 'fe'), task('b', 'fe')], 'fe', 'workspace'), { repo: null });
	assert.deepEqual(peerRepo([task('a'), task('b', 'workspace')], 'workspace', 'workspace'), { repo: null });
	assert.deepEqual(peerRepo([task('a', 'server')], 'fe', 'workspace'), { repo: 'server' });
	assert.deepEqual(peerRepo([task('b')], 'fe', 'workspace'), { repo: 'workspace' });
	assert.deepEqual(peerRepo([task('a', 'fe'), task('b', 'server')], 'fe', 'workspace'), { refusal: 'tasks a (fe), b (server) are in different repos: open one peer per repo' });
});
