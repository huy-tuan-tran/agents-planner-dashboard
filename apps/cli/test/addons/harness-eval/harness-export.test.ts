// The harness export of a scratch git repo: what git would commit is copied (tracked, and untracked but not ignored), the git-ignored cases
// never are, and neither is an evals path git does list; the fingerprint is stable for the same content and moves with it, and an export with
// the same fingerprint is reused.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, test } from 'bun:test';
import { exportHarness, exportedPaths, runFingerprint } from '../../../src/addons/harness-eval/harness.ts';

const root = mkdtempSync(path.join(tmpdir(), 'he-export-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const repo = path.join(root, 'repo');
const cache = path.join(root, 'cache');

function write(relative: string, text: string): void {
	const file = path.join(repo, relative);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}
const git = (...args: string[]) => {
	const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
	assert.equal(result.status, 0, result.stderr);
};

mkdirSync(repo, { recursive: true });
git('init', '-q');
write('.gitignore', 'skills/*/evals/\nbuild/\n');
write('skills/agent-planner/SKILL.md', '# skill\n');
write('skills/agent-planner/references/playbook.md', '## 1. Orient\n');
write('skills/agent-planner/evals/case-1/case.yaml', 'name: case-1\n');
write('skills/agent-planner/evals/case-1/graders/01.md', 'secret grader\n');
write('specs/core/workflow.md', '# workflow\n');
write('src/tracked.ts', 'export {};\n');
write('build/out.js', 'ignored\n');
git('add', '.gitignore', 'skills/agent-planner/SKILL.md', 'specs/core/workflow.md', 'src/tracked.ts');
// A case folder git does list (force-added) still never reaches the export.
write('skills/other/evals/forced.md', 'forced grader\n');
git('add', '-f', 'skills/other/evals/forced.md');
write('notes/untracked.md', 'untracked, not ignored\n');

describe('exportHarness', () => {
	test('copies tracked and untracked-not-ignored files, never an evals path or an ignored file', () => {
		const paths = exportedPaths(repo);
		assert.deepEqual(paths, ['.gitignore', 'notes/untracked.md', 'skills/agent-planner/SKILL.md', 'skills/agent-planner/references/playbook.md', 'specs/core/workflow.md', 'src/tracked.ts']);
		const exported = exportHarness(repo, cache);
		assert.equal(exported.reused, false);
		assert.ok(exported.dir.endsWith(path.join('harness', exported.fingerprint)));
		assert.equal(readFileSync(path.join(exported.dir, 'skills/agent-planner/SKILL.md'), 'utf8'), '# skill\n');
		assert.ok(!existsSync(path.join(exported.dir, 'skills/agent-planner/evals')));
		assert.ok(!existsSync(path.join(exported.dir, 'skills/other/evals')));
		assert.ok(!existsSync(path.join(exported.dir, 'build')));
		assert.ok(!Object.keys(exported.files).some((file) => file.includes('/evals/')), 'no evals path among the harness files');
		assert.deepEqual(Object.keys(exported.files).sort(), ['skills/agent-planner/SKILL.md', 'skills/agent-planner/references/playbook.md', 'specs/core/workflow.md']);
		assert.match(exported.files['specs/core/workflow.md'] ?? '', /^[0-9a-f]{64}$/);
	});

	test('the same content reuses the export; a changed harness file gives a new fingerprint and names the file', () => {
		const first = exportHarness(repo, cache);
		const again = exportHarness(repo, cache);
		assert.equal(again.reused, true);
		assert.equal(again.fingerprint, first.fingerprint);
		write('skills/agent-planner/SKILL.md', '# skill, edited\n');
		const edited = exportHarness(repo, cache);
		assert.notEqual(edited.fingerprint, first.fingerprint);
		assert.equal(edited.reused, false);
		const changed = Object.keys(edited.files).filter((file) => edited.files[file] !== first.files[file]);
		assert.deepEqual(changed, ['skills/agent-planner/SKILL.md']);
		assert.equal(readFileSync(path.join(first.dir, 'skills/agent-planner/SKILL.md'), 'utf8'), '# skill\n', 'the earlier export is left as it was');
	});

	test('work a session never reaches (the server, the pages, tests, the harness-eval skill) leaves the fingerprint alone; shared code moves it', () => {
		const first = exportHarness(repo, cache);
		for (const file of ['apps/server/src/router.ts', 'apps/web/ui/app.ts', 'e2e/x/a.test.ts', 'packages/core/test/x/b.test.ts', 'skills/harness-eval/SKILL.md']) write(file, `// ${file}\n`);
		assert.equal(exportHarness(repo, cache).fingerprint, first.fingerprint);
		write('packages/core/src/domain/rule.ts', '// a rule the CLIs import\n');
		assert.notEqual(exportHarness(repo, cache).fingerprint, first.fingerprint, 'code the CLIs and hooks run is part of what a session meets');
	});

	test('a run\'s fingerprint carries its variant, so two variants are never pooled', () => {
		assert.notEqual(runFingerprint('abc', 'current'), runFingerprint('abc', 'without-skill'));
	});
});
