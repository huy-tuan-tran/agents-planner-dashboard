// `pending.ts add review|edit --commits ... --worktree`: the commits an item is about are checked and stored as full shas, the uncommitted diff is
// saved next to the item. Parser units are in packages/core/test/domain/commit-refs.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
const WORKTREE_DIFF_MAX_BYTES = 512 * 1024;
import { captured, defined } from '@agent-planner/test-support/values.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-code-link-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const root = path.join(tmp, 'root');
for (const dir of ['pending', 'pickup', 'done']) mkdirSync(path.join(root, dir), { recursive: true });

const repo = path.join(tmp, 'repo');
mkdirSync(repo, { recursive: true });
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (...args: string[]) => {
	const run = spawnSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: gitEnv });
	assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
	return run.stdout.trim();
};
const commitFile = (name: string, content: string) => {
	writeFileSync(path.join(repo, name), content);
	git('add', name);
	git('commit', '-qm', `change ${name}`);
	return git('rev-parse', 'HEAD');
};
git('init', '-q');
const first = commitFile('a.ts', 'export const a = 1;\n');
const second = commitFile('b.ts', 'export const b = 1;\n');

const run = (session: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'pending.ts'), ...args], { encoding: 'utf8', env: { ...process.env, DASHBOARD_ROOT: root, DASHBOARD_REPO_ROOT: repo, CLAUDE_CODE_SESSION_ID: session } });
const store = () => createPendingStore({ root, dbPath: '', useDb: false });
const add = (session: string, ...extra: string[]) => run(session, 'add', 'review', 'Code review', '--body', 'see the commits', '--trace', 'new', '--root', ...extra);
const idOf = (stdout: string) => captured(/added (\S+)/, stdout);

describe('pending.ts add review --commits', () => {
	test('a list of commits is stored as full shas', () => {
		const added = add('s1', '--commits', `${first.slice(0, 8)},${second}`);
		assert.equal(added.status, 0, added.stderr);
		assert.equal(defined(store().readItem(idOf(added.stdout)), 'item').commits, `${first},${second}`);
	});

	test('a range is stored as <full>..<full>', () => {
		const added = add('s1', '--commits', `${first.slice(0, 7)}..${second.slice(0, 7)}`);
		assert.equal(added.status, 0, added.stderr);
		assert.equal(defined(store().readItem(idOf(added.stdout)), 'item').commits, `${first}..${second}`);
	});

	test('a missing commit, a bad sha and an option-shaped argument are refused and nothing is added', () => {
		const before = store().scanWithArchive().length;
		for (const bad of ['deadbeefdeadbeef', 'HEAD', '--output=x', `${first}...${second}`, `${first}..`, `${first}..${second}..${first}`, `${first}, ${second}`, '']) {
			const added = add('s1', '--commits', bad);
			assert.equal(added.status === 0, false, `"${bad}" should be refused`);
			assert.match(added.stderr, /--commits/);
		}
		assert.equal(store().scanWithArchive().length, before);
	});

	test('a question takes no code link', () => {
		const added = run('s1', 'add', 'question', 'Which?', '--body', 'x', '--trace', 'new', '--root', '--commits', first);
		assert.equal(added.status, 2);
		assert.match(added.stderr, /go with a review/);
	});
});

describe('pending.ts add review --worktree', () => {
	test('the uncommitted diff is saved into the item folder and the time is stored', () => {
		writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n');
		try {
			const added = add('s2', '--worktree');
			assert.equal(added.status, 0, added.stderr);
			const id = idOf(added.stdout);
			assert.match(defined(store().readItem(id), 'item').worktree, /^\d{4}-\d\d-\d\dT/);
			const saved = readFileSync(path.join(root, 'attachments', id, 'worktree.diff'), 'utf8');
			assert.match(saved, /^diff --git a\/a\.ts b\/a\.ts/);
			assert.match(saved, /\+export const a = 2;/);
		} finally {
			git('checkout', '--', 'a.ts');
		}
	});

	test('nothing to save is refused', () => {
		const added = add('s2', '--worktree');
		assert.equal(added.status, 1);
		assert.match(added.stderr, /no uncommitted changes/);
	});

	test('a diff over the cap is refused, nothing is added', () => {
		const before = store().scanWithArchive().length;
		writeFileSync(path.join(repo, 'a.ts'), `${'export const long = "x".repeat(50);\n'.repeat(Math.ceil(WORKTREE_DIFF_MAX_BYTES / 30))}`);
		try {
			const added = add('s2', '--worktree');
			assert.equal(added.status, 1);
			assert.match(added.stderr, /over the 512 KB cap/);
			assert.equal(store().scanWithArchive().length, before);
		} finally {
			git('checkout', '--', 'a.ts');
		}
	});
});

describe('pending.ts edit --commits / --worktree', () => {
	test('either flag alone is an edit: same id, an edited mark, the old body kept', () => {
		const id = idOf(add('s3').stdout);
		const edited = run('s3', 'edit', id, '--commits', second, '--trace', 'new');
		assert.equal(edited.status, 0, edited.stderr);
		assert.match(edited.stdout, /changed: commits/);
		const item = defined(store().readItem(id), 'item');
		assert.equal(item.commits, second);
		assert.equal(item.body, 'see the commits');
		assert.notEqual(item.edited, '');

		writeFileSync(path.join(repo, 'a.ts'), 'export const a = 3;\n');
		try {
			const again = run('s3', 'edit', id, '--worktree', '--trace', 'new');
			assert.equal(again.status, 0, again.stderr);
			assert.match(again.stdout, /changed: worktree diff/);
			assert.equal(defined(store().readItem(id), 'item').commits, second, 'the commits stay');
			assert.equal(existsSync(path.join(root, 'attachments', id, 'worktree.diff')), true);
		} finally {
			git('checkout', '--', 'a.ts');
		}
	});

	test('a bad sha changes nothing; another session cannot edit', () => {
		const id = idOf(add('s3', '--commits', first).stdout);
		assert.equal(run('s3', 'edit', id, '--commits', 'zzzzzzz', '--trace', 'new').status, 2);
		assert.equal(defined(store().readItem(id), 'item').commits, first);
		const other = run('someone-else', 'edit', id, '--commits', second, '--trace', 'new');
		assert.equal(other.status, 1);
		assert.equal(defined(store().readItem(id), 'item').commits, first);
	});

	test('edit with nothing to change still prints the usage', () => {
		const id = idOf(add('s3').stdout);
		const edited = run('s3', 'edit', id, '--trace', 'new');
		assert.equal(edited.status, 2);
		assert.match(edited.stderr, /--commits/);
	});
});
