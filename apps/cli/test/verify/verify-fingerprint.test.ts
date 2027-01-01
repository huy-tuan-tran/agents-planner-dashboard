// The code fingerprint a verify task compares between rounds: a fix changes it (a tracked edit, a new file, a commit, a plan doc), the files
// plan.ts itself rewrites do not, and outside git there is none.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import { codeFingerprint } from '../../src/verify-fingerprint.ts';

const scratch = mkdtempSync(path.join(tmpdir(), 'verify-fingerprint-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// The user's own git config (commit signing, hooks) never applies here: a signing prompt would hang the commit.
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(scratch, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };

function gitRepo(name: string): string {
	const root = path.join(scratch, name);
	mkdirSync(path.join(root, 'src'), { recursive: true });
	writeFileSync(path.join(root, 'src', 'cart.ts'), 'export const total = 1;\n');
	const git = (...args: string[]) => assert.equal(spawnSync('git', ['-C', root, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { env: gitEnv }).status, 0, args.join(' '));
	git('init', '-q');
	git('add', '.');
	git('commit', '-qm', 'start');
	return root;
}

test('a tracked edit, a new file and a plan doc change it; the files plan.ts rewrites do not', () => {
	const root = gitRepo('repo');
	const data = path.join(root, '.agents', 'dashboard');
	const docs = path.join(data, 'plans', 'p', 'docs');
	mkdirSync(docs, { recursive: true });
	const planMarkdown = path.join(root, '.agents', 'plans', 'p.md');
	mkdirSync(path.dirname(planMarkdown), { recursive: true });
	const fingerprint = () => codeFingerprint({ repoRoot: root, exclude: [data, planMarkdown], docsDir: docs });

	const start = fingerprint();
	assert.match(start ?? '', /^[0-9a-f]{16}$/);
	assert.equal(fingerprint(), start, 'stable');

	writeFileSync(path.join(data, 'plans', 'p', 'plan.json'), '{"tasks":[]}');
	writeFileSync(planMarkdown, '# plan\n');
	writeFileSync(path.join(docs, 'plan-status.md'), 'generated');
	assert.equal(fingerprint(), start, 'the data folder, the plan markdown and the generated status doc are left out');

	writeFileSync(path.join(root, 'src', 'cart.ts'), 'export const total = 2;\n');
	const edited = fingerprint();
	assert.notEqual(edited, start, 'a tracked edit');

	writeFileSync(path.join(root, 'src', 'new.ts'), 'export {};\n');
	const added = fingerprint();
	assert.notEqual(added, edited, 'an untracked file');

	writeFileSync(path.join(docs, 'findings.md'), '# Findings\n');
	const documented = fingerprint();
	assert.notEqual(documented, added, 'a plan doc');

	const nested = path.join(root, '.claude', 'worktrees', 'agent-1');
	mkdirSync(nested, { recursive: true });
	assert.equal(spawnSync('git', ['-C', nested, 'init', '-q'], { env: gitEnv }).status, 0);
	writeFileSync(path.join(nested, 'x.ts'), 'export {};\n');
	assert.equal(fingerprint(), documented, 'a nested repository or worktree (a subagent\'s) is not this project\'s work');
	// A dozen git calls: slow when the whole suite runs in parallel.
}, 30_000);

test('outside a git checkout there is no fingerprint', () => {
	const plain = path.join(scratch, 'plain');
	mkdirSync(plain, { recursive: true });
	assert.equal(codeFingerprint({ repoRoot: plain, exclude: [], docsDir: null }), null);
});
