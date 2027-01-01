// Runs part of the suite. The package scripts call it:
// The levels, smallest first; every run ends with its elapsed time:
//   1 bun run test:changed [path...] [--since <ref>] [--full "<why>"]   the tests that reach what changed (below)
//   2 bun run test:feature <feature>...      the unit tests of the named features (a feature is required)
//   3 bun run test:e2e-feature <feature>...  the e2e tests of the named features (a feature is required)
//   4 bun run test:unit                      every unit test, the one-line result (a failing run adds its failing tests) also written to <runtime dir>/test-full.txt (no feature argument)
//   5 bun run test:e2e                       the whole e2e regression (no feature argument)
//   6 bun run test                           test:unit + test:e2e as one run with one summary (the chat engine tests are not in it)
//   bun run test:chat-engine [feature...] the chat engine's contract tests against the real, optional Agent SDK (refused, with the install command,
//                                       when the pinned SDK is not installed)
// test:changed runs the tests that import or read what changed (working tree, staged, untracked, and with --since the commits since <ref>), or the
// paths given, each with its reason, plus any changed test file itself; a full unit run only for a named reason (runner or config changed, --full).
//   bun run test:list                   the features and their unit and e2e files
//   bun run test:explain [path...] [--since <ref>] [--full "<why>"]   the same selection, one line per test with its reason (runs nothing)
// Every run is `bun test --parallel` over explicit files: each file is isolated with its own data folder (packages/test-support/setup.ts, preloaded by
// bunfig.toml), and the exit code is the test run's. When to run which is in test/AGENTS.md.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentSdkInstallCommand, agentSdkPin, installedAgentSdk } from '@agent-planner/core/integrations/daemon.ts';
import { runtimeDir } from '@agent-planner/core/storage/runtime-dir.ts';
import { failureLines, failuresFromJunit } from './failures.ts';
import { FEATURES, chatEngineTestsOf, classifyTest, e2eTestsOf, featuresOwning, isDocOnly, testsOf, unitTestsOf, type TestKind } from './groups.ts';
import { changedFiles, givenFiles, planChanged, summarize } from './select.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const [command, ...rest] = process.argv.slice(2).filter((arg) => arg !== '--');

const USAGE = [
	'1 bun run test:changed [path...]        the tests that reach the change        while working, and after finishing a task (--since HEAD^1 after a merge)',
	'2 bun run test:feature <feature>...     unit tests of the named features       while working on one to three features',
	'3 bun run test:e2e-feature <feature>... e2e tests of the named features        after a change to one to three features\' flows (with level 2)',
	'4 bun run test:unit                     every unit test, result to a file      in the background while a merge card waits, and before a plan is done',
	'5 bun run test:e2e                      the whole e2e regression               after a major change (a refactor, a dependency or toolchain change), and before a plan is done',
	'6 bun run test                          test:unit + test:e2e, one summary      the moments of level 5, when you also want the unit run (no chat engine tests)',
	'  bun run test:chat-engine              the chat engine against the real SDK   at the end of a chat engine phase, and before merging',
	'  bun run test:explain [path...]        the selection, a reason per test       before running, or to see why a test ran, and the smallest levels that cover it (runs nothing; takes --since)',
	'  bun run test:list                     the features and their files',
].join('\n');

// bun's 5 s default fails tests that spawn git or a CLI when two suites share the machine (fingerprint-repos.test.ts: ~1.4 s alone, over 5 s
// under two test:unit runs at once), so one suite-wide value replaces per-file setDefaultTimeout lines. package.json's "test" script passes the same.
// It goes as the --timeout flag because bun 1.4 ignores `[test] timeout` in bunfig.toml.
const PER_TEST_TIMEOUT_MS = 30_000;

const testFiles = (count: number) => `${count} test ${count === 1 ? 'file' : 'files'}`;

function execute(files: string[], title: string, after?: (status: number, count: number, junitFile: string) => void): never {
	const present = files.filter((file) => existsSync(path.join(root, file)));
	if (present.length === 0) {
		console.log(`${title}\nNothing to run.`);
		process.exit(0);
	}
	console.log(`${title}\n${testFiles(present.length)}\n`);
	const started = Date.now();
	// The junit report goes to a temp file beside the live console output, for the runs that read it (`after`).
	const junitDir = after ? mkdtempSync(path.join(os.tmpdir(), 'test-junit-')) : undefined;
	const junitFile = junitDir ? path.join(junitDir, 'report.xml') : '';
	const reporter = junitDir ? ['--reporter=junit', `--reporter-outfile=${junitFile}`] : [];
	const run = spawnSync(process.execPath, ['test', '--parallel', '--timeout', String(PER_TEST_TIMEOUT_MS), ...reporter, ...present.map((file) => `./${file}`)], { cwd: root, stdio: 'inherit' });
	const status = run.status ?? 1;
	console.log(`\nElapsed: ${((Date.now() - started) / 1000).toFixed(1)} s for ${testFiles(present.length)}`);
	after?.(status, present.length, junitFile);
	if (junitDir) rmSync(junitDir, { recursive: true, force: true });
	process.exit(status);
}

/** The whole unit run (test:unit), with its one-line result printed and written to <runtime dir>/test-full.txt: "pass|fail <n> files <HEAD sha> <time>"; a failing run adds, after that line, `(fail) <describe> > <name>  (<file>)` and the first error line of each failing test (20 at most, then "+N more"). */
function fullUnit(): never {
	const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
	execute(unitTestsOf(root), 'Unit tests (the full run)', (status, count, junitFile) => {
		const line = `${status === 0 ? 'pass' : 'fail'} ${count} files ${sha} ${new Date().toISOString()}`;
		const failing = status === 0 ? [] : failureLines(existsSync(junitFile) ? failuresFromJunit(readFileSync(junitFile, 'utf8')) : []);
		writeFileSync(path.join(runtimeDir(), 'test-full.txt'), `${[line, ...failing].join('\n')}\n`);
		if (failing.length) console.log(`\n${failing.join('\n')}`);
		console.log(`\nFull unit run: ${line} (written to ${path.join(runtimeDir(), 'test-full.txt')})`);
	});
}

/** The level commands that take features refuse the other way round: no feature for the whole-suite commands, at least one for the feature ones. */
function refuseFeatures(command: string, features: string[], feature: string): void {
	if (!features.length) return;
	console.error(`bun run ${command} runs every test of its kind and takes no feature (got ${features.join(' ')}). Run bun run ${feature} ${features.join(' ')} instead.`);
	process.exit(2);
}

function requireFeatures(command: string, names: string[]): string[] {
	if (names.length) return featuresFrom(names) ?? [];
	console.error(`bun run ${command} needs at least one feature. Features: ${Object.keys(FEATURES).join(', ')} (bun run test:list shows their files).`);
	process.exit(2);
}

function featuresFrom(names: string[]): string[] | undefined {
	const unknown = names.filter((name) => !Object.hasOwn(FEATURES, name));
	if (unknown.length) {
		console.error(`unknown feature: ${unknown.join(', ')}. Features: ${Object.keys(FEATURES).join(', ')}`);
		process.exit(2);
	}
	return names.length ? names : undefined;
}

/** Short names of test files, grouped by folder: `e2e/board/{plan-cli,plan-edit}`. */
function byFolder(files: string[]): string {
	const folders = new Map<string, string[]>();
	for (const file of files) folders.set(path.dirname(file), [...(folders.get(path.dirname(file)) ?? []), path.basename(file, file.endsWith('.chat-engine.ts') ? '.ts' : '.test.ts')]);
	return [...folders].map(([folder, names]) => (names.length === 1 ? `${folder}/${names[0]}` : `${folder}/{${names.join(',')}}`)).join('  ');
}

function list(): void {
	for (const [name, feature] of Object.entries(FEATURES)) {
		console.log(`${name.padEnd(13)} ${feature.description}`);
		for (const kind of ['unit', 'e2e', 'chat-engine'] satisfies TestKind[]) {
			const files = testsOf(root, kind, [name]);
			if (kind === 'chat-engine' && files.length === 0) continue;
			console.log(`  ${kind.padEnd(11)} ${String(files.length).padStart(2)}   ${byFolder(files) || '-'}`);
		}
	}
	console.log(`\n${unitTestsOf(root).length} unit, ${e2eTestsOf(root).length} e2e and ${chatEngineTestsOf(root).length} chat engine test files.\n\n${USAGE}`);
}

type ChangedOptions = { paths: string[]; since?: string; full?: string };

function parseChanged(args: string[]): ChangedOptions {
	const options: ChangedOptions = { paths: [] };
	const value = (flag: string, at: number) => {
		const next = args[at + 1];
		if (next === undefined || (next.startsWith('--') && flag !== '--full')) {
			console.error(`${flag} needs a value`);
			process.exit(2);
		}
		return next;
	};
	for (let at = 0; at < args.length; at++) {
		const arg = args[at]!;
		if (arg === '--') continue;
		if (arg === '--since') options.since = value(arg, at++);
		else if (arg === '--full') options.full = value(arg, at++);
		else if (arg.startsWith('--')) {
			console.error(`unknown option ${arg}. Options: --since <ref>, --full "<why>"`);
			process.exit(2);
		} else options.paths.push(arg);
	}
	return options;
}

/** The features a change touches: the folder of a changed test, or the features claiming a changed source path. */
function featuresOf(files: string[]): string[] {
	const names = new Set<string>();
	for (const file of files) {
		const place = classifyTest(file);
		if (place) names.add(place.feature);
		else if (!isDocOnly(file)) featuresOwning(file).forEach((name) => names.add(name));
	}
	return [...names];
}

/** The smallest unit level and the smallest e2e level that cover the change: one to three features name a feature command, more go to the whole suite. */
function smallestLevels(files: string[], needsFull: boolean): string {
	const features = featuresOf(files);
	const few = features.length >= 1 && features.length <= 3;
	const unit = needsFull ? 'level 4 bun run test:unit (the selection says a full run)' : 'level 1 bun run test:changed (the selection above)';
	const feature = few ? `level 2 bun run test:feature ${features.join(' ')} when you want the whole of ${features.length === 1 ? 'that feature' : 'those features'}` : features.length ? `${features.length} features: level 4 bun run test:unit` : 'no feature claims these files';
	const e2e = !features.length ? 'e2e: none needed' : few ? `e2e: level 3 bun run test:e2e-feature ${features.join(' ')} after the flows of ${features.length === 1 ? 'that feature' : 'those features'} change` : 'e2e: level 5 bun run test:e2e (more than three features)';
	return `Smallest levels: unit ${unit}; ${feature}; ${e2e}`;
}

/** test:changed runs the selection; test:explain (`explainOnly`) prints it, a reason per test, and runs nothing. Both take paths or read what git shows. */
function changed(args: string[], explainOnly = false): never {
	const options = parseChanged(args);
	let files: string[];
	try {
		files = options.paths.length ? givenFiles(root, options.paths) : changedFiles(root, options.since);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(2);
	}
	const source = options.paths.length ? 'Given' : options.since ? `Changed since ${options.since} and in the working tree` : 'Changed according to git (working tree)';
	if (files.length === 0) {
		console.log(`Nothing changed according to git${options.since ? ` since ${options.since}` : ''}: nothing to run. (bun run test:unit runs every unit test; bun run test:changed --since HEAD^1 checks a merge.)`);
		process.exit(0);
	}
	const plan = planChanged(root, files, options.full);
	const everyUnit = unitTestsOf(root);
	let title = `${source}: ${files.length <= 3 ? files.join(', ') : `${files.length} files`}\nSelection: ${summarize(plan, everyUnit.length)}`;
	title += plan.full ? `\nScope: full: ${plan.full}` : `\nScope: by change: ${plan.tests.size} files`;
	const picked = new Set(plan.tests.keys());
	if (plan.full) everyUnit.forEach((test) => picked.add(test));
	const sorted = [...picked].sort();
	const e2e = sorted.filter((file) => file.startsWith('e2e/'));
	if (e2e.length) title += `\nChanged e2e test files run themselves: ${byFolder(e2e)}`;
	if (plan.engineTests.length) title += `\nChanged chat engine tests run with bun run test:chat-engine, not here: ${byFolder(plan.engineTests)}`;
	title += '\ne2e: only changed e2e files run here; bun run test:e2e-feature <feature> after a feature\'s flows change, bun run test:e2e after a major change or before a plan is done';
	if (explainOnly) {
		if (!plan.full) for (const test of sorted) console.log(`${test}  (${plan.tests.get(test)?.text})`);
		console.log(`${plan.full ? '' : '\n'}${title}\n${smallestLevels(files, Boolean(plan.full))}\n\nExplain only: nothing was run.`);
		process.exit(0);
	}
	execute(sorted, title);
}

function chatEngine(features: string[]): never {
	const pin = agentSdkPin(root);
	const installed = installedAgentSdk(root)?.version;
	if (!pin || installed !== pin) {
		console.error(`The chat engine tests drive the Agent SDK ${pin ?? '(no pin in apps/server/package.json)'}, and ${installed ? `${installed} is installed` : 'it is not installed'}. Install it with:\n  ${agentSdkInstallCommand(root)}`);
		process.exit(1);
	}
	execute(chatEngineTestsOf(root, featuresFrom(features)), `Chat engine tests (Agent SDK ${pin})${features.length ? `: ${features.join(', ')}` : ''}`);
}

switch (command) {
	case '--unit':
		refuseFeatures('test:unit', rest, 'test:feature');
		fullUnit();
	case '--feature': {
		const names = requireFeatures('test:feature', rest);
		execute(unitTestsOf(root, names), `Unit tests of ${names.join(', ')}`);
	}
	case '--e2e':
		refuseFeatures('test:e2e', rest, 'test:e2e-feature');
		execute(e2eTestsOf(root), 'E2e tests (the full regression)');
	case '--all':
		refuseFeatures('test', rest, 'test:feature');
		execute([...unitTestsOf(root), ...e2eTestsOf(root)], 'Every unit and e2e test (test:unit + test:e2e)');
	case '--e2e-feature': {
		const names = requireFeatures('test:e2e-feature', rest);
		execute(e2eTestsOf(root, names), `E2e tests of ${names.join(', ')}`);
	}
	case '--chat-engine':
		chatEngine(rest);
	case '--changed':
		changed(rest);
	case '--list':
		list();
		break;
	case '--explain':
		changed(rest, true);
	default:
		console.error(`${USAGE}\n\nFeatures: ${Object.keys(FEATURES).join(', ')}`);
		process.exit(2);
}
