// Collecting an attempt: the changes between two snapshots, the data copy without chat-host sockets and SQLite caches, the changed project files
// a check reads (capped), the session slug, removing only the session's own transcript when `claude purge` leaves it, and refusing to delete a
// folder that is not a sandbox.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { PROJECT_FILE_MAX_BYTES, createCheckContext } from '../../../src/addons/harness-eval/check-context.ts';
import { claudeProjectsDir, copyDataFolder, copyProjectChanges, removeSandbox, removeSessionFiles, sessionSlug, snapshotTree, treeChanges } from '../../../src/addons/harness-eval/collect.ts';
import { createSandbox } from '../../../src/addons/harness-eval/sandbox.ts';

const root = mkdtempSync(path.join(tmpdir(), 'he-collect-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}

describe('snapshots and copies', () => {
	test('treeChanges lists added, modified and removed files', () => {
		const before = new Map([['a', '1'], ['b', '2'], ['c', '3']]);
		const after = new Map([['a', '1'], ['b', '9'], ['d', '4']]);
		assert.deepEqual(treeChanges(before, after), { added: ['d'], modified: ['b'], removed: ['c'] });
	});

	test('the data copy leaves out the chat hosts and the SQLite caches', () => {
		const data = path.join(root, 'data-src');
		write(path.join(data, 'plans', 'p', 'plan.json'), '{}');
		write(path.join(data, 'plans', 'p', 'dashboard.db'), 'x');
		write(path.join(data, 'plans', 'p', 'dashboard.db-wal'), 'x');
		write(path.join(data, '.runtime', 'chat-hosts', 'plan:p.json'), '{}');
		write(path.join(data, '.runtime', 'sessions.json'), '{}');
		const copy = path.join(root, 'data-copy');
		copyDataFolder(data, copy);
		assert.deepEqual([...snapshotTree(copy).keys()].sort(), ['.runtime/sessions.json', 'plans/p/plan.json']);
	});

	test('changed project files are copied (capped) and read through projectFile; projectFiles lists every changed path', () => {
		const project = path.join(root, 'project');
		write(path.join(project, 'README.md'), 'new readme\n');
		write(path.join(project, 'src', 'big.txt'), 'x'.repeat(PROJECT_FILE_MAX_BYTES + 10));
		const changes = { added: ['README.md', 'src/big.txt'], modified: [], removed: ['old.ts'] };
		const copy = path.join(root, 'project-copy');
		copyProjectChanges(project, changes, copy);
		const context = createCheckContext({ dataDir: path.join(root, 'none'), transcript: { toolCalls: [], hookEvents: [], finalMessage: '', sessionId: '' }, projectDir: copy, projectChanged: ['README.md', 'old.ts', 'src/big.txt'] });
		assert.equal(context.projectFile('README.md'), 'new readme\n');
		assert.equal(context.projectFile('src/big.txt')?.length, PROJECT_FILE_MAX_BYTES);
		assert.equal(context.projectFile('old.ts'), null);
		assert.equal(context.projectFile('../project/README.md'), null, 'nothing outside the copy');
		assert.deepEqual(context.projectFiles(), ['README.md', 'old.ts', 'src/big.txt']);
	});
});

describe('session files', () => {
	test('the slug is the real path with every non-alphanumeric character turned into -', () => {
		assert.equal(sessionSlug('/no/such/dir_x.y'), '-no-such-dir-x-y');
	});

	const ID = '11111111-1111-4111-8111-111111111111';
	const OTHER = '22222222-2222-4222-8222-222222222222';
	test('when purge fails, only the session\'s own file and folder are deleted', () => {
		const sandbox = createSandbox();
		const project = sandbox.project;
		const env = { CLAUDE_CONFIG_DIR: path.join(root, 'claude-config'), PATH: process.env.PATH };
		const slugDir = path.join(claudeProjectsDir(env), sessionSlug(project));
		write(path.join(slugDir, `${ID}.jsonl`), '{}');
		write(path.join(slugDir, ID, 'subagents', 'a.jsonl'), '{}');
		write(path.join(slugDir, `${OTHER}.jsonl`), '{}');
		const result = removeSessionFiles({ binary: '/usr/bin/false', env, project, sessionId: ID });
		removeSandbox(sandbox.root);
		assert.equal(result.purged, false);
		assert.deepEqual(result.removed, [path.join(slugDir, `${ID}.jsonl`), path.join(slugDir, ID)]);
		assert.ok(existsSync(path.join(slugDir, `${OTHER}.jsonl`)), 'another session is left alone');
	});

	test('a session id that is no UUID, or a project outside a runner sandbox (a tampered run.json on clean), is refused', () => {
		const sandbox = createSandbox();
		const env = { CLAUDE_CONFIG_DIR: path.join(root, 'claude-config'), PATH: process.env.PATH };
		assert.throws(() => removeSessionFiles({ binary: '/usr/bin/false', env, project: sandbox.project, sessionId: '../../../important' }), /is not a session id/);
		assert.throws(() => removeSessionFiles({ binary: '/usr/bin/false', env, project: path.join(root, 'project'), sessionId: ID }), /not a harness eval sandbox's project/);
		removeSandbox(sandbox.root);
	});

	test('removeSandbox refuses a symlink named like a sandbox, and leaves its target\'s permissions alone', () => {
		const target = path.join(root, 'someone-elses');
		mkdirSync(target, { mode: 0o700 });
		const link = path.join(realpathSync(tmpdir()), `harness-eval-sandbox-link${process.pid}`);
		symlinkSync(target, link);
		try {
			assert.throws(() => removeSandbox(link), /not a folder this user owns/);
			assert.equal(statSync(target).mode & 0o777, 0o700);
		} finally {
			rmSync(link, { force: true });
		}
	});

	test('removeSandbox refuses a folder this runner did not make', () => {
		assert.throws(() => removeSandbox(root), /not a harness eval sandbox/);
		assert.ok(existsSync(root));
	});
});
