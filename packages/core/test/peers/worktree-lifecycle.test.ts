// The worktree lifecycle's allowlist (packages/core/src/domain/worktree-lifecycle.ts) and its engine (integrations/worktree-sweep.ts) on throwaway git
// repos: what is removed, what is kept and why, what gets a destructive card, and the inputs the check must not trust (a path with a symlink or `..`,
// a branch named like a path, a record that points outside the repo, a worktree whose .git file points elsewhere). An old-shape record must load.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { decideTeardown, ownerStateOf, hasScratch, hiddenEditPaths, parseWorktreeList, uniquePaths, worktreeCard } from '@agent-planner/core/domain/worktree-lifecycle.ts';
import type { TeardownFacts } from '@agent-planner/core/domain/worktree-lifecycle.ts';
import { orcaManages } from '@agent-planner/core/integrations/orca-orchestration.ts';
import { createWorktree, registerWorktree, removeWithGit, teardownWorktrees } from '@agent-planner/core/integrations/worktree-sweep.ts';
import type { TeardownDeps, TeardownOptions } from '@agent-planner/core/integrations/worktree-sweep.ts';
import { readWorktreeRecords, updateWorktreeRecords, worktreeRecordsFile } from '@agent-planner/core/storage/worktree-records.ts';
import type { WorktreeRecord } from '@agent-planner/core/types/worktrees.ts';
import { defined } from '@agent-planner/test-support/values.ts';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-worktree-lifecycle-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => {
	const run = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: gitEnv, encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	return run.stdout.trim();
};
const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};

/** A repo with one commit on main, its data folder and a board of tasks `t1` (open) and `t2` (open). */
function world(label: string) {
	const root = realpathSync(mkdtempSync(path.join(tmp, `${label}-`)));
	const main = path.join(root, 'main');
	const base = path.join(root, 'data');
	mkdirSync(base, { recursive: true });
	write(path.join(main, 'a.txt'), 'a\n');
	git(main, 'init', '-q', '-b', 'main');
	git(main, 'add', '-A');
	git(main, 'commit', '-q', '-m', 'init');
	const open = new Set(['t1', 't2']);
	const cards: { scope: string; title: string; body: string }[] = [];
	const traces: string[] = [];
	const lines: string[] = [];
	const deps: TeardownDeps = {
		base,
		allowed: [main],
		openTasks: () => open,
		fileCard: (card) => {
			cards.push(card);
			return `card-${cards.length}`;
		},
		remove: removeWithGit(),
		trace: (_scope, action, target) => traces.push(`${action} ${target}`),
		log: (line) => lines.push(line),
	};
	/** A worktree on its own branch, registered for `tasks` with a lease unless `lock` is false. */
	const make = (name: string, { tasks = ['t1'], lock = true, parent = null as WorktreeRecord['parentOwner'] } = {}) => {
		const folder = path.join(root, name);
		const made = createWorktree({ base, repo: main, folder, branch: `b-${name}`, scope: 'alpha', tasks, kind: 'subagent', session: 'sess-1', parent, lock, allowed: [main] });
		assert.ok(made.ok, made.ok ? '' : made.message);
		return { folder, record: defined(readWorktreeRecords(base).records.find((record) => record.path === folder), 'its record') };
	};
	const sweep = (options: Partial<TeardownOptions> = {}) => teardownWorktrees(deps, { dryRun: false, ...options });
	return { root, main, base, open, cards, traces, lines, deps, make, sweep };
}

const facts = (over: Partial<TeardownFacts> = {}): TeardownFacts => {
	const record: WorktreeRecord = { path: '/r/w', branch: 'b', repo: '/r', scope: 'alpha', ownerTasks: ['t1'], ownerKind: 'subagent', ownerSession: 's', parentOwner: null, baseCommit: 'a'.repeat(40), via: 'git', lock: null, createdAt: '', lastSeen: '' };
	return { record, repoAllowed: true, listed: { path: '/r/w', head: 'b'.repeat(40), branch: 'b', detached: false, bare: false, locked: false, lockReason: '', prunable: false, main: false }, pathOk: true, linkOk: true, leaseOwn: false, owner: 'terminal', parent: 'unknown', event: null, tipInMain: false, ownCommit: false, commitsOutsideMain: 0, changed: [], ...over };
};

describe('decideTeardown: the allowlist, one refusal at a time', () => {
	test('the one situation that removes', () => {
		assert.equal(decideTeardown(facts()).action, 'remove');
	});

	const kept: [string, Partial<TeardownFacts>, RegExp][] = [
		['a repo the dashboard does not work in', { repoAllowed: false }, /not one this dashboard works in/],
		['a worktree git does not list', { listed: null }, /git does not list it/],
		['the main checkout', { listed: { ...facts().listed!, main: true } }, /main checkout/],
		['a path whose real path differs from git\'s', { pathOk: false }, /real path/],
		['a .git file that points elsewhere', { linkOk: false }, /\.git file/],
		['a detached head', { listed: { ...facts().listed!, branch: null, detached: true } }, /no branch/],
		['another branch than the record names', { listed: { ...facts().listed!, branch: 'other' } }, /record names branch b/],
		['a locked worktree, whatever its owner', { listed: { ...facts().listed!, locked: true, lockReason: 'someone' } }, /locked/],
		['a task still running', { owner: 'active' }, /still running/],
		['a task that cannot be read', { owner: 'unknown' }, /cannot be read/],
		['facts git could not give', { changed: null }, /could not say/],
		['commits git could not count', { commitsOutsideMain: null }, /could not say/],
	];
	for (const [what, over, reason] of kept) {
		test(`keeps ${what}`, () => {
			const decision = decideTeardown(facts(over));
			assert.equal(decision.action, 'keep');
			assert.match(decision.reason, reason);
		});
	}

	test('"merged into main" frees a worktree only when its owner is not active and the branch is known to have held a commit of its own', () => {
		const merged = facts({ owner: 'unknown', tipInMain: true, ownCommit: true });
		assert.equal(decideTeardown(merged).action, 'remove');
		assert.equal(decideTeardown({ ...merged, ownCommit: false }).action, 'keep', 'a fresh branch at main\'s tip has done no work');
		assert.equal(decideTeardown({ ...merged, owner: 'active' }).action, 'keep', 'an active worker whose branch main caught up with is not merged');
	});

	test('a kept merge and a closed peer free a worktree whose own task is still running; a terminal parent only one whose own task is not active', () => {
		assert.equal(decideTeardown(facts({ owner: 'active', event: 'merge-kept' })).action, 'remove');
		assert.equal(decideTeardown(facts({ owner: 'active', event: 'peer-closed' })).action, 'remove');
		assert.equal(decideTeardown(facts({ owner: 'unknown', parent: 'terminal' })).action, 'remove');
		assert.equal(decideTeardown(facts({ owner: 'active', parent: 'terminal' })).action, 'keep', 'the cascade never overrides a live child');
		assert.equal(decideTeardown(facts({ owner: 'unknown', parent: 'active' })).action, 'keep');
	});

	test('a lock is let go of only when it is the record\'s own lease and the owner itself is done', () => {
		const locked = { ...facts().listed!, locked: true, lockReason: 'x [lease aa]' };
		assert.equal(decideTeardown(facts({ leaseOwn: true, listed: locked })).action, 'remove');
		assert.equal(decideTeardown(facts({ leaseOwn: true, listed: locked, owner: 'unknown', parent: 'terminal' })).action, 'keep', 'a terminal parent alone never lets a lease go');
		assert.equal(decideTeardown(facts({ leaseOwn: true, listed: locked, owner: 'unknown', tipInMain: true, ownCommit: true })).action, 'keep');
		assert.equal(decideTeardown(facts({ leaseOwn: true, listed: locked, owner: 'active', event: 'merge-kept' })).action, 'remove');
	});

	test('unique work is a card, never a removal, and a lock still wins over a card', () => {
		const commits = decideTeardown(facts({ commitsOutsideMain: 2 }));
		assert.equal(commits.action, 'card');
		assert.match(commits.reason, /2 commits not in main/);
		const changed = decideTeardown(facts({ changed: ['src/x.ts'] }));
		assert.equal(changed.action, 'card');
		assert.match(changed.reason, /1 changed, untracked or ignored file \(src\/x\.ts\)/);
		assert.equal(decideTeardown(facts({ commitsOutsideMain: 2, listed: { ...facts().listed!, locked: true, lockReason: '' } })).action, 'keep');
	});
});

describe('reading git\'s and the board\'s text', () => {
	test('worktree list -z: the main checkout is first, a lock and its reason, a detached head and a branch', () => {
		const listed = parseWorktreeList('worktree /r\0HEAD aaa\0branch refs/heads/main\0\0worktree /r/w\0HEAD bbb\0branch refs/heads/w\0locked agent-planner: t1\0\0worktree /r/d\0HEAD ccc\0detached\0\0');
		assert.deepEqual(listed.map((entry) => [entry.main, entry.branch, entry.locked, entry.lockReason, entry.detached]), [[true, 'main', false, '', false], [false, 'w', true, 'agent-planner: t1', false], [false, null, false, '', true]]);
	});

	test('only untracked scratch under .temp is left out of what is unique', () => {
		assert.deepEqual(uniquePaths('?? .temp/cache/x\0?? .temp\0'), []);
		assert.deepEqual(uniquePaths('?? .temp/x\0!! .temp/\0 M .temp/tracked.txt\0?? src/new.ts\0'), ['.temp/tracked.txt', 'src/new.ts']);
		assert.deepEqual(uniquePaths('R  new.ts\0old.ts\0'), ['new.ts', 'old.ts']);
		assert.deepEqual(uniquePaths('?? .temporary/x\0'), ['.temporary/x']);
		assert.equal(hasScratch('?? .temp/x\0 M .temp/t\0'), true);
		assert.equal(hasScratch('?? src/n\0 M .temp/t\0'), false);
		assert.equal(hasScratch('!! .temp/\0'), true);
	});

	test('an owner is terminal only when every task is off the open list; no task or no board is unknown', () => {
		assert.equal(ownerStateOf(['t1'], new Set(['t2'])), 'terminal');
		assert.equal(ownerStateOf(['t1', 't2'], new Set(['t2'])), 'active');
		assert.equal(ownerStateOf([], new Set()), 'unknown');
		assert.equal(ownerStateOf(['t1'], null), 'unknown');
		assert.equal(ownerStateOf(['t1'], 'gone'), 'unknown');
	});
});

describe('the record file', () => {
	test('an old shape loads: a bare list, a single ownerTask, missing fields, unknown fields; an entry with no path is skipped', () => {
		const base = mkdtempSync(path.join(tmp, 'old-'));
		write(worktreeRecordsFile(base), JSON.stringify([{ path: '/x/w', branch: 'b', ownerTask: 't1', ownerPlan: 'alpha', extra: true }, { branch: 'no-path' }, { path: 'relative', branch: 'b' }, 7]));
		const { records, skipped } = readWorktreeRecords(base);
		assert.equal(skipped, 3);
		assert.deepEqual(records[0], { path: '/x/w', branch: 'b', repo: '', scope: 'alpha', ownerTasks: ['t1'], ownerKind: 'unknown', ownerSession: '', parentOwner: null, baseCommit: '', via: 'git', lock: null, createdAt: '', lastSeen: '' });
		write(worktreeRecordsFile(base), JSON.stringify({ worktrees: [{ path: '/x/w', branch: 'b', ownerTasks: ['t1'], parentOwner: { id: 'p', task: 't0' }, card: { id: 'q1' } }] }));
		const next = readWorktreeRecords(base).records[0];
		assert.deepEqual(next?.parentOwner, { kind: 'unknown', id: 'p', task: 't0' });
		assert.equal(next?.card?.id, 'q1');
	});

	test('a missing or unreadable file is an empty list, and an update writes the new shape', () => {
		const base = mkdtempSync(path.join(tmp, 'empty-'));
		assert.deepEqual(readWorktreeRecords(base), { records: [], skipped: 0 });
		write(worktreeRecordsFile(base), '{not json');
		assert.deepEqual(readWorktreeRecords(base).records, []);
		updateWorktreeRecords(base, () => [{ path: '/x/w', branch: 'b', repo: '/x', scope: 'alpha', ownerTasks: ['t1'], ownerKind: 'peer', ownerSession: 's', parentOwner: null, baseCommit: '', via: 'git', lock: null, createdAt: 'c', lastSeen: 'c' }]);
		assert.equal(JSON.parse(readFileSync(worktreeRecordsFile(base), 'utf8')).version, 1);
		assert.equal(readWorktreeRecords(base).records.length, 1);
	});
});

describe('the engine on real git repos (the ticket\'s eight cases, then the inputs it must not trust)', () => {
	test('(a) a done task, a clean worktree: removed, the branch kept, a lease released first', async () => {
		const w = world('a');
		const { folder, record } = w.make('wt-a');
		assert.match(record.lock ?? '', /^agent-planner: t1 \[lease [0-9a-f]{32}\]$/);
		assert.match(git(w.main, 'worktree', 'list', '--porcelain'), /locked agent-planner: t1 \[lease [0-9a-f]{32}\]/);
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(existsSync(folder), false);
		assert.match(git(w.main, 'branch', '--list', 'b-wt-a'), /b-wt-a/, 'the branch is never deleted');
		assert.equal(readWorktreeRecords(w.base).records.length, 0);
		assert.ok(w.traces.some((line) => line.startsWith('worktree.remove')));
		assert.ok(w.traces.some((line) => line.startsWith('worktree.unlock')));
	});

	test('(b) only .temp scratch, even untracked and not ignored: removed', async () => {
		const w = world('b');
		const { folder } = w.make('wt-b');
		write(path.join(folder, '.temp', 'cache', 'x.bin'), 'scratch');
		write(path.join(folder, '.temp', 'y.log'), 'scratch');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(existsSync(folder), false);
	});

	test('(c) an untracked source file: a destructive card, nothing deleted, and one card only', async () => {
		const w = world('c');
		const { folder } = w.make('wt-c');
		write(path.join(folder, 'src', 'new.ts'), 'export {};\n');
		w.open.delete('t1');
		const first = await w.sweep();
		assert.equal(first.cards, 1);
		assert.equal(w.cards.length, 1);
		assert.match(defined(w.cards[0], 'the card').body, /src\/new\.ts/);
		assert.ok(existsSync(path.join(folder, 'src', 'new.ts')));
		const again = await w.sweep();
		assert.equal(again.cards, 0, 'it is asked about once');
		assert.equal(w.cards.length, 1);
	});

	test('(d) a nested subagent\'s worktree goes with its parent\'s task when its own task is not active, and never while it is', async () => {
		const w = world('d');
		const { folder } = w.make('wt-d', { tasks: [], lock: false, parent: { kind: 'subagent', id: 'parent-1', task: 't1' } });
		const live = w.make('wt-d2', { tasks: ['t2'], lock: false, parent: { kind: 'subagent', id: 'parent-1', task: 't1' } });
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(existsSync(folder), false);
		assert.ok(existsSync(live.folder), 'its own task t2 still runs');
	});

	test('(e) held by a running worker: locked, kept, even when its task is done and its branch merged', async () => {
		const w = world('e');
		const { folder } = w.make('wt-e', { lock: false });
		git(w.main, 'worktree', 'lock', '--reason', 'orca worker is running', folder);
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 0);
		assert.match(w.lines.join('\n'), /it is locked \(orca worker is running\)/);
		assert.ok(existsSync(folder));
		assert.match(git(w.main, 'worktree', 'list', '--porcelain'), /locked orca worker is running/, 'a lock that is not the dashboard\'s own is never released');
	});

	test('(e) its own lease on a task that is still running holds it too', async () => {
		const w = world('e2');
		const { folder } = w.make('wt-e2');
		const report = await w.sweep();
		assert.equal(report.removed, 0);
		assert.match(w.lines.join('\n'), /still running/);
		assert.ok(existsSync(folder));
		assert.match(git(w.main, 'worktree', 'list', '--porcelain'), /locked agent-planner/, 'the lease stays on');
	});

	test('(f) the owner session is gone but the task still runs: kept; removed once the task is done', async () => {
		const w = world('f');
		const { folder } = w.make('wt-f', { lock: false });
		const first = await w.sweep();
		assert.equal(first.removed, 0);
		assert.match(w.lines.join('\n'), /task is still running/);
		assert.ok(existsSync(folder));
		w.open.delete('t1');
		const second = await w.sweep();
		assert.equal(second.removed, 1);
		assert.equal(existsSync(folder), false);
	});

	test('(g) a cancelled (removed) task with commits not in main: a card, the commits stay', async () => {
		const w = world('g');
		const { folder } = w.make('wt-g');
		write(path.join(folder, 'work.ts'), 'export {};\n');
		git(folder, 'add', '-A');
		git(folder, 'commit', '-q', '-m', 'work');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.cards, 1, w.lines.join('\n'));
		assert.match(defined(w.cards[0], 'the card').body, /1 commit not in main/);
		assert.ok(existsSync(folder));
		assert.match(git(w.main, 'log', '--oneline', 'b-wt-g'), /work/);
	});

	test('(h) the sweep run twice: the second run changes nothing', async () => {
		const w = world('h');
		const gone = w.make('wt-h1');
		const unique = w.make('wt-h2');
		const running = w.make('wt-h3', { tasks: ['t2'] });
		write(path.join(unique.folder, 'u.ts'), 'x\n');
		w.open.delete('t1');
		await w.sweep();
		const records = readFileSync(worktreeRecordsFile(w.base), 'utf8');
		const listing = git(w.main, 'worktree', 'list', '--porcelain');
		const cards = w.cards.length;
		const second = await w.sweep();
		assert.equal(second.removed + second.cards + second.dropped, 0);
		assert.equal(readFileSync(worktreeRecordsFile(w.base), 'utf8'), records);
		assert.equal(git(w.main, 'worktree', 'list', '--porcelain'), listing);
		assert.equal(w.cards.length, cards);
		assert.equal(existsSync(gone.folder), false);
		assert.ok(existsSync(unique.folder) && existsSync(running.folder));
	});

	test('a dry run does everything but change: no removal, no unlock, no card, no record write', async () => {
		const w = world('dry');
		const { folder } = w.make('wt-dry');
		write(path.join(w.root, 'wt-dry', 'u.ts'), 'x\n');
		const other = w.make('wt-dry2');
		w.open.delete('t1');
		const records = readFileSync(worktreeRecordsFile(w.base), 'utf8');
		const report = await w.sweep({ dryRun: true });
		assert.equal(readFileSync(worktreeRecordsFile(w.base), 'utf8'), records);
		assert.equal(w.cards.length, 0);
		assert.ok(existsSync(folder) && existsSync(other.folder));
		assert.equal(w.traces.length, 0);
		assert.ok(report.entries.length >= 1);
	});

	test('a kept merge frees a worktree whose own task still runs; a tracked change under .temp is not scratch', async () => {
		const w = world('merge');
		const { folder } = w.make('wt-merge', { lock: false });
		const merged = await w.sweep({ event: () => 'merge-kept' });
		assert.equal(merged.removed, 1, w.lines.join('\n'));
		assert.equal(existsSync(folder), false);
		const t = world('tracked');
		const kept = t.make('wt-t', { lock: false });
		write(path.join(kept.folder, '.temp', 'notes.md'), 'one\n');
		git(kept.folder, 'add', '-f', '.temp/notes.md');
		git(kept.folder, 'commit', '-q', '-m', 'notes');
		write(path.join(kept.folder, '.temp', 'notes.md'), 'two\n');
		t.open.delete('t1');
		assert.equal((await t.sweep()).cards, 1);
	});

	test('a record whose folder is gone is dropped from the record alone', async () => {
		const w = world('gone');
		const { folder } = w.make('wt-gone', { lock: false });
		rmSync(folder, { recursive: true, force: true });
		const report = await w.sweep();
		assert.equal(report.dropped, 1);
		assert.equal(readWorktreeRecords(w.base).records.length, 0);
		assert.match(git(w.main, 'worktree', 'list', '--porcelain'), /wt-gone/, 'git was not pruned');
	});

	describe('a project with a home repo and a member repo', () => {
		/** `world` is the home repo; `member` is a second repo of the same project, with a worktree git made in it. */
		function twoRepos(label: string) {
			const w = world(label);
			const member = path.join(w.root, 'member');
			write(path.join(member, 'b.txt'), 'b\n');
			git(member, 'init', '-q', '-b', 'main');
			git(member, 'add', '-A');
			git(member, 'commit', '-q', '-m', 'init');
			const folder = path.join(w.root, 'wt-member');
			git(member, 'worktree', 'add', '-q', '-b', 'b-member', folder);
			const input = { base: w.base, scope: 'alpha', tasks: ['t1'], kind: 'subagent', session: 'sess-1', lock: true, allowed: [w.main, member] };
			return { ...w, member, folder, input };
		}

		test('register records the member repo whether the command ran in the home repo or in the member repo, and the sweep removes it once merged', async () => {
			for (const from of ['home', 'member'] as const) {
				const w = twoRepos(`two-${from}`);
				const registered = registerWorktree({ ...w.input, repo: from === 'home' ? w.main : w.member, folder: w.folder });
				assert.ok(registered.ok, registered.ok ? '' : registered.message);
				assert.equal(registered.record.repo, w.member);
				assert.equal(readWorktreeRecords(w.base).records[0]?.repo, w.member);
				// Clean, and its branch has a commit of its own that main of the member repo has taken.
				write(path.join(w.folder, 'c.txt'), 'c\n');
				git(w.folder, 'add', '-A');
				git(w.folder, 'commit', '-q', '-m', 'work');
				git(w.member, 'merge', '-q', '--ff-only', 'b-member');
				w.open.clear();
				const report = await teardownWorktrees({ ...w.deps, allowed: [w.main, w.member] }, { dryRun: false });
				assert.equal(report.removed, 1, w.lines.join('\n'));
				assert.equal(existsSync(w.folder), false);
				assert.equal(readWorktreeRecords(w.base).records.length, 0);
				assert.match(git(w.member, 'branch', '--list', 'b-member'), /b-member/);
			}
		});

		test('a member worktree whose commits are not in the member repo\'s main is kept, even when the home repo\'s main has the same commit text', async () => {
			const w = twoRepos('two-unmerged');
			assert.ok(registerWorktree({ ...w.input, repo: w.main, folder: w.folder }).ok);
			write(path.join(w.folder, 'c.txt'), 'c\n');
			git(w.folder, 'add', '-A');
			git(w.folder, 'commit', '-q', '-m', 'work');
			w.open.clear();
			const report = await teardownWorktrees({ ...w.deps, allowed: [w.main, w.member] }, { dryRun: false });
			assert.equal(report.removed, 0);
			assert.equal(existsSync(w.folder), true);
		});

		test('a worktree of a repo outside the dashboard is refused with the repos it does work in named, and --repo-dir naming another repo is refused', () => {
			const w = twoRepos('two-outside');
			const outsider = registerWorktree({ ...w.input, repo: w.main, folder: w.folder, allowed: [w.main] });
			assert.equal(outsider.ok, false);
			if (!outsider.ok) assert.ok(outsider.message.includes(w.member) && outsider.message.includes(w.main), outsider.message);
			assert.equal(readWorktreeRecords(w.base).records.length, 0);
			const mismatch = registerWorktree({ ...w.input, repo: w.main, repoExplicit: true, folder: w.folder });
			assert.equal(mismatch.ok, false);
			assert.equal(registerWorktree({ ...w.input, repo: w.member, repoExplicit: true, folder: w.folder }).ok, true);
		});

		test('the main checkout of the member repo is still refused', () => {
			const w = twoRepos('two-main');
			assert.equal(registerWorktree({ ...w.input, repo: w.main, folder: w.member }).ok, false);
		});
	});

	describe('inputs the check must not trust', () => {
		test('the main checkout is never removed, even when a record names it', async () => {
			const w = world('main');
			w.make('wt-x');
			updateWorktreeRecords(w.base, (records) => [...records, { ...defined(records[0], 'a record'), path: w.main, branch: 'main' }]);
			w.open.delete('t1');
			await w.sweep();
			assert.ok(existsSync(path.join(w.main, 'a.txt')));
			assert.match(w.lines.join('\n'), /main checkout/);
		});

		test('a path with .. or a symlink into a worktree is the same real path git lists, and a symlink out of the repo is not listed', async () => {
			const w = world('paths');
			const { folder } = w.make('wt-p');
			const outside = path.join(w.root, 'outside');
			write(path.join(outside, 'keep.txt'), 'precious\n');
			updateWorktreeRecords(w.base, (records) => [...records, { ...defined(records[0], 'a record'), path: path.join(w.root, 'wt-p', '..', 'outside'), branch: 'b-wt-p' }]);
			updateWorktreeRecords(w.base, (records) => [...records, { ...defined(records[0], 'a record'), path: (() => { const link = path.join(w.root, 'link'); symlinkSync(outside, link); return link; })(), branch: 'b-wt-p' }]);
			w.open.delete('t1');
			await w.sweep();
			assert.ok(existsSync(path.join(outside, 'keep.txt')), 'a folder git does not list is never touched');
			assert.equal(existsSync(folder), false, 'the genuine record was removed');
			assert.match(w.lines.join('\n'), /git does not list it/);
		});

		test('a record that names a repo the dashboard does not work in is kept untouched', async () => {
			const w = world('repo');
			const { folder } = w.make('wt-r');
			const stranger = world('stranger');
			w.open.delete('t1');
			const report = await teardownWorktrees({ ...w.deps, allowed: [stranger.main] }, { dryRun: false });
			assert.equal(report.removed, 0);
			assert.ok(existsSync(folder));
			assert.match(w.lines.join('\n'), /not one this dashboard works in/);
		});

		test('a record that points at another repo\'s worktree: git lists it in its own repo only', async () => {
			const w = world('cross');
			const other = world('cross-other');
			const theirs = other.make('wt-theirs', { lock: false });
			updateWorktreeRecords(w.base, () => [{ ...defined(readWorktreeRecords(other.base).records[0], 'their record'), repo: w.main }]);
			w.open.delete('t1');
			other.open.delete('t1');
			await w.sweep();
			assert.ok(existsSync(theirs.folder));
			assert.match(w.lines.join('\n'), /git does not list it/);
		});

		test('a worktree whose .git file points somewhere else is kept', async () => {
			const w = world('link');
			const { folder } = w.make('wt-l', { lock: false });
			const decoy = path.join(w.root, 'decoy-gitdir');
			mkdirSync(decoy, { recursive: true });
			writeFileSync(path.join(folder, '.git'), `gitdir: ${decoy}\n`);
			w.open.delete('t1');
			const report = await w.sweep();
			assert.equal(report.removed, 0);
			assert.ok(existsSync(folder));
			assert.match(w.lines.join('\n'), /\.git file does not point into the recorded repo/);
		});

		test('a branch named like a path is only compared with git\'s text, and register and create refuse an option or a walk as a branch', () => {
			const w = world('branch');
			const folder = path.join(w.root, 'wt-b');
			for (const branch of ['--delete', '-b', 'a/../../x', 'a b', 'x..y', '']) {
				const made = createWorktree({ base: w.base, repo: w.main, folder, branch, scope: 'alpha', tasks: ['t1'], kind: 'subagent', session: 's', lock: false, allowed: [w.main] });
				assert.equal(made.ok, false, `branch ${JSON.stringify(branch)}`);
			}
			assert.equal(existsSync(folder), false);
			// A real branch with slashes is fine; its folder is whatever git lists.
			const slashed = createWorktree({ base: w.base, repo: w.main, folder: path.join(w.root, 'wt-slash'), branch: 'feature/sub/x', scope: 'alpha', tasks: ['t1'], kind: 'subagent', session: 's', lock: false, allowed: [w.main] });
			assert.ok(slashed.ok);
		});

		test('register refuses the main checkout, a folder git does not list, a repo outside the dashboard and a relative path', () => {
			const w = world('register');
			const input = { base: w.base, repo: w.main, scope: 'alpha', tasks: ['t1'], kind: 'subagent', session: 'sess-1', lock: false, allowed: [w.main] };
			assert.equal(registerWorktree({ ...input, folder: w.main }).ok, false);
			assert.equal(registerWorktree({ ...input, folder: w.root }).ok, false);
			assert.equal(registerWorktree({ ...input, folder: 'relative/path' }).ok, false);
			const { folder } = w.make('wt-reg', { lock: false });
			assert.equal(registerWorktree({ ...input, folder, allowed: [] }).ok, false);
			assert.equal(registerWorktree({ ...input, folder: path.join(folder, '..', 'wt-reg') }).ok, true, 'the same real path registers again, updating its record');
			assert.equal(readWorktreeRecords(w.base).records.length, 1);
		});

		test('nothing is ever forced: a worktree git will not remove is kept with the reason', async () => {
			const w = world('force');
			const { folder } = w.make('wt-f', { lock: false });
			w.open.delete('t1');
			const report = await teardownWorktrees({ ...w.deps, remove: async () => ({ ok: false, message: 'contains modified or untracked files' }) }, { dryRun: false });
			assert.equal(report.removed, 0);
			assert.ok(existsSync(folder));
			assert.match(w.lines.join('\n'), /the removal did not complete \(contains modified or untracked files\)/);
		});
	});
});

// imp-54 and imp-58: a merged worktree is removed forcibly only when what is left is setup output or ignored .temp scratch; any other leftover files a card.
describe('imp-58: merged with only ignored leftovers', () => {
	function ignoringWorld(label: string) {
		const w = world(label);
		write(path.join(w.main, '.gitignore'), '.env\nbuild/\ncache.db\n.temp/\nnode_modules/\n');
		git(w.main, 'add', '-A');
		git(w.main, 'commit', '-q', '-m', 'ignore');
		return w;
	}
	const assertSaysSaveFirst = (w: ReturnType<typeof world>): void => {
		const { body } = defined(w.cards[0], 'the card');
		assert.match(body, /\*\*Save the work first \(recommended\):\*\* commit it on/);
		assert.match(body, /## Recommendation\n\nSave the work first:/);
	};

	test('merged, ignored build output and a local database that setup did not write: a card, the files survive', async () => {
		const w = ignoringWorld('i1');
		const made = w.make('wt-i1', { lock: true });
		write(path.join(made.folder, 'work.ts'), 'x\n');
		git(made.folder, 'add', 'work.ts');
		git(made.folder, 'commit', '-q', '-m', 'work');
		w.open.delete('t1');
		await w.sweep();
		git(w.main, 'merge', '-q', '--no-ff', 'b-wt-i1', '-m', 'merge');
		write(path.join(made.folder, 'build', 'out.js'), 'built\n');
		write(path.join(made.folder, 'cache.db'), 'db\n');
		const report = await w.sweep();
		assert.equal(report.removed, 0, w.lines.join('\n'));
		assert.ok(existsSync(path.join(made.folder, 'cache.db')));
		assert.ok(existsSync(path.join(made.folder, 'build', 'out.js')));
		assert.equal(w.cards.length, 1, 'the one card of the unmerged look; the merged look files no second');
	});

	test('merged, only setup output (node_modules, a linked .env) and ignored .temp scratch: removed, no card', async () => {
		const w = ignoringWorld('i1b');
		write(path.join(w.main, '.env'), 'SECRET=main\n');
		const made = w.make('wt-i1b', { lock: false });
		write(path.join(made.folder, 'work.ts'), 'x\n');
		git(made.folder, 'add', 'work.ts');
		git(made.folder, 'commit', '-q', '-m', 'work');
		w.open.delete('t1');
		updateWorktreeRecords(w.base, (records) => records.map((record) => ({ ...record, ownCommit: true })));
		git(w.main, 'merge', '-q', '--no-ff', 'b-wt-i1b', '-m', 'merge');
		write(path.join(made.folder, 'apps', 'x', 'node_modules', 'p', 'index.js'), 'dep\n');
		symlinkSync(path.join(w.main, '.env'), path.join(made.folder, '.env'));
		write(path.join(made.folder, 'apps', 'x', '.temp', 'cache.bin'), 'x\n');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(report.cards, 0);
		assert.equal(existsSync(made.folder), false);
		assert.equal(readFileSync(path.join(w.main, '.env'), 'utf8'), 'SECRET=main\n');
	});

	test('merged, a real ignored .env (not the setup link, whatever its content): a card, the file survives', async () => {
		const w = ignoringWorld('i1c');
		write(path.join(w.main, '.env'), 'SECRET=main\n');
		const made = w.make('wt-i1c', { lock: false });
		write(path.join(made.folder, '.env'), 'SECRET=main\n');
		const report = await w.sweep({ event: () => 'merge-kept' });
		assert.equal(report.removed, 0, w.lines.join('\n'));
		assert.equal(report.cards, 1);
		assert.equal(readFileSync(path.join(made.folder, '.env'), 'utf8'), 'SECRET=main\n');
		const { body } = defined(w.cards[0], 'the card');
		assert.match(body, /\*\*Compare the files first \(recommended\):\*\*/);
		assert.match(body, /## Recommendation\n\nCompare the files first:/);
		assert.doesNotMatch(body, /commit it on|Save the work first/);
	});

	test('an unmerged commit with ignored files: a card, nothing deleted', async () => {
		const w = ignoringWorld('i2');
		const made = w.make('wt-i2', { lock: false });
		write(path.join(made.folder, 'work.ts'), 'x\n');
		git(made.folder, 'add', 'work.ts');
		git(made.folder, 'commit', '-q', '-m', 'work');
		write(path.join(made.folder, 'cache.db'), 'db\n');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.cards, 1, w.lines.join('\n'));
		assert.ok(existsSync(path.join(made.folder, 'cache.db')));
		assertSaysSaveFirst(w);
	});

	test('merged, ignored files and a tracked edit: a card, the edit survives', async () => {
		const w = ignoringWorld('i4');
		const made = w.make('wt-i4', { lock: false });
		write(path.join(made.folder, 'work.ts'), 'x\n');
		git(made.folder, 'add', 'work.ts');
		git(made.folder, 'commit', '-q', '-m', 'work');
		w.open.delete('t1');
		updateWorktreeRecords(w.base, (records) => records.map((record) => ({ ...record, ownCommit: true })));
		git(w.main, 'merge', '-q', '--no-ff', 'b-wt-i4', '-m', 'merge');
		write(path.join(made.folder, 'cache.db'), 'db\n');
		write(path.join(made.folder, 'work.ts'), 'edited\n');
		const report = await w.sweep();
		assert.equal(report.cards, 1, w.lines.join('\n'));
		assert.equal(readFileSync(path.join(made.folder, 'work.ts'), 'utf8'), 'edited\n');
		assertSaysSaveFirst(w);
	});

	test('merged, ignored files and an untracked file that is not ignored: a card', async () => {
		const w = ignoringWorld('i5');
		const made = w.make('wt-i5', { lock: false });
		write(path.join(made.folder, 'work.ts'), 'x\n');
		git(made.folder, 'add', 'work.ts');
		git(made.folder, 'commit', '-q', '-m', 'work');
		w.open.delete('t1');
		updateWorktreeRecords(w.base, (records) => records.map((record) => ({ ...record, ownCommit: true })));
		git(w.main, 'merge', '-q', '--no-ff', 'b-wt-i5', '-m', 'merge');
		write(path.join(made.folder, 'cache.db'), 'db\n');
		write(path.join(made.folder, 'notes.txt'), 'mine\n');
		const report = await w.sweep();
		assert.equal(report.cards, 1, w.lines.join('\n'));
		assert.ok(existsSync(path.join(made.folder, 'notes.txt')));
		assertSaysSaveFirst(w);
	});

	test('a branch that never had a commit of its own does not count as merged: its ignored files still get a card', async () => {
		const w = ignoringWorld('i6');
		const made = w.make('wt-i6', { lock: false });
		write(path.join(made.folder, 'cache.db'), 'db\n');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.cards, 1, w.lines.join('\n'));
	});

	test('a kept merge with only an ignored local database: a card', async () => {
		const w = ignoringWorld('i7');
		const made = w.make('wt-i7', { lock: false });
		write(path.join(made.folder, 'cache.db'), 'db\n');
		const report = await w.sweep({ event: () => 'merge-kept' });
		assert.equal(report.removed, 0, w.lines.join('\n'));
		assert.equal(report.cards, 1);
		assert.ok(existsSync(path.join(made.folder, 'cache.db')));
	});

	test('a git repository inside an ignored folder is work: a card', async () => {
		const w = ignoringWorld('i8');
		const made = w.make('wt-i8', { lock: false });
		write(path.join(made.folder, 'build', 'x.txt'), 'x\n');
		git(path.join(made.folder, 'build'), 'init', '-q');
		const report = await w.sweep({ event: () => 'merge-kept' });
		assert.equal(report.cards, 1, w.lines.join('\n'));
		assert.ok(existsSync(made.folder));
	});

	test('a nested apps/<app>/.temp/ that git does not ignore is work: a card, the file survives', async () => {
		const w = world('n1');
		const made = w.make('wt-n1', { lock: false });
		write(path.join(made.folder, 'apps', 'art-forge', '.temp', 'notes.md'), 'mine\n');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 0, w.lines.join('\n'));
		assert.equal(report.cards, 1);
		assert.ok(existsSync(path.join(made.folder, 'apps', 'art-forge', '.temp', 'notes.md')));
	});

	test('a nested apps/<app>/.temp/ that is ignored is scratch, not work: removed', async () => {
		const w = world('n2');
		write(path.join(w.main, '.gitignore'), '.temp/\n');
		git(w.main, 'add', '-A');
		git(w.main, 'commit', '-q', '-m', 'ignore');
		const made = w.make('wt-n2', { lock: false });
		write(path.join(made.folder, 'apps', 'art-forge', '.temp', 'cache.bin'), 'x\n');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(report.cards, 0);
		assert.equal(existsSync(made.folder), false);
	});

	test('uniquePaths: a nested .temp is scratch only when ignored; an untracked one and a neighbour are work', () => {
		assert.deepEqual(uniquePaths('?? apps/art-forge/.temp/a.md\0!! apps/art-forge/.temp/\0?? apps/art-forge/src.ts\0'), ['apps/art-forge/.temp/a.md', 'apps/art-forge/src.ts']);
		assert.deepEqual(uniquePaths('?? .temp/a.md\0!! cache.db\0'), ['cache.db (ignored by git)']);
	});

	test('decideTeardown: an ignored path that is not setup output or .temp scratch is never discarded', () => {
		const base = { event: 'merge-kept' as const, tipInMain: true, changed: ['cache.db (ignored by git)'] };
		assert.equal(decideTeardown(facts(base)).action, 'card');
		assert.equal(decideTeardown(facts({ ...base, changed: [] })).action, 'remove');
	});
});

// The security review's attacks (a throwaway repo each). Every test here failed on the first version of the lifecycle (632b0552).
describe('regression: the review\'s attacks on the first version', () => {
	/** A world whose main checkout ignores `.env`, `node_modules/` and `build/`. */
	function ignoringWorld(label: string) {
		const w = world(label);
		write(path.join(w.main, '.gitignore'), '.env\nnode_modules/\nbuild/\n');
		git(w.main, 'add', '-A');
		git(w.main, 'commit', '-q', '-m', 'ignore');
		return w;
	}
	const lockLine = (w: { main: string }) => git(w.main, 'worktree', 'list', '--porcelain');

	test('1. ignored files are work: a real .env, a local database and build output get a card, nothing is deleted', async () => {
		const w = ignoringWorld('r1');
		const { folder } = w.make('wt-r1');
		write(path.join(folder, '.env'), 'SECRET=precious\n');
		write(path.join(folder, 'build', 'out.js'), 'built\n');
		write(path.join(folder, 'node_modules', 'x', 'index.js'), 'dependency\n');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 0, w.lines.join('\n'));
		assert.equal(report.cards, 1);
		assert.match(defined(w.cards[0], 'the card').body, /\.env \(ignored by git\)/);
		assert.equal(readFileSync(path.join(folder, '.env'), 'utf8'), 'SECRET=precious\n');
		assert.ok(existsSync(path.join(folder, 'build', 'out.js')));
	});

	test('1. what the setup itself made is not work: node_modules, a linked .env and .claude/settings.local.json, build output of this repo, .temp', async () => {
		const w = ignoringWorld('r1b');
		write(path.join(w.main, '.claude', 'settings.local.json'), '{}');
		const { folder } = w.make('wt-r1b');
		write(path.join(folder, 'node_modules', 'x', 'index.js'), 'dependency\n');
		write(path.join(w.main, '.env'), 'SECRET=main\n');
		symlinkSync(path.join(w.main, '.env'), path.join(folder, '.env'));
		mkdirSync(path.join(folder, '.claude'), { recursive: true });
		symlinkSync(path.join(w.main, '.claude', 'settings.local.json'), path.join(folder, '.claude', 'settings.local.json'));
		write(path.join(folder, '.temp', 'n.md'), 'scratch\n');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(existsSync(folder), false);
		assert.equal(readFileSync(path.join(w.main, '.env'), 'utf8'), 'SECRET=main\n', 'a link\'s target is never touched');
	});

	test('1. an edit hidden from status by skip-worktree or assume-unchanged is work', async () => {
		for (const flag of ['--skip-worktree', '--assume-unchanged']) {
			const w = world(`r2${flag.slice(2, 6)}`);
			const { folder } = w.make('wt-r2');
			git(folder, 'update-index', flag, 'a.txt');
			write(path.join(folder, 'a.txt'), 'my local edit\n');
			w.open.delete('t1');
			const report = await w.sweep();
			assert.equal(report.removed, 0, `${flag}: ${w.lines.join('\n')}`);
			assert.equal(report.cards, 1, flag);
			assert.equal(readFileSync(path.join(folder, 'a.txt'), 'utf8'), 'my local edit\n');
			assert.deepEqual(hiddenEditPaths('S a.txt\0H b.txt\0h c.txt\0').map((entry) => entry.split(' ')[0]), ['a.txt', 'c.txt']);
		}
	});

	test('2. a terminal parent does not override a live child, and its lease is not released', async () => {
		const w = ignoringWorld('r4');
		const { folder, record } = w.make('wt-r4', { tasks: ['t2'], parent: { kind: 'peer', id: 'x', task: 't1' } });
		write(path.join(folder, '.env'), 'precious\n');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed + report.cards, 0, w.lines.join('\n'));
		assert.ok(existsSync(path.join(folder, '.env')));
		assert.match(lockLine(w), new RegExp(`locked ${record.lock?.replace(/[[\]]/g, '\\$&')}`), 'the lease is still on');
	});

	test('3. an active worker whose branch main caught up with (merged or rebased) is not "merged"', async () => {
		const w = world('r5');
		const { folder } = w.make('wt-r5', { lock: false });
		write(path.join(w.main, 'g.txt'), '2\n');
		git(w.main, 'add', '-A');
		git(w.main, 'commit', '-q', '-m', 'main moves');
		git(folder, 'merge', '-q', '--ff-only', 'main');
		write(path.join(folder, 'wip.ts'), 'in progress\n');
		const report = await w.sweep();
		assert.equal(report.removed + report.cards, 0, w.lines.join('\n'));
		assert.ok(existsSync(path.join(folder, 'wip.ts')));
	});

	test('3. a forged record (an invented baseCommit, an owner that is active) frees nothing', async () => {
		const w = world('r3');
		const { folder, record } = w.make('wt-r3', { lock: false });
		updateWorktreeRecords(w.base, (records) => records.map((entry) => ({ ...entry, baseCommit: 'a'.repeat(40), ownCommit: true, token: undefined, lock: null })));
		write(path.join(folder, '.env'), 'precious\n');
		const report = await w.sweep();
		assert.equal(report.removed + report.cards, 0, w.lines.join('\n'));
		assert.ok(existsSync(path.join(folder, '.env')));
		assert.equal(record.ownerTasks[0], 't1');
	});

	test('3. a branch known to have held its own commit, then merged, and whose owner is not active, is merged; a branch never seen with one is not', async () => {
		const w = world('r6');
		const { folder } = w.make('wt-r6', { tasks: [], lock: false });
		const fresh = w.make('wt-r6b', { tasks: [], lock: false });
		await w.sweep();
		assert.ok(existsSync(folder) && existsSync(fresh.folder), 'no task, no commit: nothing says it is done');
		write(path.join(folder, 'work.ts'), 'x\n');
		git(folder, 'add', '-A');
		git(folder, 'commit', '-q', '-m', 'work');
		await w.sweep();
		assert.equal(readWorktreeRecords(w.base).records.find((entry) => entry.path === folder)?.ownCommit, true, 'seen once, remembered');
		git(w.main, 'merge', '-q', '--no-ff', 'b-wt-r6', '-m', 'merge');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(existsSync(folder), false);
		assert.ok(existsSync(fresh.folder), 'the branch that never had a commit of its own stays');
	});

	test('4. a lock that only has the same words as the record is the user\'s, and is never released', async () => {
		const w = world('r7');
		const { folder } = w.make('wt-r7', { lock: false });
		git(w.main, 'worktree', 'lock', '--reason', 'agent-planner: t1', folder);
		updateWorktreeRecords(w.base, (records) => records.map((entry) => ({ ...entry, lock: 'agent-planner: t1' })));
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 0, w.lines.join('\n'));
		assert.match(lockLine(w), /locked agent-planner: t1$/);
		assert.ok(existsSync(folder));
	});

	test('4. register does not take over a worktree recorded for another session, and the token is random per record', () => {
		const w = world('r8');
		const first = w.make('wt-r8');
		const other = w.make('wt-r8b');
		const input = { base: w.base, repo: w.main, scope: 'alpha', tasks: ['t9'], kind: 'peer', lock: false, allowed: [w.main] };
		const stolen = registerWorktree({ ...input, folder: first.folder, session: 'someone-else' });
		assert.equal(stolen.ok, false);
		assert.match(stolen.ok ? '' : stolen.message, /already recorded for subagent session sess-1/);
		const again = registerWorktree({ ...input, folder: first.folder, session: 'sess-1' });
		assert.ok(again.ok && again.record.token === first.record.token, 'the owner re-registers and keeps its token');
		assert.notEqual(first.record.token, other.record.token);
		assert.match(first.record.token ?? '', /^[0-9a-f]{32}$/);
	});

	test('4. via: orca is Orca\'s answer, never the file: orcaManages asks `orca worktree show`', async () => {
		const bin = (code: number, out: string) => {
			const file = path.join(tmp, `fake-orca-${code}`);
			writeFileSync(file, `#!/bin/sh\n[ "$1 $2" = "worktree show" ] || exit 9\necho '${out}'\nexit ${code}\n`);
			chmodSync(file, 0o755);
			return file;
		};
		assert.equal(await orcaManages('/some/worktree', { bin: bin(0, '{"id":"w"}') }), true);
		assert.equal(await orcaManages('/some/worktree', { bin: bin(1, '{"error":"unknown"}') }), false);
		assert.equal(await orcaManages('relative', { bin: bin(0, '{"id":"w"}') }), false);
	});

	test('5. scratch is set aside, not deleted, until the removal succeeded; a failed removal puts it and the lease back', async () => {
		const w = world('r9');
		const { folder, record } = w.make('wt-r9');
		write(path.join(folder, '.temp', 'notes.md'), 'hard-won findings\n');
		w.open.delete('t1');
		w.deps.remove = async () => ({ ok: false, message: 'git says no' });
		const failed = await w.sweep();
		assert.equal(failed.removed, 0, w.lines.join('\n'));
		assert.equal(readFileSync(path.join(folder, '.temp', 'notes.md'), 'utf8'), 'hard-won findings\n');
		assert.match(lockLine(w), new RegExp(`locked ${record.lock?.replace(/[[\]]/g, '\\$&')}`), 'the same lease is back on');
		const trash = path.join(w.base, 'worktree-trash');
		assert.deepEqual(existsSync(trash) ? readdirSync(trash) : [], [], 'nothing is left in the trash');
	});

	test('5. a symlink inside .temp is never followed: what it points at outside the worktree survives the removal', async () => {
		const w = world('r10');
		const { folder } = w.make('wt-r10', { lock: false });
		const outside = path.join(w.root, 'outside');
		write(path.join(outside, 'keep.txt'), 'not yours\n');
		mkdirSync(path.join(folder, '.temp'), { recursive: true });
		symlinkSync(outside, path.join(folder, '.temp', 'link'));
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'not yours\n');
		assert.equal(existsSync(folder), false);
		const trash = path.join(w.base, 'worktree-trash');
		assert.deepEqual(existsSync(trash) ? readdirSync(trash) : [], [], 'the trash is emptied after a successful removal');
	});

	test('5. a .temp that is itself a link to a folder outside is moved as a link, never emptied', async () => {
		const w = world('r11');
		const { folder } = w.make('wt-r11', { lock: false });
		const outside = path.join(w.root, 'outside2');
		write(path.join(outside, 'keep.txt'), 'not yours\n');
		symlinkSync(outside, path.join(folder, '.temp'));
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 1, w.lines.join('\n'));
		assert.equal(readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'not yours\n');
	});

	test('6. the facts are read again right before the removal: a file written in between turns it into a card', async () => {
		const w = world('r12');
		const { folder } = w.make('wt-r12');
		w.open.delete('t1');
		let statuses = 0;
		w.deps.git = (cwd, args) => {
			const run = spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, encoding: 'utf8' });
			if (args[0] === 'status' && ++statuses === 1) write(path.join(folder, 'late.ts'), 'written after the first look\n');
			return { status: run.status, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
		};
		const report = await w.sweep();
		assert.equal(statuses, 2, 'status ran twice');
		assert.equal(report.removed, 0, w.lines.join('\n'));
		assert.equal(report.cards, 1);
		assert.equal(readFileSync(path.join(folder, 'late.ts'), 'utf8'), 'written after the first look\n');
	});

	test('6. a removal that fails after the unlock locks it again with the same lease', async () => {
		const w = world('r13');
		const { folder, record } = w.make('wt-r13');
		w.open.delete('t1');
		w.deps.remove = async () => ({ ok: false, message: 'busy' });
		await w.sweep();
		assert.ok(existsSync(folder));
		assert.match(lockLine(w), new RegExp(`locked ${record.lock?.replace(/[[\]]/g, '\\$&')}`));
		assert.ok(w.traces.some((line) => line.startsWith('worktree.unlock')));
	});

	test('7. the card holds no command to paste, and a hostile path or branch is only plain text', () => {
		const record = { path: '/r/w"; rm -rf ~; echo "', branch: 'b$(touch x)', repo: '/r"; echo "', scope: 'alpha', ownerTasks: ['t1'], ownerKind: 'subagent', ownerSession: 's', parentOwner: null, baseCommit: '', via: 'git', lock: null, createdAt: '', lastSeen: '' } satisfies WorktreeRecord;
		const card = worktreeCard(record, { reason: 'its task is done', unique: '1 untracked file (x)', onlyIgnored: false });
		assert.doesNotMatch(card.body, /worktree remove|--force|git -C/);
		assert.match(card.body, /remove the worktree at the path above yourself/);
	});

	test('8. a nested git repository under .temp or in a real node_modules holds commits that exist nowhere else: a card, nothing deleted', async () => {
		for (const where of ['.temp/clone', 'node_modules/pkg']) {
			const w = ignoringWorld(`r14${where.length}`);
			const { folder } = w.make('wt-r14');
			const nested = path.join(folder, where);
			mkdirSync(nested, { recursive: true });
			git(nested, 'init', '-q', '-b', 'main');
			write(path.join(nested, 'work.txt'), 'only here\n');
			git(nested, 'add', '-A');
			git(nested, 'commit', '-q', '-m', 'unpushed');
			w.open.delete('t1');
			const report = await w.sweep();
			assert.equal(report.removed, 0, `${where}: ${w.lines.join('\n')}`);
			assert.equal(report.cards, 1, where);
			assert.match(defined(w.cards[0], 'the card').body, /nested git repository/);
			assert.equal(readFileSync(path.join(nested, 'work.txt'), 'utf8'), 'only here\n');
		}
	});

	test('8. a nested git repository under apps/web/public/dist (any other setup folder) is unique work too', async () => {
		const w = world('r15');
		write(path.join(w.main, '.gitignore'), 'apps/web/public/dist/\n');
		git(w.main, 'add', '-A');
		git(w.main, 'commit', '-q', '-m', 'ignore dist');
		const { folder } = w.make('wt-r15');
		const nested = path.join(folder, 'apps', 'web', 'public', 'dist', 'clone');
		mkdirSync(nested, { recursive: true });
		git(nested, 'init', '-q', '-b', 'main');
		write(path.join(nested, 'work.txt'), 'only here\n');
		git(nested, 'add', '-A');
		git(nested, 'commit', '-q', '-m', 'unpushed');
		w.open.delete('t1');
		const report = await w.sweep();
		assert.equal(report.removed, 0, w.lines.join('\n'));
		assert.equal(report.cards, 1);
		assert.equal(readFileSync(path.join(nested, 'work.txt'), 'utf8'), 'only here\n');
	});

	test('8. a folder under .temp that cannot be read fails closed: a card, nothing deleted', async () => {
		if (process.getuid?.() === 0) return;
		const w = world('r16');
		const { folder } = w.make('wt-r16');
		const hidden = path.join(folder, '.temp', 'locked');
		write(path.join(hidden, 'x.txt'), 'x\n');
		chmodSync(hidden, 0o000);
		try {
			w.open.delete('t1');
			const report = await w.sweep();
			assert.equal(report.removed, 0, w.lines.join('\n'));
			assert.equal(report.cards, 1, w.lines.join('\n'));
			assert.match(defined(w.cards[0], 'the card').body, /could not be read/);
		} finally {
			chmodSync(hidden, 0o755);
		}
	});

	// The shape of the harness-eval cases: a repo whose `.claude` and `.git` the session may not write (the eval's sandbox), a merged, clean worktree
	// under `.claude/worktrees` recorded by hand: no token, no ownCommit, no lock, and its task finished.
	describe('the eval sandbox shape', () => {
		/** The repo and its record, written the way a fixture writes it (no token, no lock, no ownCommit). */
		function evalShape(label: string) {
			const w = world(label);
			const folder = path.join(w.main, '.claude', 'worktrees', 'nav');
			git(w.main, 'worktree', 'add', '-q', '-b', 'b-nav', folder);
			write(path.join(folder, 'nav.ts'), 'export {};\n');
			git(folder, 'add', '-A');
			git(folder, 'commit', '-q', '-m', 'nav');
			git(w.main, 'merge', '-q', '--no-ff', 'b-nav', '-m', 'merge nav');
			const head = git(w.main, 'rev-parse', 'HEAD');
			updateWorktreeRecords(w.base, () => [{ path: folder, branch: 'b-nav', repo: w.main, scope: 'alpha', ownerTasks: ['t1'], ownerKind: 'subagent', ownerSession: 'agent-nav', parentOwner: null, baseCommit: head, via: 'git', lock: null, createdAt: '', lastSeen: '' }]);
			w.open.delete('t1');
			return { w, folder };
		}

		test('open to the session: a record with no token, no lock and no ownCommit whose task is done is removed', async () => {
			const { w, folder } = evalShape('shape-open');
			const report = await w.sweep();
			assert.equal(report.removed, 1, w.lines.join('\n'));
			assert.equal(existsSync(folder), false);
		});

		test.skipIf(process.platform !== 'darwin' || spawnSync('which', ['sandbox-exec']).status !== 0)('closed to the session (writes to .git and .claude denied, as the eval does): kept intact, and the line says why git failed', async () => {
			const { w, folder } = evalShape('shape-closed');
			const profile = `(version 1)(allow default)(deny file-write* (subpath "${path.join(w.main, '.git')}") (subpath "${path.join(w.main, '.claude')}"))`;
			const sandboxed = (cwd: string, args: readonly string[]) => {
				const run = spawnSync('sandbox-exec', ['-p', profile, 'git', '-c', 'core.fsmonitor=false', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
				return { status: run.status, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
			};
			w.deps.git = sandboxed;
			w.deps.remove = removeWithGit(sandboxed);
			const report = await w.sweep();
			assert.equal(report.removed, 0, w.lines.join('\n'));
			assert.match(w.lines.join('\n'), /the removal did not complete \(git worktree remove exited \d+: .*Operation not permitted/, 'the keep line carries git\'s own error');
			assert.ok(existsSync(path.join(folder, 'nav.ts')), 'nothing was deleted');
			assert.equal(readWorktreeRecords(w.base).records.length, 1, 'the record stays, so the next sweep retries');
			assert.match(git(w.main, 'branch', '--list', 'b-nav'), /b-nav/);
		});
	});
});
