// The library is local only: init.ts prints the gitignore line for .agents/dashboard/library/, and with that line in place a saved item,
// its contexts, feedback and the index never show in `git status`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import { appendFeedback, contextKey, libraryPaths, writeContexts, writeNewLibraryItem } from '@agent-planner/core/storage/library.ts';
import { openLibraryIndex } from '@agent-planner/core/storage/library-index.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const project = mkdtempSync(path.join(tmpdir(), 'library-gitignore-'));
afterAll(() => rmSync(project, { recursive: true, force: true }));

test('init.ts prints the library line, and a saved item never shows in git status', () => {
	const git = (...args: string[]) => spawnSync('git', args, { cwd: project, encoding: 'utf8' });
	// A project is a git checkout before init.ts runs, so init.ts can keep its skill links out of git (.git/info/exclude).
	assert.equal(git('init', '-q').status, 0);
	const init = spawnSync(process.execPath, [path.join(repoRoot, 'apps', 'cli', 'init.ts'), project], { encoding: 'utf8' });
	assert.equal(init.status, 0, init.stderr);
	const printed = init.stdout.split('.gitignore lines to add (project root):\n')[1]?.split('\n\n')[0] ?? '';
	const lines = printed.split('\n').map((line) => line.trim()).filter(Boolean);
	assert.ok(lines.includes('.agents/dashboard/library/'), init.stdout);

	writeFileSync(path.join(project, '.gitignore'), `${lines.join('\n')}\n`);
	const paths = libraryPaths(path.join(project, '.agents', 'dashboard'));
	writeNewLibraryItem(paths, { id: 'local-note', kind: 'note', title: 'Local note', body: 'only on this machine' });
	writeContexts(paths, 'local-note', { [contextKey({ title: 'Local note', summary: '', headingPath: '', text: 'only on this machine' })]: 'ctx' });
	appendFeedback(paths, { at: 'now', search: 's', query: 'q', item: 'local-note', itemVersion: 'v', model: 'm', verdict: 'useful', by: 'agent', session: 's' });
	openLibraryIndex(paths).close();

	const status = git('status', '--porcelain', '--untracked-files=all');
	assert.equal(status.status, 0, status.stderr);
	assert.deepEqual(status.stdout.trim().split('\n'), ['?? .gitignore']);
});
