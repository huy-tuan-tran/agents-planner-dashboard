// A project's Brainstorm workspace (`<data folder>/projects/<id>/brainstorm/temp/`, specs/addons/chat-engine.md, "The Brainstorm workspace") is local only on every
// dashboard: the single-repo init prints its ignore line, and the project mode (one repo or several) excludes the home repo's whole data folder, so a file in it never
// shows in `git status`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'bun:test';
import { ensureBrainstormWorkspace } from '@agent-planner/core/storage/brainstorm-workspace.ts';
import { initProjectWorld } from '@agent-planner/test-support/init-project-world.ts';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const clean of cleanups.splice(0)) clean();
});

const git = (cwd: string, ...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

test('single-repo init prints the workspace line, and a file in the workspace never shows in git status', () => {
	const project = mkdtempSync(path.join(tmpdir(), 'brainstorm-workspace-gitignore-'));
	cleanups.push(() => rmSync(project, { recursive: true, force: true }));
	assert.equal(git(project, 'init', '-q').status, 0);
	const init = spawnSync(process.execPath, [path.join(repoRoot, 'apps', 'cli', 'init.ts'), project], { encoding: 'utf8' });
	assert.equal(init.status, 0, init.stderr);
	const printed = init.stdout.split('.gitignore lines to add (project root):\n')[1]?.split('\n\n')[0] ?? '';
	const lines = printed.split('\n').map((line) => line.trim()).filter(Boolean);
	assert.ok(lines.includes('.agents/dashboard/projects/*/brainstorm/'), init.stdout);
	writeFileSync(path.join(project, '.gitignore'), `${lines.join('\n')}\n`);
	const workspace = ensureBrainstormWorkspace(path.join(project, '.agents', 'dashboard'), 'some-project');
	assert.ok(workspace.endsWith(path.join('projects', 'some-project', 'brainstorm', 'temp')), workspace);
	writeFileSync(path.join(workspace, 'mockup.html'), '<p>x</p>');
	const status = git(project, 'status', '--porcelain', '--untracked-files=all');
	assert.deepEqual(status.stdout.trim().split('\n'), ['?? .gitignore']);
});

for (const names of [['workspace'], ['workspace', 'fe', 'server', 'design']] as const) {
	test(`project mode over ${names.length} repo(s) keeps the workspace out of the home repo`, () => {
		const w = initProjectWorld('brainstorm-workspace-gitignore');
		cleanups.push(w.remove);
		const run = w.init(w.projectArgs('terra', { names }));
		assert.equal(run.status, 0, run.stderr);
		const workspace = ensureBrainstormWorkspace(w.data, 'terra');
		writeFileSync(path.join(workspace, 'shot.png'), 'x');
		const ignored = git(w.repos.workspace, 'check-ignore', '-q', '--', '.agents/dashboard/projects/terra/brainstorm/temp/shot.png');
		assert.equal(ignored.status, 0, 'the workspace file is ignored by the home repo');
		const status = git(w.repos.workspace, 'status', '--porcelain', '--untracked-files=all');
		assert.ok(!status.stdout.includes('brainstorm'), status.stdout);
	});
}
