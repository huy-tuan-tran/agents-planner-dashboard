// changesOfRefs reads the commits in the folder it is given: two repos hold different histories, and a sha is found only in its own repo.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { parseCommitRefs } from '@agent-planner/core/domain/commit-refs.ts';
import { changesOfRefs, commitInfo, commitsSinceInRepos } from '../../src/code-diff/git-read.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'git-read-repos-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(scratch, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };

function repoWithCommit(name: string, file: string, text: string): { folder: string; sha: string } {
	const folder = path.join(scratch, name);
	mkdirSync(folder, { recursive: true });
	const git = (...args: string[]) => {
		const run = spawnSync('git', ['-C', folder, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: gitEnv });
		assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
		return run.stdout.trim();
	};
	git('init', '-q');
	writeFileSync(path.join(folder, file), text);
	git('add', '-A');
	git('commit', '-qm', `${name} commit`);
	return { folder, sha: git('rev-parse', 'HEAD') };
}

const fe = repoWithCommit('fe', 'app.tsx', 'export {};\n');
const server = repoWithCommit('server', 'main.go', 'package main\n');
const refsOf = (sha: string) => {
	const parsed = parseCommitRefs(sha);
	assert.ok(parsed.ok);
	return parsed.refs;
};

describe('changesOfRefs in a given repo', () => {
	test('a commit is read in the repo it was made in', async () => {
		const changes = await changesOfRefs(refsOf(fe.sha), fe.folder);
		assert.deepEqual(changes.commits.map((commit) => commit.subject), ['fe commit']);
		assert.deepEqual(changes.files.map((file) => file.path), ['app.tsx']);
		assert.deepEqual(changes.problems, []);
	});

	test('the same sha in another repo is reported as missing, not read from the wrong repo', async () => {
		const changes = await changesOfRefs(refsOf(fe.sha), server.folder);
		assert.deepEqual([changes.files, changes.commits], [[], []]);
		assert.match(changes.problems.join('\n'), /is not in this repository/);
	});

	test('commitInfo answers per folder', async () => {
		assert.equal((await commitInfo(server.sha, server.folder))?.subject, 'server commit');
		assert.equal(await commitInfo(server.sha, fe.folder), null);
	});
});

describe('commitsSinceInRepos', () => {
	const repos = [{ name: 'fe', path: fe.folder }, { name: 'server', path: server.folder }];

	test('every repo is read in its own folder and its commits carry the repo name, in the order of the list', async () => {
		const commits = await commitsSinceInRepos('2000-01-01T00:00:00.000Z', repos);
		assert.deepEqual(commits.map((commit) => [commit.repo, commit.subject]), [['fe', 'fe commit'], ['server', 'server commit']]);
	});

	test('a start after every commit lists none, and a bad start date lists none', async () => {
		assert.deepEqual(await commitsSinceInRepos('2099-01-01T00:00:00.000Z', repos), []);
		assert.deepEqual(await commitsSinceInRepos('not a date', repos), []);
	});

	test('a repo folder that is gone is skipped, the others still answer', async () => {
		const commits = await commitsSinceInRepos('2000-01-01T00:00:00.000Z', [{ name: 'gone', path: path.join(scratch, 'gone') }, ...repos]);
		assert.deepEqual(commits.map((commit) => commit.repo), ['fe', 'server']);
	});
});
