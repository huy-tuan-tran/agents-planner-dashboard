// The command line of `bun run test:changed` (test/runner/run.ts --changed) and of `bun run test:explain` (--explain): test:explain prints the selection with a reason per test and runs nothing,
// a docs-only change exits 0 with a clear line, a bad --since ref is refused. The selection rules themselves: test/core/changed-selection.test.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const runner = (mode: '--changed' | '--explain', ...args: string[]) => {
	const run = spawnSync('bun', ['test/runner/run.ts', mode, ...args], { cwd: repo, encoding: 'utf8' });
	return { status: run.status, out: `${run.stdout}${run.stderr}` };
};
const changed = (...args: string[]) => runner('--changed', ...args);
const explain = (...args: string[]) => runner('--explain', ...args);

test('test:explain lists each test with its reason, the summary, and runs nothing', () => {
	const run = explain('apps/web/ui/docs/doc-blocks.ts', 'AGENTS.md');
	assert.equal(run.status, 0);
	assert.match(run.out, /apps\/web\/test\/docs\/doc-blocks\.test\.ts {2}\(imports apps\/web\/ui\/docs\/doc-blocks\.ts\)/);
	assert.match(run.out, /Selection: \d+ test files: \d+ import a changed file.*; full run: no \(no reason on the list\)/);
	assert.match(run.out, /Scope: by change: \d+ files/);
	assert.match(run.out, /Explain only: nothing was run\./);
	assert.doesNotMatch(run.out, /\bbun test v|\d+ pass\b/);
});

test('test:explain takes a file argument, also after a bare --', () => {
	for (const args of [['apps/web/ui/docs/doc-blocks.ts'], ['--', 'apps/web/ui/docs/doc-blocks.ts']]) {
		const run = explain(...args);
		assert.equal(run.status, 0, run.out);
		assert.match(run.out, /Given: apps\/web\/ui\/docs\/doc-blocks\.ts/);
		assert.match(run.out, /Explain only: nothing was run\./);
	}
});

test('a path written with ./ or in full selects what the repo path selects', () => {
	const file = 'apps/web/ui/docs/doc-blocks.ts';
	const selection = (out: string) => out.slice(out.indexOf('Given: '));
	const plain = selection(explain(file).out);
	assert.match(plain, /Selection: [1-9]\d* test files/);
	for (const written of [`./${file}`, path.join(repo, file)]) assert.equal(selection(explain(written).out), plain, written);
});

test('a path outside the repo, or one that does not exist, exits 2 and is named', () => {
	for (const [written, why] of [['../elsewhere.ts', 'is not a path inside this repo'], ['/etc/hosts', 'is not a path inside this repo'], ['apps/web/ui/docs/no-such-file.ts', 'does not exist in this repo']] as const) {
		for (const run of [explain(written), changed(written)]) {
			assert.equal(run.status, 2, run.out);
			assert.ok(run.out.includes(`${written} ${why}`), run.out);
		}
	}
});

test('a docs-only change selects nothing, exits 0 and says so', () => {
	const run = changed('AGENTS.md', 'apps/web/AGENTS.md');
	assert.equal(run.status, 0);
	assert.match(run.out, /Selection: 0 test files; full run: no/);
	assert.match(run.out, /Nothing to run\./);
});

test('--full "<why>" runs every unit test and prints why (checked with test:explain)', () => {
	const run = explain('--full', 'before handing over', 'AGENTS.md');
	assert.match(run.out, /full run: yes \(asked with --full: before handing over\)/);
	assert.match(run.out, /Scope: full: asked with --full: before handing over/);
});

test('a change to the runner names the full-run reason once', () => {
	const run = explain('test/runner/deps.ts', 'test/runner/groups.ts');
	assert.match(run.out, /Scope: full: the test runner or its config changed: test\/runner\/deps\.ts, test\/runner\/groups\.ts\n/);
});

test('--since with a ref that is not a commit exits 2 with the ref named', () => {
	const run = explain('--since', 'no-such-ref');
	assert.equal(run.status, 2);
	assert.match(run.out, /--since "no-such-ref" is not a commit/);
});

test('--since HEAD reads the range and the working tree', () => {
	const run = explain('--since', 'HEAD');
	assert.equal(run.status, 0);
	assert.match(run.out, /Explain only: nothing was run\.|Nothing changed according to git since HEAD/);
});

const level = (mode: string, ...args: string[]) => {
	const run = spawnSync('bun', ['test/runner/run.ts', mode, ...args], { cwd: repo, encoding: 'utf8' });
	return { status: run.status, out: `${run.stdout}${run.stderr}` };
};

test('the whole-suite levels refuse a feature and point at the feature level', () => {
	for (const [mode, command, feature] of [['--unit', 'test:unit', 'test:feature'], ['--e2e', 'test:e2e', 'test:e2e-feature'], ['--all', 'test', 'test:feature']] as const) {
		const run = level(mode, 'board');
		assert.equal(run.status, 2, mode);
		assert.match(run.out, new RegExp(`bun run ${command} runs every test of its kind and takes no feature \\(got board\\)\\. Run bun run ${feature} board instead\\.`));
	}
});

test('the feature levels need a feature, refuse an unknown one, and name the test:list hint', () => {
	for (const [mode, command] of [['--feature', 'test:feature'], ['--e2e-feature', 'test:e2e-feature']] as const) {
		const none = level(mode);
		assert.equal(none.status, 2, mode);
		assert.match(none.out, new RegExp(`bun run ${command} needs at least one feature\\..*bun run test:list`));
		const unknown = level(mode, 'no-such-feature');
		assert.equal(unknown.status, 2);
		assert.match(unknown.out, /unknown feature: no-such-feature/);
	}
});

test('test:explain names the smallest unit and e2e levels that cover the change', () => {
	const one = explain('apps/web/ui/docs/doc-blocks.ts').out;
	assert.match(one, /Smallest levels: unit level 1 bun run test:changed \(the selection above\); level 2 bun run test:feature docs when you want the whole of that feature; e2e: level 3 bun run test:e2e-feature docs after the flows of that feature change/);
	assert.match(explain('AGENTS.md').out, /e2e: none needed/);
});
