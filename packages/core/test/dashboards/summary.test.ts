// Another repo's data folder read from outside (packages/core/src/domain/dashboard-summary.ts) and the capped, no-follow readers under it
// (packages/core/src/storage/fs-safe.ts): what a summary joins per project, the caps, title cleaning, and the hostile files a repo can carry
// through git (a symlinked state file, a FIFO, a symlinked folder).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { SUMMARY_LIMITS, listRepoItems, oneLine, reviewItemsWaiting, summarizeDashboard } from '@agent-planner/core/domain/dashboard-summary.ts';
import { listDirNoFollow, readFileCapped } from '@agent-planner/core/storage/fs-safe.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-summary-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let counter = 0;
const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const item = (title: string, created: string) => `---\nkind: review\ntitle: ${title}\ncreated: ${created}\n---\n\nbody\n`;

/** A data folder: plans `alpha` (in project `apd`, with sub plan `alpha-sub`) and `loose`, project `apd`, items, traces and sessions. */
function dataFolder(): string {
	const base = path.join(tmp, `data-${(counter += 1)}`, '.agents', 'dashboard');
	write(path.join(base, 'projects', 'apd', 'project.json'), JSON.stringify({ title: 'APD', status: 'active' }));
	write(path.join(base, 'projects', 'apd', 'pending', '20261101-review-own.md'), item('Own', '2026-11-01T00:00:00Z'));
	write(path.join(base, 'projects', 'apd', 'trace.jsonl'), `${JSON.stringify({ at: '2026-11-20T00:00:00Z', action: 'x' })}\n`);
	write(path.join(base, 'plans', 'alpha', 'plan-meta.json'), JSON.stringify({ title: 'Alpha', status: 'active', project: 'apd' }));
	write(path.join(base, 'plans', 'alpha', 'state.json'), JSON.stringify({ tasks: [{ status: 'done' }, { status: 'waiting-user' }, { status: 'blocked' }, { status: 'draft' }] }));
	write(path.join(base, 'plans', 'alpha', 'pending', '20261020-review-older.md'), item('Older', '2026-10-20T00:00:00.000Z'));
	write(path.join(base, 'plans', 'alpha', 'pickup', '20261021-review-picked.md'), item('Picked', '2026-10-21T00:00:00Z'));
	write(path.join(base, 'plans', 'alpha', 'trace.jsonl'), `${JSON.stringify({ at: '2026-11-24T00:00:00Z' })}\n{broken\n`);
	write(path.join(base, 'plans', 'alpha-sub', 'plan-meta.json'), JSON.stringify({ title: 'Sub', kind: 'subplan', parent: 'alpha', parentTask: '1-1' }));
	write(path.join(base, 'plans', 'alpha-sub', 'state.json'), JSON.stringify({ tasks: [{ status: 'done' }] }));
	write(path.join(base, 'plans', 'loose', 'plan-meta.json'), JSON.stringify({ title: 'Loose' }));
	write(path.join(base, 'plans', 'loose', 'pending', '20261102-question-q.md'), item('Q', '2026-11-02T00:00:00Z'));
	write(path.join(base, 'global', 'pending', '20261103-review-g.md'), item('G', '2026-11-03T00:00:00Z'));
	mkdirSync(path.join(base, 'plans', '_deleted', 'old-1'), { recursive: true });
	const peer = { key: 'a'.repeat(32), owner: { kind: 'project', id: 'apd' }, role: 'task-peer', plan: 'alpha', state: 'opened', openedBy: 'x', tasks: [] };
	write(path.join(base, '.runtime', 'sessions.json'), JSON.stringify({ plans: { alpha: { sessionId: '11111111-aaaa-bbbb-cccc-000000000001', engine: 'chat', hostPid: process.pid, terminal: null, registeredAt: '' } }, projects: { apd: { sessionId: '22222222-aaaa-bbbb-cccc-000000000002', terminal: null, registeredAt: '', peers: { [peer.key]: peer } } }, workers: [] }));
	return base;
}

describe('summarizeDashboard', () => {
	test('joins each project\'s plans, items, traces, sessions and peers; loose plans and global items apart', () => {
		const summary = summarizeDashboard({ dataDir: dataFolder() });
		assert.equal(summary.truncated, false);
		const project = defined(summary.projects[0], 'the project');
		assert.equal(project.title, 'APD');
		assert.deepEqual(project.plans.map((plan) => plan.id), ['alpha', 'alpha-sub'], 'the sub plan follows its root plan');
		const alpha = defined(project.plans[0], 'alpha');
		assert.deepEqual(alpha.tasks, { total: 3, done: 1, draft: 1, waitingUser: 1, blocked: 1 });
		assert.deepEqual(alpha.items, { toReview: 1, pickup: 1, oldestToReviewAt: '2026-10-20T00:00:00.000Z' });
		assert.equal(alpha.session, 'alive', 'a chat session lives while its host process runs');
		assert.equal(project.main, 'unknown', 'a terminal session with no transcript found');
		assert.equal(project.taskPeersRunning, 1);
		assert.equal(project.lastTraceAt, '2026-11-24T00:00:00.000Z', 'the newest event across the project and its plans');
		assert.deepEqual(project.items, { toReview: 1, pickup: 0, oldestToReviewAt: '2026-11-01T00:00:00.000Z' });
		assert.deepEqual(summary.loosePlans.map((plan) => plan.id), ['loose']);
		assert.equal(summary.globalItems.toReview, 1);
		assert.equal(reviewItemsWaiting(summary), 4);
	});

	test('a symlinked state file, a symlinked plan folder and a FIFO are never followed or opened', () => {
		const base = dataFolder();
		const secret = path.join(tmp, `secret-${(counter += 1)}.json`);
		writeFileSync(secret, JSON.stringify({ tasks: [{ status: 'done' }, { status: 'done' }] }));
		const state = path.join(base, 'plans', 'loose', 'state.json');
		symlinkSync(secret, state);
		symlinkSync(path.join(base, 'plans', 'alpha'), path.join(base, 'plans', 'linked'));
		const fifo = path.join(base, 'plans', 'alpha', 'plan-meta.json');
		rmSync(fifo);
		assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
		const started = Date.now();
		const summary = summarizeDashboard({ dataDir: base });
		assert.ok(Date.now() - started < 2000, 'the FIFO did not block');
		const loose = defined(summary.loosePlans.find((plan) => plan.id === 'loose'), 'loose');
		assert.equal(loose.tasks.total, 0, 'the symlinked state.json was not read');
		assert.ok(![...summary.loosePlans, ...summary.projects.flatMap((project) => project.plans)].some((plan) => plan.id === 'linked'), 'the symlinked plan folder is not a plan');
		assert.equal(readFileCapped(fifo, 1024).status, 'refused');
		assert.deepEqual(readFileCapped(state, 1024), { status: 'refused', reason: 'a symlink' });
	});

	test('past the caps the summary says truncated', () => {
		const base = dataFolder();
		for (let n = 0; n < 4; n += 1) write(path.join(base, 'plans', 'loose', 'pending', `2026110${n}-review-x${n}.md`), item(`x${n}`, '2026-11-01T00:00:00Z'));
		const small = { ...SUMMARY_LIMITS, maxItemsPerFolder: 3 };
		assert.equal(summarizeDashboard({ dataDir: base }, small).truncated, true, 'too many items in one folder');
		assert.equal(summarizeDashboard({ dataDir: base }, { ...SUMMARY_LIMITS, maxPlans: 1 }).truncated, true, 'too many plans');
		write(path.join(base, 'plans', 'loose', 'state.json'), JSON.stringify({ tasks: [], pad: 'x'.repeat(2048) }));
		const tight = summarizeDashboard({ dataDir: base }, { ...SUMMARY_LIMITS, maxJsonBytes: 1024 });
		assert.equal(tight.truncated, true, 'a JSON file over its cap');
		assert.equal(summarizeDashboard({ dataDir: base }).truncated, false);
	});

	test('titles are cleaned to one line: no control or bidi characters', () => {
		assert.equal(oneLine('a\nb\tc‮d⁦e\u0007f'), 'a b c d e f');
		assert.equal(oneLine('x'.repeat(200)).length, 80);
		const base = dataFolder();
		write(path.join(base, 'plans', 'loose', 'plan-meta.json'), JSON.stringify({ title: 'Evil\n‮title' }));
		write(path.join(base, 'plans', 'loose', 'pending', '20261104-review-evil.md'), item('Evil ‮item\u0007', '2026-11-04T00:00:00Z'));
		assert.equal(defined(summarizeDashboard({ dataDir: base }).loosePlans[0], 'loose').title, 'Evil title');
		const evil = defined(listRepoItems({ dataDir: base }).items.find((one) => one.id === '20261104-review-evil'), 'the item');
		assert.equal(evil.title, 'Evil item');
	});
});

describe('listRepoItems', () => {
	test('every item of the projects, plans and global folder, with where it is', () => {
		const { items, truncated } = listRepoItems({ dataDir: dataFolder() });
		assert.equal(truncated, false);
		assert.deepEqual(items.map((one) => `${one.scope} ${one.status} ${one.id} ${one.title}`), ['project:apd pending 20261101-review-own Own', 'plan:alpha pending 20261020-review-older Older', 'plan:alpha pickup 20261021-review-picked Picked', 'plan:loose pending 20261102-question-q Q', 'global pending 20261103-review-g G']);
	});
});

describe('listDirNoFollow', () => {
	test('lists by each entry\'s own type and stops at the cap', () => {
		const dir = path.join(tmp, `dir-${(counter += 1)}`);
		write(path.join(dir, 'a.md'), 'x');
		mkdirSync(path.join(dir, 'sub'));
		symlinkSync(path.join(dir, 'sub'), path.join(dir, 'link'));
		const all = listDirNoFollow(dir, 10);
		assert.deepEqual(all.entries.map((entry) => `${entry.name}:${entry.kind}`).sort(), ['a.md:file', 'link:other', 'sub:dir']);
		assert.equal(listDirNoFollow(dir, 2).truncated, true);
		assert.deepEqual(listDirNoFollow(path.join(dir, 'link'), 10).entries, [], 'a symlinked folder lists nothing');
	});
});

describe('times from another repo', () => {
	test('are written again as ISO times, never passed through as their own text', () => {
		const base = path.join(tmp, `times-${(counter += 1)}`, '.agents', 'dashboard');
		write(path.join(base, 'plans', 'loose', 'pending', '20261105-review-t.md'), item('T', '2026-11-05T00:00:00+07:00'));
		write(path.join(base, 'plans', 'loose', 'pending', '20261106-review-u.md'), item('U', '2026-11-06 \u001b[31m'));
		const [first, second] = listRepoItems({ dataDir: base }).items;
		assert.equal(first?.created, '2026-11-04T17:00:00.000Z');
		assert.ok(!second?.created.includes('\u001b'));
	});
});
