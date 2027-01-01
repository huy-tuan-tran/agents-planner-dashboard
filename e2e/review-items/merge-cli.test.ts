// apps/cli/merge.ts as a process: with autopilot off for the task's owner it refuses before touching git and says the merge waits for the user;
// bad usage exits 2. With autopilot on, in a real repo: a failing check aborts the uncommitted merge (main unchanged, the branch merged again
// later), and a committed merge (signed through a stand-in gpg, --title as its subject) that the record does not keep is reverted, with the advice to
// re-apply on a fresh branch. The steps themselves are unit tested with a fake runner (apps/cli/test/review-items/autopilot-merge-run.test.ts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { createPlan } from '@agent-planner/core/storage/plans.ts';
import { addPlans, createProject } from '@agent-planner/core/storage/projects.ts';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps/cli/merge.ts');
const planCli = path.join(path.dirname(cli), 'plan.ts');
const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-merge-cli-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const caller = { session: 'test-session', trace: 'tr_testtrace01' };

function git(repo: string, ...args: string[]): string {
	const result = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
}

// A stand-in for gpg: git only needs SIG_CREATED on the status fd and a signature on stdout, so `git commit -S` works with no key. It needs
// gpg.format openpgp beside it: with a user's own `gpg.format ssh`, git skips gpg.program and asks their real signing agent.
const fakeGpg = path.join(tmp, 'fake-gpg.sh');
writeFileSync(fakeGpg, "#!/bin/sh\ncat >/dev/null\nprintf '\\n[GNUPG:] SIG_CREATED D 1 8 00 0 0\\n' >&2\nprintf -- '-----BEGIN PGP SIGNATURE-----\\nfake\\n-----END PGP SIGNATURE-----\\n'\n");
chmodSync(fakeGpg, 0o755);
const NONCE = 'c'.repeat(32);

function world({ autopilot = false }: { autopilot?: boolean } = {}) {
	const base = mkdtempSync(path.join(tmp, 'base-'));
	const state = mkdtempSync(path.join(tmp, 'state-'));
	const repo = mkdtempSync(path.join(tmp, 'repo-'));
	createProject(base, { id: 'proj', title: 'Proj', ...caller });
	createPlan(base, { id: 'alpha', title: 'alpha' });
	createPlan(base, { id: 'loose', title: 'loose' });
	addPlans(base, 'proj', ['alpha'], caller);
	git(repo, 'init', '-q', '-b', 'main');
	writeFileSync(path.join(repo, 'a.txt'), 'a\n');
	// The checks merge.ts runs: the tests pass only while an untracked file `tests-pass` exists.
	writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'r', scripts: { typecheck: 'true', 'test:changed': 'test -f tests-pass #', build: 'true' } }));
	git(repo, 'add', 'a.txt', 'package.json');
	git(repo, 'commit', '-q', '-m', 'first');
	git(repo, 'checkout', '-q', '-b', 'peer');
	writeFileSync(path.join(repo, 'b.txt'), 'b\n');
	git(repo, 'add', 'b.txt');
	git(repo, 'commit', '-q', '-m', 'peer work');
	git(repo, 'checkout', '-q', 'main');
	if (autopilot) {
		const since = new Date().toISOString();
		mkdirSync(path.join(state, 'autopilot'), { recursive: true });
		writeFileSync(path.join(state, 'autopilot', 'proj.json'), JSON.stringify({ v: 1, on: true, since, nonce: NONCE, plan: '', takes: [] }));
		appendFileSync(path.join(base, 'projects', 'proj', 'trace.jsonl'), `${JSON.stringify({ at: since, trace: 'tr_abcdefgh1', plan: null, actor: 'user', session: null, action: 'autopilot.on', target: 'project:proj', detail: `nonce ${NONCE}` })}\n`);
	}
	const gitEnv = { GIT_CONFIG_COUNT: '4', GIT_CONFIG_KEY_0: 'gpg.program', GIT_CONFIG_VALUE_0: fakeGpg, GIT_CONFIG_KEY_1: 'user.name', GIT_CONFIG_VALUE_1: 't', GIT_CONFIG_KEY_2: 'user.email', GIT_CONFIG_VALUE_2: 't@example.invalid', GIT_CONFIG_KEY_3: 'gpg.format', GIT_CONFIG_VALUE_3: 'openpgp' };
	const env: NodeJS.ProcessEnv = { ...process.env, ...gitEnv, DASHBOARD_PLANS_BASE: base, DASHBOARD_REPO_ROOT: repo, DASHBOARD_HOOK_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: 'test-session' };
	for (const key of ['DASHBOARD_ROOT', 'DASHBOARD_COMMENTS_PATH', 'DASHBOARD_PLAN']) delete env[key];
	const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, cwd: repo });
	if (autopilot) {
		// The task the record names: merge.ts checks it exists before it merges, as pending.ts add review --task does.
		const added = spawnSync(process.execPath, [planCli, '--project', 'proj', 'task', 'add', '--id', 't-1', '--phase', 'Work', '--title', 'T one', '--trace', 'new'], { encoding: 'utf8', env, cwd: repo });
		assert.equal(added.status, 0, added.stderr);
	}
	return { base, repo, run, env };
}

const full = (owner: string[]) => ['t-1', '--branch', 'peer', ...owner, '--title', 'Merge t-1', '--summary', 'What t-1 brings.', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none', '--trace', 'new'];

describe('merge.ts with autopilot off', () => {
	test('refuses for a project plan and for a project-less plan, says the merge waits for the user, and leaves main as it was', () => {
		const w = world();
		const head = git(w.repo, 'rev-parse', 'HEAD');
		for (const [owner, named] of [[['--plan', 'alpha'], /autopilot is off for project proj: the merge waits for the user/], [['--project', 'proj'], /autopilot is off for project proj/], [['--plan', 'loose'], /autopilot is off for plan loose \(it belongs to no project\)/]] as const) {
			const result = w.run(...full([...owner]));
			assert.equal(result.status, 1, result.stderr);
			assert.match(result.stderr, named);
			assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
		}
	});

	test('--approved reads the card from the owner\'s own inbox and trace: an unknown card, a Complete the server cannot confirm and a card of another owner are refused with main unchanged', () => {
		const w = world();
		const head = git(w.repo, 'rev-parse', 'HEAD');
		const projectDir = path.join(w.base, 'projects', 'proj');
		const store = createPendingStore({ root: projectDir, useDb: false });
		const id = store.addItem({ kind: 'review', title: 'Merge peer?', body: 'merge peer into main', trace: 'tr_testtrace01', session: 'test-session', from: '', follows: '', group: '', members: [], task: '', commits: '', worktree: '', improves: [] });
		const owner = ['--project', 'proj'];
		const none = w.run(...full(owner), '--approved', 'r-nope');
		assert.equal(none.status, 1, none.stderr);
		assert.match(none.stderr, /no card r-nope in project proj/);
		store.completeByUser(id);
		const noClick = w.run(...full(owner), '--approved', id);
		assert.equal(noClick.status, 1, noClick.stderr);
		assert.match(noClick.stderr, /could not confirm the user's click/); // no server runs here: fails closed
		const other = w.run(...full(['--plan', 'loose']), '--approved', id);
		assert.equal(other.status, 1, other.stderr);
		assert.match(other.stderr, /no card .* in plan loose/);
		assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
	});

	test('run from a linked worktree it exits 2, names the main checkout and the command to run there, and touches nothing', () => {
		const w = world({ autopilot: true });
		const head = git(w.repo, 'rev-parse', 'HEAD');
		const linked = path.join(tmp, 'linked-worktree');
		git(w.repo, 'worktree', 'add', '-q', '-b', 'side', linked);
		const result = spawnSync(process.execPath, [cli, ...full(['--project', 'proj'])], { encoding: 'utf8', env: w.env, cwd: linked });
		assert.equal(result.status, 2, result.stderr);
		assert.match(result.stderr, /must run from the main checkout, not a linked worktree/);
		assert.ok(result.stderr.includes(`cd ${realpathSync(w.repo)} && bun apps/cli/merge.ts t-1 --branch peer`), result.stderr);
		assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
	});

	test('bad usage exits 2 and names what is missing', () => {
		const w = world();
		const noEval = w.run('t-1', '--branch', 'peer', '--plan', 'alpha', '--title', 'x', '--summary', 'y', '--trace', 'new');
		assert.equal(noEval.status, 2);
		assert.match(noEval.stderr, /--eval/);
		const noOwner = w.run('t-1', '--branch', 'peer', '--title', 'x', '--summary', 'y', '--eval', 'not needed', '--trace', 'new');
		assert.equal(noOwner.status, 2);
		assert.match(noOwner.stderr, /--plan <id> or --project <id>/);
		const noStopKinds = w.run('t-1', '--branch', 'peer', '--plan', 'alpha', '--title', 'x', '--summary', 'y', '--eval', 'not needed', '--trace', 'new');
		assert.equal(noStopKinds.status, 2);
		assert.match(noStopKinds.stderr, /--stop-kinds none/);
		const noBeyond = w.run('t-1', '--branch', 'peer', '--plan', 'alpha', '--title', 'x', '--summary', 'y', '--eval', 'not needed', '--stop-kinds', 'none', '--trace', 'new');
		assert.equal(noBeyond.status, 2);
		assert.match(noBeyond.stderr, /merge\.ts needs --beyond "<what the change does beyond the user's request>" or --beyond none/);
		assert.match(noBeyond.stderr, /--beyond "<list>"\|none/);
		const unknown = w.run(...full(['--plan', 'nope']));
		assert.equal(unknown.status, 2);
		assert.match(unknown.stderr, /unknown plan "nope"/);
	});
});

describe('merge.ts with autopilot on, in a real repo', () => {
	test('a failing check aborts the uncommitted merge: main is unchanged, no revert advice, and the same branch merges once it passes', () => {
		const w = world({ autopilot: true });
		const head = git(w.repo, 'rev-parse', 'HEAD');
		const failedRun = w.run(...full(['--project', 'proj']));
		assert.equal(failedRun.status, 1, failedRun.stderr);
		assert.match(failedRun.stderr, /merge\.ts stopped at tests: /);
		assert.match(failedRun.stderr, /merge\.ts ran git merge --abort: main is unchanged/);
		assert.doesNotMatch(failedRun.stderr, /revert/);
		assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
		assert.equal(existsSync(path.join(w.repo, '.git', 'MERGE_HEAD')), false);
		assert.equal(git(w.repo, 'status', '--porcelain', '--untracked-files=no'), '');
		assert.equal(existsSync(path.join(w.repo, 'b.txt')), false);

		// The fix, then the same branch again: the checks pass and the merge is committed, signed, with --title as its subject. The record has no
		// task t-1 to keep it, so merge.ts reverts it and says the change comes back only through a fresh branch, never by merging peer again.
		writeFileSync(path.join(w.repo, 'tests-pass'), '');
		const second = w.run(...full(['--project', 'proj']));
		assert.equal(second.status, 1, second.stderr);
		assert.match(second.stderr, /merge\.ts stopped at record: /);
		assert.doesNotMatch(second.stdout, /autopilot kept the merge/);
		const merge = git(w.repo, 'rev-parse', 'HEAD~1');
		assert.equal(git(w.repo, 'log', '-1', '--format=%s', merge), 'Merge t-1');
		assert.equal(git(w.repo, 'log', '-1', '--format=%b', merge), 'What t-1 brings.');
		assert.equal(git(w.repo, 'rev-list', '--parents', '-n', '1', merge).split(' ').length, 3);
		assert.match(git(w.repo, 'cat-file', 'commit', merge), /^gpgsig /m);
		assert.match(git(w.repo, 'log', '-1', '--format=%s'), /^Revert "Merge t-1"/);
		const revertCommit = git(w.repo, 'rev-parse', 'HEAD');
		assert.match(second.stderr, new RegExp(`fresh branch from main \\(git revert -S ${revertCommit}`));
		assert.match(second.stderr, /never by merging peer again/);
	});

	test('a marker in a file git treats as binary is refused too', () => {
		const w = world({ autopilot: true });
		git(w.repo, 'checkout', '-q', 'peer');
		writeFileSync(path.join(w.repo, '.gitattributes'), '*.dat binary\n');
		writeFileSync(path.join(w.repo, 'table.dat'), `a\0\n${'>'.repeat(7)} peer\n`);
		git(w.repo, 'add', '.gitattributes', 'table.dat');
		git(w.repo, 'commit', '-q', '-m', 'keeps a marker in a binary');
		git(w.repo, 'checkout', '-q', 'main');
		writeFileSync(path.join(w.repo, 'tests-pass'), '');
		const head = git(w.repo, 'rev-parse', 'HEAD');
		const result = w.run(...full(['--project', 'proj']));
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /merge\.ts stopped at check: conflict marker line in the merge: table\.dat:2 /);
		assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
	});

	test('a branch that adds a conflict marker line is refused before the checks: the file and line named, main unchanged, no merge left in progress', () => {
		const w = world({ autopilot: true });
		// Built at runtime: this repo holds no literal marker line.
		const marker = `${'|'.repeat(7)} parent of 751bd09e (earlier change)`;
		git(w.repo, 'checkout', '-q', 'peer');
		writeFileSync(path.join(w.repo, 'style.css'), `a { color: red; }\n${marker}\nb { color: blue; }\n`);
		git(w.repo, 'add', 'style.css');
		git(w.repo, 'commit', '-q', '-m', 'keeps a marker');
		git(w.repo, 'checkout', '-q', 'main');
		writeFileSync(path.join(w.repo, 'tests-pass'), ''); // every check would pass: only the marker stops it
		const head = git(w.repo, 'rev-parse', 'HEAD');
		const result = w.run(...full(['--project', 'proj']));
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stderr, /merge\.ts stopped at check: conflict marker line in the merge: style\.css:2 reads "\|{7} parent of 751bd09e/);
		assert.match(result.stderr, /On peer, open style\.css, resolve that conflict by hand/);
		assert.match(result.stderr, /merge\.ts ran git merge --abort: main is unchanged/);
		assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
		assert.equal(existsSync(path.join(w.repo, '.git', 'MERGE_HEAD')), false);
		assert.equal(existsSync(path.join(w.repo, 'style.css')), false);
	});

	// f9a764f (reverted in eb0850a): merge.ts dropped --from, pending.ts refused the record while a pickup item waited, and a merge that passed
	// every check was reverted. Now every trace form reaches pending.ts, and a record it would refuse stops merge.ts before git merge.
	test('while a pickup item waits, --trace new alone stops before the merge with main unchanged; --from <trace>, --root and --follows get past the check', () => {
		const w = world({ autopilot: true });
		const store = createPendingStore({ root: path.join(w.base, 'projects', 'proj'), useDb: false });
		const waiting = store.addItem({ kind: 'review', title: 'Waiting work', body: 'x', trace: 'tr_pickup0001', session: 'test-session' });
		assert.ok(store.moveToPickup(waiting).ok);
		const head = git(w.repo, 'rev-parse', 'HEAD');
		const owner = ['t-1', '--branch', 'peer', '--project', 'proj', '--title', 'Merge t-1', '--summary', 'What t-1 brings.', '--eval', 'not needed', '--stop-kinds', 'none', '--beyond', 'none'];

		const refused = w.run(...owner, '--trace', 'new');
		assert.equal(refused.status, 2, refused.stderr);
		assert.match(refused.stderr, /merge\.ts stopped at record-check: /);
		assert.match(refused.stderr, /--trace new --from <trace>/);
		assert.match(refused.stderr, /nothing was merged/);
		assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
		assert.equal(existsSync(path.join(w.repo, '.git', 'MERGE_HEAD')), false);

		// No tests-pass file: each run gets past the record check and the merge, and stops at the tests (aborted, main unchanged).
		for (const trace of [['--trace', 'new', '--from', 'tr_pickup0001'], ['--trace', 'new', '--root'], ['--follows', waiting]]) {
			const accepted = w.run(...owner, ...trace);
			assert.equal(accepted.status, 1, accepted.stderr);
			assert.match(accepted.stderr, /merge\.ts stopped at tests: /, trace.join(' '));
			assert.equal(git(w.repo, 'rev-parse', 'HEAD'), head);
		}

		const noTrace = w.run(...owner);
		assert.equal(noTrace.status, 2);
		assert.match(noTrace.stderr, /--trace <id\|new> \(or --follows <item>\)/);
	});
});
