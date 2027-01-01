// pending.ts add|edit --repo: a review item names the project repo its code is in, checked against project.json's repos, defaulting to the session's
// repo; --commits and --worktree are read in that repo. A project with no repos stores nothing.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { createPendingStore } from '@agent-planner/core/storage/pending-store.ts';
import { extraPlanDir } from '@agent-planner/core/storage/plans.ts';
import { repoWorld } from '@agent-planner/test-support/repo-world.ts';
import { captured } from '@agent-planner/test-support/values.ts';
import { QUESTION_BODY } from '@agent-planner/test-support/question-card.ts';

const tmp = mkdtempSync(path.join(tmpdir(), 'dashboard-pending-repo-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function world(name: string, options?: { listRepos?: boolean }) {
	const w = repoWorld(tmp, name, options);
	const planRoot = extraPlanDir(w.data, 'alpha');
	const git = (repo: string, ...args: string[]) => {
		const run = spawnSync('git', ['-C', w.repos[repo as 'fe'], '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
		assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
		return run.stdout.trim();
	};
	const commit = (repo: string, file: string, text: string) => {
		writeFileSync(path.join(w.repos[repo as 'fe'], file), text);
		git(repo, 'add', file);
		git(repo, 'commit', '-qm', `change ${file}`);
		return git(repo, 'rev-parse', 'HEAD');
	};
	const pending = (args: string[], from = 'fe') => w.cli('pending', ['--plan', 'alpha', ...args, '--trace', 'new', '--root'], from);
	const add = (extra: string[], from = 'fe') => pending(['add', 'review', 'Look at this', '--body', 'see the code', ...extra], from);
	const item = (id: string) => readFileSync(path.join(planRoot, 'pending', `${id}.md`), 'utf8');
	const store = () => createPendingStore({ root: planRoot, dbPath: '', useDb: false });
	return { ...w, planRoot, git, commit, pending, add, item, store };
}
const idOf = (stdout: string) => captured(/added (\S+)/, stdout);

describe('pending.ts add --repo', () => {
	test('names the repo, defaults to the session\'s repo, and list shows it only when set', () => {
		const w = world('add');
		const named = w.add(['--repo', 'server']);
		assert.equal(named.status, 0, named.stderr);
		assert.match(named.stdout, /repo server/);
		assert.match(w.item(idOf(named.stdout)), /\nrepo: server\n/);
		const defaulted = w.pending(['add', 'question', 'Which one?', '--body', QUESTION_BODY]);
		assert.equal(defaulted.status, 0, defaulted.stderr);
		assert.equal(w.store().readItem(idOf(defaulted.stdout))?.repo, 'fe');
		const outside = w.pending(['add', 'question', 'From outside', '--body', QUESTION_BODY], w.root);
		assert.equal(w.store().readItem(idOf(outside.stdout))?.repo, undefined);
		assert.doesNotMatch(w.item(idOf(outside.stdout)), /repo:/);
		const listed = w.pending(['list']).stdout.split('\n');
		assert.ok(listed.some((line) => line.includes('Look at this') && line.includes('  repo server')));
		assert.ok(listed.some((line) => line.includes('From outside') && !line.includes('repo ')));
	});

	test('refuses a name the project does not list, in the exact wording', () => {
		const w = world('refuse');
		const refused = w.add(['--repo', 'web']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /--repo: repo web is not one of project terra's repos: workspace, fe, server/);
		assert.deepEqual(w.store().scanWithArchive(), []);
	});

	test('a project with no repos stores nothing and refuses --repo', () => {
		const w = world('plain', { listRepos: false });
		const added = w.add([]);
		assert.equal(added.status, 0, added.stderr);
		assert.doesNotMatch(w.item(idOf(added.stdout)), /repo:/);
		const refused = w.add(['--repo', 'fe']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /--repo: project terra lists no repos: --repo needs a project with repos/);
	});

	test('--commits is checked in the item\'s repo, not the session\'s', () => {
		const w = world('commits');
		const sha = w.commit('server', 'api.ts', 'export const api = 1;\n');
		w.commit('fe', 'ui.ts', 'export const ui = 1;\n');
		const wrong = w.add(['--commits', sha]);
		assert.equal(wrong.status, 2, 'the session is in fe, which has no such commit');
		assert.match(wrong.stderr, /--commits: commit [0-9a-f]+ does not exist/);
		const right = w.add(['--commits', sha.slice(0, 8), '--repo', 'server']);
		assert.equal(right.status, 0, right.stderr);
		assert.equal(w.store().readItem(idOf(right.stdout))?.commits, sha, 'stored as the full sha');
		const fromServer = w.add(['--commits', sha], 'server');
		assert.equal(fromServer.status, 0, 'the default is the session\'s repo');
		assert.equal(w.store().readItem(idOf(fromServer.stdout))?.repo, 'server');
	});

	test('--worktree saves the uncommitted diff of the item\'s repo', () => {
		const w = world('worktree');
		w.commit('server', 'api.ts', 'export const api = 1;\n');
		writeFileSync(path.join(w.repos.server, 'api.ts'), 'export const api = 2;\n');
		const fromFe = w.add(['--worktree']);
		assert.notEqual(fromFe.status, 0, 'fe has no commit and no changes');
		const saved = w.add(['--worktree', '--repo', 'server']);
		assert.equal(saved.status, 0, saved.stderr);
		const diff = path.join(w.planRoot, 'attachments', idOf(saved.stdout), 'worktree.diff');
		assert.ok(existsSync(diff));
		assert.match(readFileSync(diff, 'utf8'), /\+export const api = 2;/);
	});
});

describe('pending.ts edit --repo', () => {
	test('changes the repo; --commits without --repo reads in the item\'s own repo', () => {
		const w = world('edit');
		const sha = w.commit('server', 'api.ts', 'export const api = 1;\n');
		const id = idOf(w.add(['--repo', 'server']).stdout);
		const linked = w.pending(['edit', id, '--commits', sha]);
		assert.equal(linked.status, 0, linked.stderr);
		assert.equal(w.store().readItem(id)?.commits, sha);
		assert.equal(w.store().readItem(id)?.repo, 'server', 'an edit keeps the repo');
		const plainId = idOf(w.add(['--repo', 'server']).stdout);
		const moved = w.pending(['edit', plainId, '--repo', 'fe']);
		assert.equal(moved.status, 0, moved.stderr);
		assert.match(moved.stdout, /changed: repo fe/);
		assert.equal(w.store().readItem(plainId)?.repo, 'fe');
		const refused = w.pending(['edit', plainId, '--repo', 'web']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /--repo: repo web is not one of project terra's repos/);
		assert.equal(w.store().readItem(plainId)?.repo, 'fe');
	});

	test('a repo change on an item with commits needs them given again, read in the new repo', () => {
		const w = world('edit-move');
		const sha = w.commit('server', 'api.ts', 'export const api = 1;\n');
		const feSha = w.commit('fe', 'ui.ts', 'export const ui = 1;\n');
		const id = idOf(w.add(['--repo', 'server', '--commits', sha]).stdout);
		const refused = w.pending(['edit', id, '--repo', 'fe']);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /--repo changes the item's repo: give --commits or --worktree again, read in fe/);
		assert.equal(w.store().readItem(id)?.repo, 'server', 'nothing changed');
		const wrongRepo = w.pending(['edit', id, '--repo', 'fe', '--commits', sha]);
		assert.equal(wrongRepo.status, 2, 'the old commit does not exist in fe');
		const moved = w.pending(['edit', id, '--repo', 'fe', '--commits', feSha]);
		assert.equal(moved.status, 0, moved.stderr);
		assert.deepEqual([w.store().readItem(id)?.repo, w.store().readItem(id)?.commits], ['fe', feSha]);
		const sameRepo = w.pending(['edit', id, '--repo', 'fe', '--title', 'Renamed']);
		assert.equal(sameRepo.status, 0, 'naming the repo it already has changes nothing');
	});

	test('an item with no commits moves repo freely, and --repo "" clears it like plan.ts task edit', () => {
		const w = world('edit-clear');
		const id = idOf(w.add(['--repo', 'server']).stdout);
		assert.equal(w.pending(['edit', id, '--repo', 'fe']).status, 0);
		const cleared = w.pending(['edit', id, '--repo', '']);
		assert.equal(cleared.status, 0, cleared.stderr);
		assert.equal(w.store().readItem(id)?.repo, undefined);
		assert.doesNotMatch(w.item(id), /repo:/);
	});

	test('an item whose repo is no longer listed refuses --commits and --worktree instead of reading them in the home', () => {
		const w = world('edit-unlisted');
		const homeSha = w.commit('workspace', 'readme.md', 'home\n');
		const id = idOf(w.add(['--repo', 'server']).stdout);
		const file = path.join(w.data, 'projects', 'terra', 'project.json');
		const project = JSON.parse(readFileSync(file, 'utf8')) as { repos: { name: string }[] };
		writeFileSync(file, JSON.stringify({ ...project, repos: project.repos.filter((repo) => repo.name !== 'server') }));
		const refused = w.pending(['edit', id, '--commits', homeSha]);
		assert.equal(refused.status, 2);
		assert.match(refused.stderr, /repo server is not one of this project's repos any more/);
		assert.equal(w.store().readItem(id)?.commits, '');
	});
});

