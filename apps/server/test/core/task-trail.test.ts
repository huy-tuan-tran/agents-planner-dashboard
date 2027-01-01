// readTaskTrail on fixtures: a git repo with a kept merge and a merge that merge.ts reverted by itself (its record was refused, so no card), a
// card autopilot took and the user reopened, a merge record with its checks, a forced restart, a peer, the CLI history and a commit of another
// task whose id starts with this one's.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import type { AutopilotTake } from '@agent-planner/core/storage/autopilot-switch.ts';
import type { ScannedItem } from '@agent-planner/core/types/review-items.ts';
import type { PeerEntry } from '@agent-planner/core/types/sessions.ts';
import { checksOf, readTaskTrail, type TaskTrailInput, type TrailEntry } from '../../src/task-trail.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'task-trail-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(scratch, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };

const repo = path.join(scratch, 'repo');
mkdirSync(repo);
/** Runs git in the fixture repo with commit times one minute apart from `minute`, so the trail's order is fixed. */
function git(minute: number, ...args: string[]): string {
	const date = `2026-12-03T10:${String(minute).padStart(2, '0')}:00Z`;
	const run = spawnSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], {
		encoding: 'utf8',
		env: { ...gitEnv, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
	});
	assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
	return run.stdout.trim();
}
function commitFile(minute: number, file: string, message: string): string {
	writeFileSync(path.join(repo, file), `${message}\n`);
	git(minute, 'add', '-A');
	git(minute, 'commit', '-qm', message);
	return git(minute, 'rev-parse', 'HEAD');
}

git(0, 'init', '-q');
commitFile(1, 'base.txt', 'start');
// The first branch: one commit naming the task, merged and kept.
git(2, 'checkout', '-qb', 'peer-one');
const firstWork = commitFile(3, 'one.txt', 'The trail reads cards (p-trail)');
git(4, 'checkout', '-q', 'main');
git(5, 'merge', '--no-ff', '-q', '-m', 'Merge the first trail work', 'peer-one');
const keptMerge = git(5, 'rev-parse', 'HEAD');
// Another task whose id starts with this one's: never on this trail.
commitFile(6, 'other.txt', 'Design notes (p-trail-design)');
// The second branch: merged, then reverted by merge.ts itself when its record was refused.
git(7, 'checkout', '-qb', 'peer-two');
commitFile(8, 'two.txt', 'The trail reads git (p-trail)');
git(9, 'checkout', '-q', 'main');
git(10, 'merge', '--no-ff', '-q', '-m', 'Merge the second trail work', 'peer-two');
const revertedMerge = git(10, 'rev-parse', 'HEAD');
git(11, 'revert', '-m', '1', '--no-edit', revertedMerge);
const selfRevert = git(11, 'rev-parse', 'HEAD');

const plan = path.join(scratch, 'plan');
mkdirSync(plan);
const line = (record: object): string => `${JSON.stringify(record)}\n`;
writeFileSync(
	path.join(plan, 'trace.jsonl'),
	[
		line({ at: '2026-12-03T10:02:00.000Z', trace: 'tr_aaaaaaaa', plan: 'p-demo', actor: 'agent', session: 's', action: 'peer.link', target: `peer:${'c'.repeat(32)}`, detail: 'session x linked (by marker): tasks p-trail running' }),
		line({ at: '2026-12-03T10:02:30.000Z', trace: 'tr_aaaaaaaa', plan: 'p-demo', actor: 'agent', session: 's', action: 'item.autopilot', target: 'pending:q-take', detail: 'taken by autopilot' }),
		line({ at: '2026-12-03T10:05:30.000Z', trace: 'tr_bbbbbbbb', plan: 'p-demo', actor: 'agent', session: 's', action: 'merge.restart', target: 'task:p-trail', detail: `${keptMerge} forced` }),
		line({ at: '2026-12-03T10:06:30.000Z', trace: 'tr_aaaaaaaa', plan: 'p-demo', actor: 'user', session: null, action: 'item.review', target: 'pending:q-take', detail: 'Which way? (reopened from autopilot)' }),
		line({ at: '2026-12-03T10:07:00.000Z', trace: 'tr_aaaaaaaa', plan: 'p-demo', actor: 'agent', session: 's', action: 'plan.set', target: 'state:tasks:p-trail', detail: 'running -> waiting-user: question q-take' }),
		line({ at: '2026-12-03T10:07:10.000Z', trace: 'tr_cccccccc', plan: 'p-demo', actor: 'agent', session: 's', action: 'peer.link', target: `peer:${'d'.repeat(32)}`, detail: 'tasks p-trail-design running' }),
		'not json\n',
	].join(''),
);
writeFileSync(
	path.join(plan, 'history.jsonl'),
	[
		line({ at: '2026-12-03T10:01:30.000Z', plan: 'p-demo', op: 'task.edit', id: 'p-trail', fields: ['status', 'agent', 'agent_kind'], from: 'pending', to: 'running' }),
		line({ at: '2026-12-03T10:06:59.500Z', plan: 'p-demo', op: 'task.edit', id: 'p-trail', fields: ['status'], from: 'waiting-user', to: 'running' }),
		line({ at: '2026-12-03T10:07:00.500Z', plan: 'p-demo', op: 'task.edit', id: 'p-trail', fields: ['status', 'note'], from: 'running', to: 'waiting-user' }),
		line({ at: '2026-12-03T10:07:05.000Z', plan: 'p-demo', op: 'task.edit', id: 'p-trail-design', fields: ['status'], from: 'running', to: 'done' }),
	].join(''),
);

const card = (fields: Partial<ScannedItem> & Pick<ScannedItem, 'id' | 'kind' | 'title' | 'created'>): ScannedItem => ({
	trace: '',
	session: '',
	from: '',
	follows: '',
	task: 'p-trail',
	group: '',
	members: [],
	outcome: '',
	reason: '',
	edited: '',
	commits: '',
	worktree: '',
	improves: [],
	body: '',
	status: 'done',
	movedAt: null,
	...fields,
});

const items: ScannedItem[] = [
	card({ id: 'q-take', kind: 'question', title: 'Which way? <img src=x onerror=alert(1)>', created: '2026-12-03T10:02:20.000Z', status: 'pending', outcome: 'autopilot', reason: 'taken by autopilot: The first way', archivedAt: '2026-12-03T10:02:30.000Z' }),
	card({ id: 'r-record', kind: 'review', title: 'Merge the first trail work', created: '2026-12-03T10:05:10.000Z', outcome: 'autopilot', reason: `merged by autopilot: ${keptMerge}`, archivedAt: '2026-12-03T10:05:10.000Z', body: '## Summary\n\nx\n\n## Checks\n\n- typecheck: pass\n- tests: pass\n- eval: not needed\n' }),
	card({ id: 'q-other', kind: 'question', title: 'Not this task', created: '2026-12-03T10:03:00.000Z', task: 'p-trail-design' }),
];
const takes: AutopilotTake[] = [
	{ item: 'q-take', plan: 'p-demo', task: 'p-trail', kind: 'routine', option: 'The first way', optionsHash: '', progress: '', at: '2026-12-03T10:02:30.000Z', reopened: true },
	{ item: 'r-record', plan: 'p-demo', task: 'p-trail', kind: 'merge', option: 'keep', optionsHash: '', progress: '', at: '2026-12-03T10:05:10.000Z', commit: keptMerge },
];
const peers: PeerEntry[] = [
	{ key: 'c'.repeat(32), owner: { kind: 'plan', id: 'p-demo' }, role: 'task-peer', plan: 'p-demo', taskPlan: 'p-demo', tasks: ['p-trail'], dispatchIds: [], worktree: 'w', mode: 'terminal', openedBy: 's', openedAt: '2026-12-03T10:01:50.000Z', trace: 'tr_aaaaaaaa', state: 'opened', sessionIds: ['8a3569c4-3e1c-4988-81bf-ab49db6c8b66'], transcriptPaths: [] },
];

const input: TaskTrailInput = { planId: 'p-demo', projectId: 'apd', task: 'p-trail', agent: '8a3569c4', agentKind: 'peer', items, takes, peers, traceRoot: plan, historyFile: path.join(plan, 'history.jsonl'), repoDir: repo };
const kinds = (entries: readonly TrailEntry[]): string[] => entries.map((entry) => entry.kind);

describe('readTaskTrail', () => {
	test('lists everything that touched the task, oldest first, and nothing of the task whose id starts with it', async () => {
		const trail = await readTaskTrail(input);
		assert.deepEqual(trail.problems, []);
		const times = trail.entries.map((entry) => Date.parse(entry.at));
		assert.deepEqual(times, [...times].sort((a, b) => a - b));
		assert.ok(!trail.entries.some((entry) => /p-trail-design|Not this task|Design notes/.test(`${entry.title} ${entry.detail ?? ''}`)));
		assert.ok(!trail.entries.some((entry) => entry.peer === 'dddddddd'));
		for (const kind of ['card', 'take', 'reopen', 'status', 'peer', 'commit', 'merge', 'revert', 'restart']) assert.ok(kinds(trail.entries).includes(kind), `a ${kind} row`);
	});

	test('a taken card carries its option and the reopen; the card title stays the text it was', async () => {
		const trail = await readTaskTrail(input);
		const take = trail.entries.find((entry) => entry.kind === 'take');
		assert.equal(take?.option, 'The first way');
		assert.equal(take?.item, 'q-take');
		assert.equal(take?.reopened, true);
		assert.equal(take?.title, 'Which way? <img src=x onerror=alert(1)>');
		assert.equal(trail.entries.find((entry) => entry.kind === 'reopen')?.item, 'q-take');
	});

	test('the kept merge carries its record card and checks; the forced restart is listed', async () => {
		const trail = await readTaskTrail(input);
		const merge = trail.entries.find((entry) => entry.kind === 'merge' && entry.sha === keptMerge);
		assert.equal(merge?.item, 'r-record');
		assert.deepEqual(merge?.checks, ['typecheck: pass', 'tests: pass', 'eval: not needed']);
		assert.equal(merge?.noRecord, undefined);
		// The merge's own take is the merge row, not a take row of its own.
		assert.equal(trail.entries.filter((entry) => entry.kind === 'take').length, 1);
		const restart = trail.entries.find((entry) => entry.kind === 'restart');
		assert.equal(restart?.sha, keptMerge);
		assert.equal(restart?.forced, true);
		// The branch commit shows once, as a commit; the merge commit is not listed again as a commit.
		assert.equal(trail.entries.filter((entry) => entry.sha === firstWork).length, 1);
	});

	test('a merge merge.ts reverted by itself shows with no record card, and its revert names it', async () => {
		const trail = await readTaskTrail(input);
		const merge = trail.entries.find((entry) => entry.kind === 'merge' && entry.sha === revertedMerge);
		assert.equal(merge?.noRecord, true);
		assert.equal(merge?.revertedBy, selfRevert);
		const revert = trail.entries.find((entry) => entry.kind === 'revert');
		assert.equal(revert?.sha, selfRevert);
		assert.equal(revert?.reverts, revertedMerge);
	});

	test('a status move carries the reason plan.ts set gave it, and the peer its window and session', async () => {
		const trail = await readTaskTrail(input);
		const waiting = trail.entries.find((entry) => entry.kind === 'status' && entry.title === 'running → waiting-user');
		assert.equal(waiting?.detail, 'question q-take');
		// The start one second earlier does not take the waiting move's reason.
		assert.equal(trail.entries.find((entry) => entry.kind === 'status' && entry.title === 'pending → running')?.detail, '');
		assert.equal(trail.entries.filter((entry) => entry.kind === 'status').length, 3);
		const opened = trail.entries.find((entry) => entry.kind === 'peer' && entry.sessions);
		assert.equal(opened?.peer, 'cccccccc');
		assert.deepEqual(opened?.sessions, ['8a3569c4-3e1c-4988-81bf-ab49db6c8b66']);
	});

	test('a subagent on the task shows at its last agent change; a folder with no git says so', async () => {
		const trail = await readTaskTrail({ ...input, agent: 'trail-builder', agentKind: undefined, repoDir: path.join(scratch, 'plan') });
		const agent = trail.entries.find((entry) => entry.kind === 'agent');
		assert.equal(agent?.agent, 'trail-builder');
		assert.equal(agent?.at, '2026-12-03T10:01:30.000Z');
		assert.equal(kinds(trail.entries).includes('merge'), false);
	});

	test('missing logs and no repo give an empty trail with no problem', async () => {
		const trail = await readTaskTrail({ ...input, items: [], takes: [], peers: [], traceRoot: path.join(scratch, 'none'), historyFile: path.join(scratch, 'none', 'h.jsonl'), repoDir: '' });
		assert.deepEqual(trail, { task: 'p-trail', entries: [], problems: [] });
	});
});

describe('checksOf', () => {
	test('reads the bullet lines of the ## Checks section only', () => {
		assert.deepEqual(checksOf('## Summary\n\n- not a check\n\n## Checks\n\n- typecheck: pass\n* build: pass\n\n## Eval\n\n- compare\n'), ['typecheck: pass', 'build: pass']);
		assert.deepEqual(checksOf('no section'), []);
	});
});
