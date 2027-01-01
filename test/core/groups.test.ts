// The test layout (test/runner/groups.ts): every test file sits in one of the four places under a known feature, unit tests never spawn the product,
// the package scripts are the ones test/AGENTS.md documents, every run has one per-test timeout, and a changed path selects the unit tests it should.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { FEATURES, allTestFiles, classifyTest, e2eTestsOf, featuresOwning, unitTestsOf } from '../runner/groups.ts';
import { parseJson } from '@agent-planner/test-support/json.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// A unit test runs in-process; one that starts a process running the server, a CLI or a hook is an e2e test.
const SPAWNS_RE = /['"](?:node:)?child_process['"]|\bBun\.spawn/;
const PRODUCT_ENTRY_RE = /server\.ts|apps\/(?:cli|hooks)\/|['"]apps['"]\s*,\s*['"](?:cli|hooks|server)['"]|process\.execPath/;

test('every test file sits in one of the four places under a known feature, and no unit test spawns the server, a CLI or a hook', () => {
	const files = allTestFiles(root);
	assert.ok(files.length > 50, 'the walk found the suite');
	for (const file of files) {
		const place = classifyTest(file);
		assert.ok(place, `${file}: put it in packages/<package>/test/<feature>/, apps/<app>/test/<feature>/, test/<feature>/ (unit) or e2e/<feature>/ (e2e, or chat-engine as <topic>.chat-engine.ts), with <feature> one of ${Object.keys(FEATURES).join(', ')}`);
		const workspace = /^((?:packages|apps)\/[a-z0-9-]+)\/test\//.exec(file)?.[1];
		if (workspace) assert.ok(existsSync(path.join(root, workspace, 'package.json')), `${file}: ${workspace} is not a workspace`);
		if (place.kind !== 'unit') continue;
		const text = readFileSync(path.join(root, file), 'utf8');
		assert.ok(!(SPAWNS_RE.test(text) && PRODUCT_ENTRY_RE.test(text)), `${file} is a unit test but runs the server, a CLI or a hook as a process: move those test cases to e2e/${place.feature}/`);
	}
	for (const name of Object.keys(FEATURES)) assert.ok(files.some((file) => classifyTest(file)?.feature === name), `feature ${name} has no tests`);
});

test('the package scripts: test, test:unit, test:e2e, test:chat-engine, test:changed, test:feature, test:e2e-feature, test:list and test:explain, and no per-feature scripts', () => {
	const scripts = parseJson<{ scripts: Record<string, string> }>(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
	assert.equal(scripts.test, 'bun test/runner/run.ts --all', 'bun run test is test:unit + test:e2e through the runner, with its per-test timeout');
	assert.equal(scripts['test:unit'], 'bun test/runner/run.ts --unit');
	assert.equal(scripts['test:e2e'], 'bun test/runner/run.ts --e2e');
	assert.equal(scripts['test:chat-engine'], 'bun test/runner/run.ts --chat-engine');
	assert.equal(scripts['test:changed'], 'bun test/runner/run.ts --changed');
	assert.equal(scripts['test:feature'], 'bun test/runner/run.ts --feature');
	assert.equal(scripts['test:e2e-feature'], 'bun test/runner/run.ts --e2e-feature');
	assert.equal(scripts['test:list'], 'bun test/runner/run.ts --list');
	assert.equal(scripts['test:explain'], 'bun test/runner/run.ts --explain');
	for (const name of Object.keys(FEATURES)) assert.equal(scripts[`test:${name}`], undefined, `test:${name}: a feature runs with bun run test:unit ${name} or test:e2e ${name}`);
});

test('`bun run test` is exactly test:unit plus test:e2e: every test file bun finds is in one of the two, the chat engine files in neither', () => {
	const found = allTestFiles(root).filter((file) => classifyTest(file)?.kind !== 'chat-engine');
	assert.deepEqual([...unitTestsOf(root), ...e2eTestsOf(root)].sort(), found, 'a test file outside both groups would run in neither or only one of them');
	for (const file of found) assert.ok(classifyTest(file), `${file} is in no group`);
});

test('every runner run passes one per-test timeout of 30 s, and no test file sets its own default', () => {
	const runner = readFileSync(path.join(root, 'test/runner/run.ts'), 'utf8');
	assert.match(runner, /const PER_TEST_TIMEOUT_MS = 30_000;/);
	assert.match(runner, /\['test', '--parallel', '--timeout', String\(PER_TEST_TIMEOUT_MS\)/, 'the one spawn of bun test passes the timeout');
	const settingDefault = allTestFiles(root).filter((file) => /\bsetDefaultTimeout\(/.test(readFileSync(path.join(root, file), 'utf8')));
	assert.deepEqual(settingDefault, [], 'the runner\'s --timeout covers every test: drop the per-file setDefaultTimeout');
});

test('a changed path maps to the feature that owns it, and a test file to the feature of its folder', () => {
	assert.deepEqual(featuresOwning('apps/cli/plan.ts'), ['board']);
	assert.deepEqual(featuresOwning('packages/core/src/storage/pending-store.ts'), ['review-items']);
	assert.deepEqual(featuresOwning('apps/web/ui/review/Pending.svelte'), ['review-items']);
	assert.deepEqual(featuresOwning('apps/server/src/routes/terminal.ts'), ['review-items', 'comments', 'main-session'], 'the route serves Complete, Send to agent now and the pick-up nudge; a specific owner replaces the core catch-all');
	assert.deepEqual(featuresOwning('apps/server/src/payload.ts'), ['plans']);
	assert.deepEqual(featuresOwning('apps/server/src/activity.ts'), ['core']);
	assert.deepEqual(featuresOwning('apps/cli/src/archive.ts'), ['docs']);
	assert.deepEqual(featuresOwning('apps/server/src/router.ts'), ['core']);
	assert.deepEqual(featuresOwning('apps/web/ui/comments/CommentComposer.svelte'), ['comments']);
	assert.deepEqual(featuresOwning('lib/something-new.ts'), [], 'a source file no feature claims');
	assert.deepEqual(classifyTest('e2e/comments/direct-note.test.ts'), { kind: 'e2e', feature: 'comments' });
	assert.deepEqual(classifyTest('apps/server/test/comments/direct-note.test.ts'), { kind: 'unit', feature: 'comments' });
	assert.deepEqual(classifyTest('packages/core/test/board/plan-drift.test.ts'), { kind: 'unit', feature: 'board' });
	assert.deepEqual(classifyTest('test/core/groups.test.ts'), { kind: 'unit', feature: 'core' });
	assert.deepEqual(classifyTest('e2e/main-session/chat-host.chat-engine.ts'), { kind: 'chat-engine', feature: 'main-session' });
	for (const stray of ['apps/server/test/main-session/chat-host.chat-engine.ts', 'e2e/billing/chat-host.chat-engine.ts', 'e2e/main-session/chat-host.chat-engine.test.ts']) assert.equal(classifyTest(stray), null, stray);
	for (const stray of ['test/direct-note.test.ts', 'e2e/direct-note.test.ts', 'e2e/billing/x.test.ts', 'apps/server/test/x.test.ts', 'apps/server/src/comments/x.test.ts', 'packages/test-support/test/core/x.test.ts']) assert.equal(classifyTest(stray), null, stray);
});

// What a changed path selects, and why (the selector in test/runner/deps.ts and select.ts): test/core/changed-selection.test.ts.

test('a chat engine test is never found by a bare `bun test` and never in test:e2e, so both pass without the SDK', () => {
	const engineTests = allTestFiles(root).filter((file) => classifyTest(file)?.kind === 'chat-engine');
	assert.ok(engineTests.length > 0, 'the chat engine has contract tests');
	for (const file of engineTests) {
		assert.ok(!/\.(?:test|spec)\.|_(?:test|spec)\./.test(path.basename(file)), `${file}: a name bun test discovers would run it without the SDK`);
		assert.ok(!e2eTestsOf(root).includes(file));
	}
});
