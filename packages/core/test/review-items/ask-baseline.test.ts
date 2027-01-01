// The repo baseline a pickup records for an ask, and the refusal an answer gets once it differs (specs/core/data-and-inbox.md, "Brainstorm").
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { baselineProblem, repoBaseline } from '../../src/integrations/ask-baseline.ts';

const root = mkdtempSync(path.join(tmpdir(), 'ask-baseline-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const repo = path.join(root, 'repo');
const data = path.join(repo, '.agents', 'dashboard');
mkdirSync(data, { recursive: true });
const git = (...args: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
git('init', '-q');
writeFileSync(path.join(repo, 'a.txt'), 'one\n');
git('add', 'a.txt');
git('commit', '-q', '-m', 'init');

test('the baseline is HEAD and a digest of the working tree, unchanged by the data folder inside the repo, changed by an edit, an untracked file or a commit', () => {
	const first = repoBaseline(repo, data);
	assert.match(first, /^[0-9a-f]{40} [0-9a-f]{16}$/);
	writeFileSync(path.join(data, 'trace.jsonl'), 'a line the CLIs wrote\n');
	assert.equal(repoBaseline(repo, data), first, 'the data folder is left out of the status');
	writeFileSync(path.join(repo, 'a.txt'), 'two\n');
	const edited = repoBaseline(repo, data);
	assert.notEqual(edited, first);
	assert.equal(first.split(' ')[0], edited.split(' ')[0], 'same HEAD, different status');
	writeFileSync(path.join(repo, 'b.txt'), 'untracked\n');
	assert.notEqual(repoBaseline(repo, data), edited, 'an untracked file');
	git('commit', '-q', '-am', 'second');
	assert.notEqual(repoBaseline(repo, data).split(' ')[0], first.split(' ')[0]);
});

test('a folder that is not a git checkout has the placeholder baseline, which matches itself', () => {
	const plain = path.join(root, 'plain');
	mkdirSync(plain);
	assert.equal(repoBaseline(plain, path.join(root, 'data')), 'none none');
});

test('an answer is refused with no recorded pickup or a different state, and passes on the same one', () => {
	assert.match(baselineProblem({ recorded: undefined, now: 'a b' }) ?? '', /no baseline recorded.*pending\.ts pickup/);
	const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
	assert.equal(baselineProblem({ recorded: `${a} 0123456789abcdef`, now: `${a} 0123456789abcdef` }), null);
	assert.match(baselineProblem({ recorded: `${a} 0123456789abcdef`, now: `${b} 0123456789abcdef` }) ?? '', /HEAD aaaaaaaaa -> bbbbbbbbb/);
	assert.match(baselineProblem({ recorded: `${a} 0123456789abcdef`, now: `${a} fedcba9876543210` }) ?? '', /working tree/);
});
