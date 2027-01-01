// GET /api/review-diff through a real dashboard: the commits an item links to as structured files, the saved worktree diff, the size cap, the
// project form, and the refusals. The parser is in packages/core/test/review-items/unified-diff.test.ts.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, test } from 'bun:test';
import { buildItem } from '@agent-planner/core/storage/pending-core.ts';
import { createPlan, extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';
import { projectDir } from '@agent-planner/core/storage/locations.ts';
import { freePort } from '@agent-planner/test-support/free-port.ts';
import { jsonBody } from '@agent-planner/test-support/json.ts';
import { waitForServer } from '@agent-planner/test-support/wait-for-server.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-review-diff-'));
let server: ChildProcess | undefined;
afterAll(() => {
	server?.kill();
	rmSync(tmp, { recursive: true, force: true });
});

interface Files {
	files: { path: string; oldPath: string | null; status: string; additions: number; deletions: number; binary: boolean; source: string; hunks: { lines: string[] }[] }[];
	commits: { sha: string; subject: string; author: string }[];
	tooLarge: boolean;
	truncated: boolean;
	problems: string[];
	worktree: string;
}

const repo = path.join(tmp, 'repo');
mkdirSync(repo, { recursive: true });
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (...args: string[]) => {
	const run = spawnSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=Tester', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: gitEnv });
	assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
	return run.stdout.trim();
};
const commit = (message: string, files: Record<string, string>) => {
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
		writeFileSync(path.join(repo, name), content);
	}
	git('add', '-A');
	git('commit', '-qm', message);
	return git('rev-parse', 'HEAD');
};

const base = path.join(tmp, 'data');
const item = (id: string, fields: { commits?: string; worktree?: string }) => ({ id, content: buildItem({ kind: 'review', title: `Item ${id}`, body: 'body', trace: 'tr_abcdefgh1', ...fields }) });
const ITEMS = {
	one: '20260101-review-one',
	range: '20260101-review-range',
	plain: '20260101-review-plain',
	work: '20260101-review-work',
	big: '20260101-review-big',
	gone: '20260101-review-gone',
	forged: '20260101-review-forged',
	renamed: '20260101-review-renamed',
	project: '20260101-review-project',
};
let origin = '';

beforeAll(async () => {
	git('init', '-q');
	const first = commit('first commit', { 'a.ts': 'one\ntwo\n', 'sp ace/b.ts': 'x\n' });
	const second = commit('second: edit, add, delete', { 'a.ts': 'one\nTWO\nthree\n', 'c.png': 'binary\0data', 'sp ace/b.ts': 'x\ny\n' });
	const third = commit('third: huge', { 'big.txt': Array.from({ length: 60000 }, (_, i) => `line number ${i} of a very large file`).join('\n') });
	git('mv', 'a.ts', 'a-renamed.ts');
	const fourth = commit('fourth: rename beside a huge file', { 'big2.txt': Array.from({ length: 60000 }, (_, i) => `another line ${i} of a very large file`).join('\n') });
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	createProject(base, { id: 'apd', title: 'Agent planner', session: 's', trace: 'tr_abcdefgh1' });
	addPlans(base, 'apd', ['alpha'], { session: 's', trace: 'tr_abcdefgh1' });
	const alpha = extraPlanDir(base, 'alpha');
	mkdirSync(path.join(alpha, 'pending'), { recursive: true });
	const write = (dir: string, entry: { id: string; content: string }) => {
		mkdirSync(path.join(dir, 'pending'), { recursive: true });
		writeFileSync(path.join(dir, 'pending', `${entry.id}.md`), entry.content);
	};
	write(alpha, item(ITEMS.one, { commits: `${first},${second}` }));
	write(alpha, item(ITEMS.range, { commits: `${first}..${second}` }));
	write(alpha, item(ITEMS.plain, {}));
	write(alpha, item(ITEMS.big, { commits: third }));
	write(alpha, item(ITEMS.renamed, { commits: fourth }));
	write(alpha, item(ITEMS.gone, { commits: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }));
	write(alpha, item(ITEMS.forged, { commits: '--output=/tmp/x,HEAD~1' }));
	write(alpha, item(ITEMS.work, { worktree: '2026-01-01T00:00:00.000Z' }));
	mkdirSync(path.join(alpha, 'attachments', ITEMS.work), { recursive: true });
	writeFileSync(path.join(alpha, 'attachments', ITEMS.work, 'worktree.diff'), 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-one\n+uno\n');
	write(projectDir(base, 'apd'), item(ITEMS.project, { commits: second }));
	const port = await freePort();
	server = spawn(process.execPath, [path.join(dashboardDir, 'apps', 'server', 'server.ts')], {
		env: { ...process.env, DASHBOARD_PORT: String(port), DASHBOARD_NO_POLL: '1', DASHBOARD_PLANS_BASE: base, DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'), AGENT_PLANNER_PROJECT: repo, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
		stdio: 'ignore',
	});
	origin = `http://127.0.0.1:${port}`;
	await waitForServer(origin);
}, 30_000);

const get = (query: string, init?: RequestInit) => fetch(`${origin}/api/review-diff?${query}`, init);

describe('GET /api/review-diff', () => {
	test('a list of commits: each commit listed, its files with hunks, the source of each file', async () => {
		const res = await get(`plan=alpha&item=${ITEMS.one}`);
		assert.equal(res.status, 200);
		const body = await jsonBody<Files>(res);
		assert.deepEqual(body.commits.map((entry) => [entry.subject, entry.author]), [['first commit', 'Tester'], ['second: edit, add, delete', 'Tester']]);
		assert.deepEqual(body.files.map((file) => [file.path, file.status, file.additions, file.deletions, file.binary, file.source === body.commits[0]?.sha]), [
			['a.ts', 'added', 2, 0, false, true],
			['sp ace/b.ts', 'added', 1, 0, false, true],
			['a.ts', 'modified', 2, 1, false, false],
			['c.png', 'added', 0, 0, true, false],
			['sp ace/b.ts', 'modified', 1, 0, false, false],
		]);
		assert.deepEqual(body.files[2]?.hunks[0]?.lines, [' one', '-two', '+TWO', '+three']);
		assert.deepEqual([body.tooLarge, body.truncated, body.problems], [false, false, []]);
	});

	test('a range: the commits it holds and one diff', async () => {
		const body = await jsonBody<Files>(await get(`plan=alpha&item=${ITEMS.range}`));
		assert.deepEqual(body.commits.map((entry) => entry.subject), ['second: edit, add, delete']);
		assert.deepEqual([...new Set(body.files.map((file) => file.source))], ['range']);
		assert.deepEqual(body.files.map((file) => file.path).sort(), ['a.ts', 'c.png', 'sp ace/b.ts']);
	});

	test('a saved worktree diff is read from the item folder', async () => {
		const body = await jsonBody<Files>(await get(`plan=alpha&item=${ITEMS.work}`));
		assert.deepEqual(body.files.map((file) => [file.path, file.source, file.additions, file.deletions]), [['a.ts', 'worktree', 1, 1]]);
		assert.equal(body.worktree, '2026-01-01T00:00:00.000Z');
		assert.deepEqual(body.commits, []);
	});

	test('a diff past the size cap answers the file list with its counts and a flag, no hunks', async () => {
		const body = await jsonBody<Files>(await get(`plan=alpha&item=${ITEMS.big}`));
		assert.equal(body.tooLarge, true);
		assert.deepEqual(body.files.map((file) => [file.path, file.additions, file.hunks.length]), [['big.txt', 60000, 0]]);
	});

	test('a rename inside a too-large diff lists the old path as deleted and the new path as added', async () => {
		const body = await jsonBody<Files>(await get(`plan=alpha&item=${ITEMS.renamed}`));
		assert.equal(body.tooLarge, true);
		assert.deepEqual(body.files.map((file) => [file.path, file.additions, file.deletions]).sort(), [['a-renamed.ts', 3, 0], ['a.ts', 0, 3], ['big2.txt', 60000, 0]]);
	});

	test('the project form finds a project item; a plan page finds the project item it shares', async () => {
		const body = await jsonBody<Files>(await get(`project=apd&item=${ITEMS.project}`));
		assert.deepEqual(body.commits.map((entry) => entry.subject), ['second: edit, add, delete']);
		assert.equal((await get(`plan=alpha&item=${ITEMS.project}`)).status, 200);
	});

	test('a commit this repo does not have, or a form of commits the page does not read, is a problem line, never a git argument', async () => {
		const gone = await jsonBody<Files>(await get(`plan=alpha&item=${ITEMS.gone}`));
		assert.deepEqual([gone.files, gone.problems.length], [[], 1]);
		assert.match(gone.problems.join(), /not in this repository/);
		const forged = await jsonBody<Files>(await get(`plan=alpha&item=${ITEMS.forged}`));
		assert.deepEqual([forged.files, forged.problems], [[], ['the item names commits in a form this page does not read']]);
	});

	test('refusals: unknown page or item, an item with no code, a bad id, a foreign origin, a write', async () => {
		assert.equal((await get(`plan=ghost&item=${ITEMS.one}`)).status, 404);
		assert.equal((await get(`project=ghost&item=${ITEMS.one}`)).status, 404);
		assert.equal((await get(`plan=alpha&item=20260101-review-nope`)).status, 404);
		assert.equal((await get(`plan=alpha&item=${ITEMS.plain}`)).status, 404);
		assert.equal((await get(`plan=alpha&item=..%2F..%2Fx`)).status, 400);
		assert.equal((await get(`plan=alpha`)).status, 400);
		assert.equal((await get(`plan=alpha&item=${ITEMS.one}&sha=HEAD&path=/etc/passwd`)).status, 200, 'extra parameters are ignored, never used');
		assert.equal((await get(`plan=alpha&item=${ITEMS.one}`, { headers: { origin: 'http://evil.example' } })).status, 403);
		assert.equal((await fetch(`${origin}/api/review-diff?plan=alpha&item=${ITEMS.one}`, { method: 'POST', headers: { origin, 'x-dashboard': '1', 'content-type': 'application/json' }, body: '{}' })).status, 405);
	});
});

describe('GET /api/commit-diff', () => {
	const commitDiff = (query: string) => fetch(`${origin}/api/commit-diff?${query}`);
	const alphaPending = (id: string, content: string) => writeFileSync(path.join(extraPlanDir(base, 'alpha'), 'pending', `${id}.md`), content);
	const secondSha = () => git('rev-list', '--max-count=1', '--grep=second:', 'HEAD');
	const thirdSha = () => git('rev-list', '--max-count=1', '--grep=third:', 'HEAD');
	const CARD = '20260101-summary-card';

	test('a commit the item names (in its commits field, or as a #commit link in its body): its files with hunks, by full or short sha', async () => {
		const sha = secondSha();
		alphaPending(CARD, buildItem({ kind: 'summary', title: 'Card', body: `A link: [\`x\`](#commit/${sha}/a.ts) and [y](#commit/${thirdSha().slice(0, 10)})`, trace: 'tr_abcdefgh1' }));
		for (const wanted of [sha, sha.slice(0, 9)]) {
			const res = await commitDiff(`plan=alpha&item=${CARD}&sha=${wanted}`);
			assert.equal(res.status, 200, wanted);
			const body = await jsonBody<Files>(res);
			assert.deepEqual(body.commits.map((entry) => entry.subject), ['second: edit, add, delete']);
			assert.deepEqual(body.files.map((file) => [file.path, file.status]), [['a.ts', 'modified'], ['c.png', 'added'], ['sp ace/b.ts', 'modified']]);
			assert.deepEqual(body.files[0]?.hunks[0]?.lines, [' one', '-two', '+TWO', '+three']);
		}
		assert.equal((await commitDiff(`plan=alpha&item=${CARD}&sha=${thirdSha().slice(0, 10)}`)).status, 200, 'a short sha the body names');
		assert.equal((await commitDiff(`plan=alpha&item=${ITEMS.one}&sha=${sha}`)).status, 200, 'a commit in the item\'s commits field');
		assert.equal((await commitDiff(`project=apd&item=${ITEMS.project}&sha=${sha}`)).status, 200, 'the project form');
	});

	test('a commit the item does not name is 404, though it exists in the repository', async () => {
		const first = git('rev-list', '--max-count=1', '--grep=first commit', 'HEAD');
		assert.equal((await commitDiff(`plan=alpha&item=${CARD}&sha=${first}`)).status, 404, 'a real commit of the repo, not named by the card');
		assert.equal((await commitDiff(`plan=alpha&item=${ITEMS.plain}&sha=${secondSha()}`)).status, 404, 'an item with no commits and no link');
		assert.equal((await commitDiff(`plan=alpha&item=${ITEMS.one}&sha=${thirdSha()}`)).status, 404, 'a commit named by another item');
	});

	test('a branch or tag named like a sha cannot stand in for the commit', async () => {
		const first = git('rev-list', '--max-count=1', '--grep=first commit', 'HEAD');
		git('branch', 'beefbee', first);
		alphaPending('20260101-review-branchlike', buildItem({ kind: 'review', title: 'Branch-like', body: 'x', commits: 'beefbee', trace: 'tr_abcdefgh1' }));
		assert.equal((await commitDiff('plan=alpha&item=20260101-review-branchlike&sha=beefbee')).status, 404);
	});

	test('a missing item, a bad item id, a sha that is not hex, an option, a bad repo name or an unknown page is refused', async () => {
		const sha = secondSha();
		assert.equal((await commitDiff(`plan=alpha&item=20260101-review-nothere&sha=${sha}`)).status, 404, 'no such item');
		assert.equal((await commitDiff(`plan=alpha&sha=${sha}`)).status, 400, 'no item');
		assert.equal((await commitDiff(`plan=alpha&item=..%2Fx&sha=${sha}`)).status, 400, 'bad item id');
		for (const bad of ['--output=/tmp/x', 'HEAD', 'xyz1234', 'abc12', 'a'.repeat(41)]) assert.equal((await commitDiff(`plan=alpha&item=${CARD}&sha=${encodeURIComponent(bad)}`)).status, 400, bad);
		assert.equal((await commitDiff(`plan=alpha&item=${CARD}&sha=${sha}&repo=..%2Fx`)).status, 400);
		assert.equal((await commitDiff(`plan=nope&item=${CARD}&sha=${sha}`)).status, 404);
		assert.equal((await commitDiff(`item=${CARD}&sha=${sha}`)).status, 404);
	});
});
