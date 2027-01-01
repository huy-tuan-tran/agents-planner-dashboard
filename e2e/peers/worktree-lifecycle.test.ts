// The worktree lifecycle through its real entry points (worktree.ts, plan.ts, the SessionStart hook) on throwaway git repos: the ticket's eight cases
// (a) to (h), the destructive card pending.ts really files, `plan.ts drift` and the session-start line. The allowlist itself is in
// packages/core/test/peers/worktree-lifecycle.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, test } from 'bun:test';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { createProject, setProjectRepos } from '@agent-planner/core/storage/projects.ts';
import { readWorktreeRecords } from '@agent-planner/core/storage/worktree-records.ts';

const dashboardDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dashboard-worktree-lifecycle-e2e-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const noGlobalConfig = { GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => {
	const run = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: { ...process.env, ...noGlobalConfig }, encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	return run.stdout.trim();
};
const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};

/** A repo whose data folder holds plan alpha with open tasks t1 and t2, and a runner for the CLIs as a session in it would run them. */
function world(label: string) {
	const root = realpathSync(mkdtempSync(path.join(tmp, `${label}-`)));
	const main = path.join(root, 'main');
	const base = path.join(main, '.agents', 'dashboard');
	write(path.join(main, 'a.txt'), 'a\n');
	write(path.join(main, '.gitignore'), '.agents/dashboard/\n');
	git(main, 'init', '-q', '-b', 'main');
	git(main, 'add', '-A');
	git(main, 'commit', '-q', '-m', 'init');
	mkdirSync(path.join(base, '.runtime'), { recursive: true });
	createPlan(base, { id: 'alpha', title: 'Alpha' });
	const env = { ...process.env, ...noGlobalConfig, AGENT_PLANNER_DATA: base, CLAUDE_PROJECT_DIR: main, DASHBOARD_HOOK_STATE_DIR: path.join(base, '.runtime'), CLAUDE_CODE_SESSION_ID: 'sess-1', AGENT_PLANNER_PLAN: '', AGENT_PLANNER_PROJECT: '', DASHBOARD_REPO_ROOT: '', DASHBOARD_PLANS_BASE: '', DASHBOARD_DATA_DIR: '' };
	const run = (script: string, args: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', script), ...args], { cwd: main, env, encoding: 'utf8' });
	const plan = (...args: string[]) => run('cli/plan.ts', ['--plan', 'alpha', ...args, '--trace', 'new']);
	const worktree = (...args: string[]) => run('cli/worktree.ts', args);
	for (const id of ['t1', 't2']) assert.equal(plan('task', 'add', '--id', id, '--title', id, '--phase', 'P1').status, 0);
	/** A worktree for `task` made through worktree.ts create (leased); `lock` false registers it with no lease. */
	const make = (name: string, task = 't1', extra: string[] = []) => {
		const folder = path.join(root, name);
		const made = worktree('create', '--plan', 'alpha', '--task', task, '--kind', 'subagent', '--branch', `b-${name}`, '--path', folder, '--trace', 'new', ...extra);
		assert.equal(made.status, 0, made.stderr);
		return folder;
	};
	const records = () => readWorktreeRecords(base).records;
	const cards = () => readdirSync(path.join(base, 'plans', 'alpha', 'pending')).filter((name) => name.endsWith('.md'));
	return { root, main, base, env, run, plan, worktree, make, records, cards };
}

describe('worktree.ts and the hooks that call it', () => {
	test('(a) merged and clean: plan.ts finish removes it, releases its lease and keeps the branch, printing why', () => {
		const w = world('a');
		const folder = w.make('wt-a');
		assert.match(git(w.main, 'worktree', 'list', '--porcelain'), /locked agent-planner: t1/);
		const finished = w.plan('finish', 't1', 'done');
		assert.equal(finished.status, 0, finished.stderr);
		assert.match(finished.stdout, /worktree: remove .*wt-a \(branch b-wt-a\): its task t1 is done or gone from the board; clean, nothing outside main/);
		assert.match(finished.stdout, /^tell the user: worktree wt-a \(branch b-wt-a\) was removed with task t1; its branch is kept\.$/m);
		assert.equal(existsSync(folder), false);
		assert.match(git(w.main, 'branch', '--list', 'b-wt-a'), /b-wt-a/);
		assert.equal(w.records().length, 0);
		assert.match(readFileSync(path.join(w.base, 'plans', 'alpha', 'trace.jsonl'), 'utf8'), /"action":"worktree\.remove"/);
	});

	test('nothing recorded to report: no tell the user line', () => {
		const w = world('none');
		const finished = w.plan('finish', 't1', 'done');
		assert.equal(finished.status, 0, finished.stderr);
		assert.doesNotMatch(finished.stdout, /tell the user:/);
		const sweep = w.worktree('sweep', '--trace', 'new');
		assert.doesNotMatch(sweep.stdout, /tell the user:/);
	});

	test('(b) only .temp scratch: removed', () => {
		const w = world('b');
		const folder = w.make('wt-b');
		write(path.join(folder, '.temp', 'cache', 'x.bin'), 'scratch');
		assert.equal(w.plan('finish', 't1', 'done').status, 0);
		assert.equal(existsSync(folder), false);
	});

	test('(c) an untracked source file: a destructive question card is filed, nothing is deleted, and a second sweep files no second card', () => {
		const w = world('c');
		const folder = w.make('wt-c');
		write(path.join(folder, 'src', 'new.ts'), 'export {};\n');
		const finished = w.plan('finish', 't1', 'done');
		assert.equal(finished.status, 0, finished.stderr);
		assert.match(finished.stdout, /worktree: card .*wt-c .*1 changed, untracked or ignored file \(src\/new\.ts\).*\[card /);
		assert.ok(existsSync(path.join(folder, 'src', 'new.ts')));
		const [card] = w.cards();
		assert.equal(w.cards().length, 1);
		const text = readFileSync(path.join(w.base, 'plans', 'alpha', 'pending', card ?? ''), 'utf8');
		assert.match(text, /kind: question/);
		assert.match(text, /destructive/);
		assert.match(text, /## Question/);
		assert.match(text, /src\/new\.ts/);
		const again = w.worktree('sweep', '--trace', 'new');
		assert.equal(again.status, 0, again.stderr);
		assert.equal(w.cards().length, 1);
		assert.match(again.stdout, /card .* was filed .*nothing more is filed/);
		assert.equal(w.records()[0]?.card?.id !== undefined, true);
	});

	test('(d) a nested subagent\'s worktree goes with its parent\'s task, but never while its own task is still open', () => {
		const w = world('d');
		const nested = w.make('wt-d', 't2', ['--parent-kind', 'subagent', '--parent-id', 'agent-1', '--parent-task', 't1']);
		const same = w.make('wt-d2', 't1', ['--parent-kind', 'subagent', '--parent-id', 'agent-1', '--parent-task', 't1']);
		assert.equal(w.plan('finish', 't1', 'done').status, 0);
		assert.equal(existsSync(same), false, 'its own task t1 and its parent\'s are done');
		assert.equal(existsSync(nested), true, 't2 is still open: the cascade never overrides a live child');
		assert.equal(w.plan('finish', 't2', 'done').status, 0);
		assert.equal(existsSync(nested), false);
		assert.equal(w.records().length, 0);
	});

	test('(e) held by a running worker: locked, skipped', () => {
		const w = world('e');
		const folder = w.make('wt-e', 't1', ['--no-lease']);
		git(w.main, 'worktree', 'lock', '--reason', 'worker running', folder);
		const finished = w.plan('finish', 't1', 'done');
		assert.equal(finished.status, 0, finished.stderr);
		assert.match(finished.stdout, /worktree: keep .*wt-e .*it is locked \(worker running\)/);
		assert.match(finished.stdout, /^tell the user: worktree wt-e \(branch b-wt-e\) was kept: a worker still holds it \(locked\)\.$/m);
		assert.ok(existsSync(folder));
		assert.equal(w.records().length, 1);
	});

	test('(f) the owner session crashed, the task still runs, the worktree is clean: skipped, then removed once the task is done', () => {
		const w = world('f');
		const folder = w.make('wt-f', 't1', ['--no-lease']);
		const sweep = w.worktree('sweep', '--trace', 'new');
		assert.equal(sweep.status, 0, sweep.stderr);
		assert.match(sweep.stdout, /keep .*wt-f .*its owner task is still running/);
		assert.ok(existsSync(folder));
		assert.equal(w.plan('finish', 't1', 'done').status, 0);
		assert.equal(existsSync(folder), false);
	});

	test('(g) a task removed from the board with commits not in main: a card, the commits stay', () => {
		const w = world('g');
		const folder = w.make('wt-g', 't1', ['--no-lease']);
		write(path.join(folder, 'work.ts'), 'export {};\n');
		git(folder, 'add', '-A');
		git(folder, 'commit', '-q', '-m', 'work');
		const removed = w.plan('task', 'remove', 't1');
		assert.equal(removed.status, 0, removed.stderr);
		assert.match(removed.stdout, /worktree: card .*wt-g .*1 commit not in main/);
		assert.match(removed.stdout, /^tell the user: worktree wt-g \(branch b-wt-g\) was kept because it holds 1 commit not in main; card \S+ asks you what to do\.$/m);
		assert.ok(existsSync(folder));
		assert.equal(w.cards().length, 1);
		assert.match(git(w.main, 'log', '--oneline', 'b-wt-g'), /work/);
	});

	test('(h) sweep run twice: the second run changes nothing', () => {
		const w = world('h');
		const gone = w.make('wt-h1', 't1', ['--no-lease']);
		const unique = w.make('wt-h2', 't1', ['--no-lease']);
		const running = w.make('wt-h3', 't2', ['--no-lease']);
		write(path.join(unique, 'u.ts'), 'x\n');
		// Finish t1 with a plain status write that does not tear down: the sweep is the one acting.
		assert.equal(w.plan('set', 't1', 'running', 'x').status, 0);
		const dry = w.worktree('sweep', '--dry-run');
		assert.equal(dry.status, 0, dry.stderr);
		assert.match(dry.stdout, /dry run: /);
		assert.ok(existsSync(gone));
		assert.equal(w.records().length, 3);
		assert.equal(w.plan('finish', 't1', 'done').status, 0);
		const snapshot = readFileSync(path.join(w.base, 'worktrees.json'), 'utf8');
		const listing = git(w.main, 'worktree', 'list', '--porcelain');
		const cards = w.cards().length;
		const second = w.worktree('sweep', '--trace', 'new');
		assert.equal(second.status, 0, second.stderr);
		assert.match(second.stdout, /0 removed, \d kept, 0 cards filed, 0 records dropped/);
		// The second sweep removed and carded nothing: its line only names the worktrees still kept.
		assert.doesNotMatch(second.stdout, /was removed|asks you what to do/);
		assert.equal(readFileSync(path.join(w.base, 'worktrees.json'), 'utf8'), snapshot);
		assert.equal(git(w.main, 'worktree', 'list', '--porcelain'), listing);
		assert.equal(w.cards().length, cards);
		assert.equal(existsSync(gone), false);
		assert.ok(existsSync(unique) && existsSync(running));
	});

	test('register records a worktree made by hand, refuses a done task, the main checkout and a folder git does not list; list prints it', () => {
		const w = world('register');
		const folder = path.join(w.root, 'wt-reg');
		git(w.main, 'worktree', 'add', '-q', '-b', 'reg-branch', folder);
		const registered = w.worktree('register', '--plan', 'alpha', '--task', 't1', '--kind', 'workflow-agent', '--path', folder, '--trace', 'new');
		assert.equal(registered.status, 0, registered.stderr);
		assert.match(registered.stdout, /registered .*wt-reg \(branch reg-branch\): owner workflow-agent sess-1, task t1 of alpha, leased: agent-planner: t1/);
		assert.match(w.worktree('list').stdout, /wt-reg {2}branch reg-branch {2}workflow-agent sess-1 {2}alpha: t1 {2}leased/);
		for (const target of [w.main, w.root, path.join(w.root, 'nothing')]) {
			const refused = w.worktree('register', '--plan', 'alpha', '--task', 't1', '--kind', 'subagent', '--path', target, '--trace', 'new');
			assert.equal(refused.status, 1, target);
		}
		assert.equal(w.plan('finish', 't2', 'done').status, 0);
		const done = w.worktree('register', '--plan', 'alpha', '--task', 't2', '--kind', 'subagent', '--path', folder, '--trace', 'new');
		assert.equal(done.status, 1);
		assert.match(done.stderr, /task t2 is not an unfinished task of alpha/);
		assert.equal(w.worktree('register', '--plan', 'alpha', '--task', 't1', '--kind', 'Bad Kind', '--path', folder, '--trace', 'new').status, 2);
		assert.equal(w.worktree('sweep').status, 2, 'a real sweep needs a trace');
	});

	test('plan.ts drift and the SessionStart hook name worktrees left behind by a finished task, and the sweep clears both', () => {
		const w = world('lines');
		const folder = w.make('wt-l', 't1', ['--no-lease']);
		assert.equal(w.plan('set', 't1', 'done', 'x', '--dry-run').status, 0);
		// Done without the teardown (a status write by another route): only the record file sees it.
		const plansFile = path.join(w.base, 'plans', 'alpha', 'plan.json');
		const manifest = JSON.parse(readFileSync(plansFile, 'utf8'));
		for (const task of manifest.tasks) if (task.id === 't1') task.status = 'done';
		writeFileSync(plansFile, JSON.stringify(manifest));
		const drift = w.run('cli/plan.ts', ['--plan', 'alpha', 'drift']);
		assert.equal(drift.status, 1);
		assert.match(drift.stdout, /1 recorded worktree left behind, whose owner task is done .*wt-l/);
		assert.match(drift.stdout, /fix: bun ".*worktree\.ts" sweep --trace new/);
		const hook = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'hooks', 'session-start.ts')], { cwd: w.main, env: { ...w.env, CLAUDE_CODE_SESSION_ID: '', DASHBOARD_HEADLESS_SESSION: '1' }, encoding: 'utf8', input: JSON.stringify({ session_id: 'sess-2', source: 'startup', cwd: w.main }), timeout: 20000 });
		assert.match(hook.stdout, /WORKTREES LEFT OVER: 1 recorded worktree .*wt-l.*Run `bun ".*worktree\.ts" sweep --trace new` now, without asking the user/);
		const swept = w.worktree('sweep', '--trace', 'new');
		assert.equal(swept.status, 0, swept.stderr);
		assert.match(swept.stdout, /1 removed/);
		assert.equal(existsSync(folder), false);
		assert.match(w.run('cli/plan.ts', ['--plan', 'alpha', 'drift']).stdout, /Board drift: none/);
	});

	describe('a project with a home repo and a member repo', () => {
		/** The home repo's world plus a member repo listed by the project `proj`, with a worktree git made in the member repo. */
		function project(label: string) {
			const w = world(label);
			const member = path.join(w.root, 'member-fe');
			write(path.join(member, 'fe.txt'), 'fe\n');
			git(member, 'init', '-q', '-b', 'main');
			git(member, 'add', '-A');
			git(member, 'commit', '-q', '-m', 'init');
			const caller = { session: 'sess-1', trace: 'tr_abcdefgh1' };
			createProject(w.base, { id: 'proj', title: 'Proj', ...caller });
			setProjectRepos(w.base, 'proj', [{ name: 'home', path: w.main, home: true }, { name: 'fe', path: member }], undefined, caller);
			const projectPlan = (...args: string[]) => w.run('cli/plan.ts', ['--project', 'proj', ...args, '--trace', 'new']);
			assert.equal(projectPlan('task', 'add', '--id', 'p1', '--title', 'p1', '--phase', 'P1').status, 0);
			const folder = path.join(w.root, 'wt-fe');
			git(member, 'worktree', 'add', '-q', '-b', 'b-fe', folder);
			const register = (cwd: string, ...extra: string[]) => spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'worktree.ts'), 'register', '--project', 'proj', '--task', 'p1', '--kind', 'subagent', '--path', folder, ...extra, '--trace', 'new'], { cwd, env: w.env, encoding: 'utf8' });
			return { ...w, member, folder, projectPlan, register };
		}

		test('register works from the home repo\'s folder and from the member repo\'s, records the member repo, and plan.ts finish removes it once clean and merged into the member\'s main', () => {
			for (const from of ['home', 'member'] as const) {
				const w = project(`proj-${from}`);
				const registered = w.register(from === 'home' ? w.main : w.member);
				assert.equal(registered.status, 0, registered.stderr);
				assert.equal(w.records()[0]?.repo, w.member);
				assert.match(git(w.member, 'worktree', 'list', '--porcelain'), /locked agent-planner: p1/);
				write(path.join(w.folder, 'work.txt'), 'w\n');
				git(w.folder, 'add', '-A');
				git(w.folder, 'commit', '-q', '-m', 'work');
				git(w.member, 'merge', '-q', '--ff-only', 'b-fe');
				const finished = w.projectPlan('finish', 'p1', 'done');
				assert.equal(finished.status, 0, finished.stderr);
				assert.match(finished.stdout, /worktree: remove .*wt-fe \(branch b-fe\)/);
				assert.equal(existsSync(w.folder), false);
				assert.equal(w.records().length, 0);
			}
		});

		test('a worktree of a repo no project lists is refused naming the repos the dashboard works in; --repo-dir naming the other repo is refused too', () => {
			const w = project('proj-outside');
			const stranger = path.join(w.root, 'stranger');
			write(path.join(stranger, 's.txt'), 's\n');
			git(stranger, 'init', '-q', '-b', 'main');
			git(stranger, 'add', '-A');
			git(stranger, 'commit', '-q', '-m', 'init');
			const strange = path.join(w.root, 'wt-stranger');
			git(stranger, 'worktree', 'add', '-q', '-b', 'b-s', strange);
			const refused = spawnSync(process.execPath, [path.join(dashboardDir, 'apps', 'cli', 'worktree.ts'), 'register', '--project', 'proj', '--task', 'p1', '--kind', 'subagent', '--path', strange, '--trace', 'new'], { cwd: w.main, env: w.env, encoding: 'utf8' });
			assert.equal(refused.status, 1);
			assert.match(refused.stderr, /is not a repo this dashboard works in/);
			assert.ok(refused.stderr.includes(w.member) && refused.stderr.includes(w.main), refused.stderr);
			assert.equal(w.records().length, 0);
			const mismatch = w.register(w.main, '--repo-dir', w.main);
			assert.equal(mismatch.status, 1);
			assert.match(mismatch.stderr, /belongs to .*member-fe/);
		});
	});
});
