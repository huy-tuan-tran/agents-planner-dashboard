// What `test:changed` selects and why (test/runner/deps.ts selectFor, select.ts planChanged and changedFiles): each selected test has a reason that ties
// it to a changed file; docs select only the tests that read them; code selects the tests that import it; a full unit run needs a reason from the
// fixed list (the runner or its config changed, --full); code no test reaches selects nothing instead of widening the run. The runner's own command line is e2e/core/changed-runner.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, test } from 'bun:test';
import { PAYLOAD_E2E_TESTS } from '../runner/deps.ts';
import { e2eTestsOf, unitTestsOf } from '../runner/groups.ts';
import { changedFiles, givenFiles, planChanged } from '../runner/select.ts';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scratch: string[] = [];
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A small repo with a real import graph: test/core/a.test.ts -> src/a.ts -> src/deep.ts; src/orphan.ts and ui/Box.svelte nothing reaches. */
function project(files: Record<string, string> = {}): string {
	const dir = mkdtempSync(path.join(os.tmpdir(), 'changed-selection-'));
	scratch.push(dir);
	const all: Record<string, string> = {
		'tsconfig.base.json': '{"compilerOptions":{"paths":{}}}',
		'test/core/a.test.ts': "import './../../src/a.ts';\n",
		'test/core/layout.test.ts': "readFileSync('public/style.css');\n",
		'src/a.ts': "import './deep.ts';\n",
		'src/deep.ts': 'export {};\n',
		'src/orphan.ts': 'export {};\n',
		'ui/Box.svelte': '<script lang="ts">import "../src/a.ts";</script>\n',
		'public/style.css': 'body {}\n',
		...files,
	};
	for (const [file, text] of Object.entries(all)) {
		mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
		writeFileSync(path.join(dir, file), text);
	}
	return dir;
}

const reasonOf = (plan: ReturnType<typeof planChanged>, test: string) => plan.tests.get(test)?.text;

test('code selects the tests that import it, directly or through other files, each with that reason', () => {
	const dir = project();
	const plan = planChanged(dir, ['src/deep.ts']);
	assert.deepEqual([...plan.tests.keys()], ['test/core/a.test.ts']);
	assert.equal(reasonOf(plan, 'test/core/a.test.ts'), 'imports src/deep.ts through 2 steps');
	assert.equal(reasonOf(planChanged(dir, ['src/a.ts']), 'test/core/a.test.ts'), 'imports src/a.ts');
	assert.equal(planChanged(dir, ['src/a.ts']).full, null);
});

test('a .svelte file is in the import graph, and a file a test reads by name selects that test', () => {
	const dir = project();
	assert.equal(reasonOf(planChanged(dir, ['public/style.css']), 'test/core/layout.test.ts'), 'reads public/style.css');
	assert.equal(planChanged(dir, ['ui/Box.svelte']).tests.size, 0, 'no test imports or reads the component: it selects nothing, and asks for no wider run');
	assert.equal(planChanged(dir, ['ui/Box.svelte']).full, null);
});

test('a changed test file runs itself, and keeps that reason when its own code changed too', () => {
	const dir = project();
	const plan = planChanged(dir, ['src/a.ts', 'test/core/a.test.ts']);
	assert.equal(reasonOf(plan, 'test/core/a.test.ts'), 'a changed unit test runs itself');
});

test('documentation selects no test by itself, so a docs-only change selects nothing and needs no full run', () => {
	const plan = planChanged(repo, ['AGENTS.md', 'apps/web/AGENTS.md', 'skills/repo-specs/SKILL.md', 'specs/decisions.md']);
	assert.equal(plan.full, null);
	assert.deepEqual([...plan.tests.keys()], ['test/core/specs-commands.test.ts'], 'only the check that reads specs/ and skills/ docs');
	const guides = planChanged(repo, ['AGENTS.md', 'apps/web/AGENTS.md', 'test/AGENTS.md', 'packages/core/AGENTS.md']);
	assert.equal(guides.tests.size, 0, 'an agent guide is read by no test');
});

test('a doc a test reads selects that test, with the reason', () => {
	const plan = planChanged(repo, ['specs/core/testing.md', 'specs/addons/library.md']);
	assert.equal(reasonOf(plan, 'test/core/specs-commands.test.ts'), 'reads the doc specs/core/testing.md');
	assert.equal(reasonOf(plan, 'test/library/specs.test.ts'), 'reads the doc specs/addons/library.md');
});

test('the 14 files of the apd-detail-expanded merge select only the web docs and chat-view tests plus the docs-command check, not 96 files', () => {
	const files = [
		'AGENTS.md', 'apps/web/public/style.css', 'apps/web/test/docs/doc-blocks.test.ts', 'apps/web/test/docs/section-fold-layout.test.ts', 'apps/web/ui/chat/chat-view.ts', 'apps/web/ui/docs/DocBody.svelte',
		'apps/web/ui/docs/MarkdownBlock.svelte', 'apps/web/ui/docs/doc-blocks.ts', 'apps/web/ui/docs/doc-state.svelte.ts', 'specs/addons/autopilot.md', 'specs/core/code-diff.md', 'specs/core/data-and-inbox.md',
		'specs/core/testing.md', 'specs/decisions.md',
	];
	const plan = planChanged(repo, files);
	assert.equal(plan.full, null);
	// This file names style.css and the other paths above, so the by-name reader rule selects it too: leave it out of the count.
	// The merge-run test also names style.css (as a sample page path for pageFilesOf), so the by-name reader rule selects it: leave it out too.
	// The conflict-marker tests name style.css too (as the file a stray marker once broke).
	const tests = [...plan.tests.keys()].filter((test) => test !== 'test/core/changed-selection.test.ts' && !test.endsWith('/autopilot-merge-run.test.ts') && !test.endsWith('/conflict-markers.test.ts') && !test.endsWith('/merge-cli.test.ts'));
	assert.ok(tests.length <= 35, `${tests.length} test files, was 96 before the import graph came first`);
	for (const test of tests) assert.ok(test.startsWith('apps/web/test/') || ['test/core/specs-commands.test.ts', 'test/core/workspace-boundaries.test.ts', 'test/core/groups.test.ts'].includes(test), `${test} is outside apps/web/test: ${reasonOf(plan, test)}`);
	assert.ok(tests.includes('apps/web/test/docs/doc-blocks.test.ts') && tests.includes('apps/web/test/main-session/chat-view.test.ts'));
	assert.ok(tests.includes('apps/web/test/main-session/chat-screen-layout.test.ts'), 'a layout test that reads style.css');
});

test('a test that scans a source folder without importing it is selected by a change under that folder, with the reason; docs still select nothing', () => {
	const plan = planChanged(repo, ['apps/web/ui/review/x.svelte']);
	assert.equal(reasonOf(plan, 'apps/web/test/core/dashboard-urls.test.ts'), 'scans apps/web/ui, which holds apps/web/ui/review/x.svelte');
	assert.ok(reasonOf(plan, 'test/core/workspace-boundaries.test.ts')?.startsWith('scans apps'));
	assert.equal(plan.full, null);
	assert.equal(planChanged(repo, ['apps/web/ui/review/README.md', 'apps/web/AGENTS.md']).tests.size, 0, 'a doc is no source');
	assert.equal(planChanged(repo, ['apps/server/src/x.ts']).tests.has('apps/web/test/core/dashboard-urls.test.ts'), false, 'only the folders it scans');
});

test('a changed, new or moved test file, unit or e2e, selects the repo-rule tests with the reason', () => {
	for (const file of ['e2e/core/new-flow.test.ts', 'packages/core/test/main-session/new-one.test.ts', 'apps/web/test/core/moved.test.ts']) {
		const plan = planChanged(repo, [file]);
		assert.equal(plan.full, null);
		for (const rule of ['test/core/groups.test.ts', 'test/core/workspace-boundaries.test.ts']) {
			assert.match(reasonOf(plan, rule) ?? '', /^a test file changed \(.*\): repo-rule test/, `${rule} for ${file}`);
		}
	}
	assert.equal(planChanged(repo, ['apps/server/src/x.ts']).tests.has('test/core/groups.test.ts'), false, 'code alone does not select it');
});

test('a packages/core change selects the tests that import it across workspaces, not every unit test', () => {
	const plan = planChanged(repo, ['packages/core/src/storage/docs-core.ts']);
	assert.equal(plan.full, null);
	const hooksTest = [...plan.tests.keys()].find((test) => test.endsWith('/hooks/test/docs/docs.test.ts'));
	assert.ok(hooksTest, 'a test in another workspace that imports it');
	assert.equal(reasonOf(plan, hooksTest)?.startsWith('imports packages/core/src/storage/docs-core.ts'), true);
	assert.ok(plan.tests.size > 1 && plan.tests.size < unitTestsOf(repo).length / 2);
});

test('a full unit run needs a reason from the fixed list, and the reason is named', () => {
	const dir = project();
	for (const file of ['package.json', 'bun.lock', 'bunfig.toml', 'tsconfig.base.json', 'test/runner/deps.ts', 'packages/test-support/setup.ts']) assert.match(planChanged(dir, [file]).full ?? '', /the test runner or its config changed/, file);
	assert.equal(planChanged(dir, ['src/a.ts'], 'before handing over').full, 'asked with --full: before handing over');
});

test('code that no test imports or reads selects nothing and never asks for a full run; docs and assets neither', () => {
	const dir = project();
	const orphan = planChanged(dir, ['src/orphan.ts']);
	assert.equal(orphan.tests.size, 0);
	assert.equal(orphan.full, null);
	assert.equal(planChanged(dir, ['notes.md']).full, null);
	assert.equal(planChanged(dir, ['public/style.css']).full, null);
	assert.equal(planChanged(repo, ['packages/core/AGENTS.md', 'apps/web/ui/docs/doc-state.svelte.ts']).full, null);
});

const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });

test('--since takes the commits since a ref plus the working tree, and checks the ref first', () => {
	const dir = project();
	git(dir, 'init', '-q', '-b', 'main');
	git(dir, 'add', '.');
	git(dir, 'commit', '-q', '-m', 'one');
	writeFileSync(path.join(dir, 'src/a.ts'), "import './deep.ts';\n// two\n");
	git(dir, 'commit', '-q', '-am', 'two');
	writeFileSync(path.join(dir, 'src/orphan.ts'), '// working tree\n');
	writeFileSync(path.join(dir, 'new.txt'), 'untracked\n');
	assert.deepEqual(changedFiles(dir), ['new.txt', 'src/orphan.ts'], 'no ref: the working tree only, as before');
	assert.deepEqual(changedFiles(dir, 'HEAD~1'), ['new.txt', 'src/a.ts', 'src/orphan.ts']);
	assert.deepEqual(changedFiles(dir, 'HEAD^1'), ['new.txt', 'src/a.ts', 'src/orphan.ts'], 'HEAD^1: the check after a merge');
	assert.throws(() => changedFiles(dir, 'no-such-ref'), /--since "no-such-ref" is not a commit/);
	assert.throws(() => changedFiles(dir, '--output=/tmp/x'), /is not a commit/, 'a value that looks like an option is a ref, not an option');
});

test('a path given as ./x, in full or through a linked folder is the repo path; a deleted tracked file stays valid', () => {
	const dir = project({ 'apps/web/ui/a.ts': 'export const a = 1;\n', 'apps/web/ui/staged.ts': 'export const s = 1;\n' });
	git(dir, 'init', '-q');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'base');
	const link = `${dir}-link`;
	symlinkSync(dir, link);
	scratch.push(link);
	const file = 'apps/web/ui/a.ts';
	assert.deepEqual(givenFiles(dir, [file, `./${file}`, path.join(dir, file), path.join(link, file)]), [file, file, file, file]);
	rmSync(path.join(dir, file));
	git(dir, 'rm', '-q', 'apps/web/ui/staged.ts');
	assert.deepEqual(givenFiles(dir, [`./${file}`, path.join(link, 'apps/web/ui/staged.ts')]), [file, 'apps/web/ui/staged.ts']);
	assert.throws(() => givenFiles(dir, ['apps/web/ui/never.ts']), /apps\/web\/ui\/never\.ts does not exist in this repo/);
	assert.throws(() => givenFiles(dir, ['apps/web/ui/*.ts']), /does not exist in this repo/, 'git reads no pattern');
	for (const outside of ['..', '../x.ts', `${dir}-other/a.ts`, '.']) assert.throws(() => givenFiles(dir, [outside]), /is not a path inside this repo/, outside);
});

test('a change to the server payload selects the e2e tests that assert its shape, each with the reason', () => {
	for (const file of ['apps/server/src/payload.ts', 'apps/server/src/types.ts', 'packages/core/src/types/payloads.ts']) {
		const plan = planChanged(repo, [file]);
		const reason = plan.tests.get('e2e/projects/project-routes.test.ts');
		assert.equal(reason?.kind, 'payload', file);
		assert.match(reason?.text ?? '', new RegExp(`asserts the shape of the server payload that ${file.replaceAll('.', '\\.')} builds`));
		for (const listed of PAYLOAD_E2E_TESTS) assert.ok(plan.tests.has(listed), `${file} selects ${listed}`);
	}
});

test('the payload e2e list names only e2e files that exist and fetch a payload endpoint', () => {
	for (const listed of PAYLOAD_E2E_TESTS) {
		assert.ok(e2eTestsOf(repo).includes(listed), `${listed} is an e2e test file`);
		assert.match(readFileSync(path.join(repo, listed), 'utf8'), /\/api\/(?:projects|storage|state|plans)/, `${listed} fetches a payload endpoint`);
	}
});

test('a file that is not a payload source selects none of the payload e2e tests', () => {
	const plan = planChanged(repo, ['apps/server/src/storage-usage.ts']);
	assert.equal([...plan.tests.values()].filter((reason) => reason.kind === 'payload').length, 0);
});
