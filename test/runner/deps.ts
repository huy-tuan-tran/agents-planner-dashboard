// Which unit tests depend on a changed file: a static import graph, so `test:changed` runs the unit tests that really load a changed file, not only the
// ones in its feature folders.
//
// A unit test depends on a file when it reaches it through imports (of .ts and .svelte files): relative ones (`./x.ts`, `import('../x.ts')`) and `@agent-planner/<package>/...`,
// mapped to a path through the `paths` in tsconfig.base.json (the same mapping Bun resolves them with). Unit tests never spawn the server, a CLI or a
// hook (test/core/groups.test.ts checks it), so imports are the whole story. E2e tests are never selected here: they run as the full regression.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { SPECS_CHECK, classifyTest, featuresOwning, isDocOnly, isFullRunFile, unitTestsOf } from './groups.ts';

const SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;

type PathAlias = { prefix: string; target: string };

/** The `@agent-planner/<package>/*` aliases from tsconfig.base.json, as prefix -> repo-relative folder. */
function pathAliases(root: string): PathAlias[] {
	const config: unknown = JSON.parse(readFileSync(path.join(root, 'tsconfig.base.json'), 'utf8'));
	const paths = (config as { compilerOptions?: { paths?: Record<string, string[]> } }).compilerOptions?.paths ?? {};
	return Object.entries(paths)
		.filter(([alias, targets]) => alias.endsWith('/*') && targets[0]?.endsWith('/*'))
		.map(([alias, targets]) => ({ prefix: alias.slice(0, -1), target: path.normalize(targets[0]!.slice(0, -1)) }));
}

const readText = (file: string) => {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return '';
	}
};

/** The repo files (relative to `root`) that `file` imports directly. */
export function directDeps(root: string, file: string, aliases = pathAliases(root)): Set<string> {
	const out = new Set<string>();
	for (const match of readText(path.join(root, file)).matchAll(SPECIFIER_RE)) {
		const specifier = match[1]!;
		const alias = aliases.find((entry) => specifier.startsWith(entry.prefix));
		const target = specifier.startsWith('.') ? path.join(path.dirname(file), specifier) : alias ? path.join(alias.target, specifier.slice(alias.prefix.length)) : null;
		if (!target) continue;
		const normal = path.normalize(target);
		if (!normal.startsWith('..') && /\.(?:ts|svelte)$/.test(normal) && existsSync(path.join(root, normal))) out.add(normal);
	}
	out.delete(file);
	return out;
}

/** Everything a file reaches, itself included. */
export function reachable(root: string, file: string, cache = new Map<string, Set<string>>(), aliases = pathAliases(root)): Set<string> {
	const seen = new Set([file]);
	for (const current of seen) {
		if (!cache.has(current)) cache.set(current, directDeps(root, current, aliases));
		for (const dep of cache.get(current)!) seen.add(dep);
	}
	return seen;
}

// The import graph of a root, read once per process: the runner asks for one selection and exits, and test/core/groups.test.ts asks for a dozen,
// which re-read the whole repo each time and ran past the per-test timeout when the machine was busy.
const graphs = new Map<string, { cache: Map<string, Set<string>>; aliases: PathAlias[] }>();

const graphOf = (root: string) => {
	if (!graphs.has(root)) graphs.set(root, { cache: new Map(), aliases: pathAliases(root) });
	return graphs.get(root)!;
};

/** The import steps from `test` to `changed` (1 = it imports the file itself), or 0 when it does not reach it. A breadth-first walk, so the shortest. */
export function importDistance(root: string, test: string, changed: string): number {
	const { cache, aliases } = graphOf(root);
	const seen = new Set([test]);
	let level = [test];
	for (let steps = 1; level.length; steps++) {
		const next: string[] = [];
		for (const current of level) {
			if (!cache.has(current)) cache.set(current, directDeps(root, current, aliases));
			for (const dep of cache.get(current)!) {
				if (dep === changed) return steps;
				if (!seen.has(dep)) {
					seen.add(dep);
					next.push(dep);
				}
			}
		}
		level = next;
	}
	return 0;
}

/** Unit test files that reach `changed` through their imports. */
export function unitTestsReaching(root: string, changed: string): string[] {
	const { cache, aliases } = graphOf(root);
	return unitTestsOf(root).filter((test) => reachable(root, test, cache, aliases).has(changed));
}

// Tests that read a documentation file by path. Documentation selects no unit test by itself, only the tests listed here for the doc they read.
export const DOC_READERS: { test: string; reads: (file: string) => boolean }[] = [
	{ test: SPECS_CHECK, reads: (file) => file === 'README.md' || (file.startsWith('specs/') && file.endsWith('.md')) || (file.startsWith('skills/') && file.endsWith('.md')) },
	{ test: 'test/library/specs.test.ts', reads: (file) => ['specs/addons/library.md', 'specs/core/plans-and-sessions.md', 'skills/agent-planner/references/toolbox.md', 'skills/agent-planner/SKILL.md'].includes(file) },
];

const testTexts = new Map<string, Map<string, string>>();
/** Unit tests whose source names `file` (its path, or its file name in quotes): a layout test that reads style.css or a component's source. */
export function unitTestsReading(root: string, file: string): string[] {
	if (!testTexts.has(root)) testTexts.set(root, new Map(unitTestsOf(root).map((test) => [test, readText(path.join(root, test))])));
	const name = path.basename(file);
	const names = [`'${name}'`, `"${name}"`, `/${name}'`, `/${name}"`];
	return [...testTexts.get(root)!].filter(([, text]) => text.includes(file) || names.some((quoted) => text.includes(quoted))).map(([test]) => test);
}

export const CODE_RE = /\.(?:ts|tsx|js|mjs|cjs|svelte)$/;
const WEB_ASSETS = 'apps/web/public/';

/**
 * Unit tests that SCAN source folders by glob or readdir without importing the files, so the import graph never reaches them: each is selected when a
 * changed file sits under a folder it scans (and has an extension it looks at). Add an entry when a test walks a folder; a test that reads one named
 * file needs none (the by-name reader rule finds it). Found by grepping the tests for readdirSync / Bun.Glob over `ui/`, `src/` and `apps/`.
 */
export const SCANNERS: { test: string; scans: string[]; files?: RegExp }[] = [
	{ test: 'apps/web/test/core/dashboard-urls.test.ts', scans: ['apps/web/ui'] },
	{ test: 'apps/web/test/core/public.test.ts', scans: ['apps/web/ui', 'apps/web/public'], files: /./ },
	{ test: 'apps/web/test/docs/html-sandbox.test.ts', scans: ['apps/web/ui'] },
	{ test: 'apps/web/test/addons/math-rendering.test.ts', scans: ['apps/web/ui'] },
	{ test: 'apps/web/test/main-session/chat-rendering.test.ts', scans: ['apps/web/ui/chat', 'apps/web/ui/addons/chat-visuals'] },
	{ test: 'test/core/workspace-boundaries.test.ts', scans: ['apps', 'packages/core/src'] },
	{ test: 'test/core/server-state.test.ts', scans: ['apps/server/src'] },
	{ test: 'apps/server/test/projects/autopilot-boundary.test.ts', scans: ['apps/cli', 'apps/hooks', 'packages/core/src'] },
	{ test: 'apps/cli/test/addons/harness-eval/harness-files.test.ts', scans: ['apps/cli/src', 'packages/core/src'] },
];

/**
 * The repo-rule tests: they walk every test file (or every source folder) to enforce where code and tests live, so a test file that is added, moved,
 * renamed or changed can break them and no import reaches them. `selectFor` adds them for any changed test file, unit or e2e.
 */
export const REPO_RULE_TESTS = ['test/core/groups.test.ts', 'test/core/workspace-boundaries.test.ts'];

/**
 * The server payload's source files and the e2e tests that assert the shape of what it returns (`/api/projects`, `/api/storage`, the plan and project
 * lists) with whole-object comparisons. No import reaches these tests (they fetch over HTTP), so a payload change selects them by this list: a new
 * waiting count once broke project-routes with `merge.ts` passing, because nothing selected it. Add a test here when it deep-compares a payload object.
 */
export const PAYLOAD_SOURCES = ['apps/server/src/payload.ts', 'apps/server/src/types.ts', 'packages/core/src/types/payloads.ts'];
export const PAYLOAD_E2E_TESTS = [
	'e2e/projects/project-routes.test.ts',
	'e2e/projects/storage-route.test.ts',
	'e2e/projects/project-sessions.test.ts',
	'e2e/projects/project-tasks-server.test.ts',
	'e2e/plans/plans.test.ts',
	'e2e/plans/plan-management.test.ts',
];

/** The scanning tests that read a folder `file` is under, each with its reason. */
export function scannersOf(root: string, file: string): [string, Reason][] {
	return SCANNERS.filter((entry) => existsSync(path.join(root, entry.test)))
		.flatMap((entry) => {
			const folder = entry.scans.find((scanned) => file.startsWith(`${scanned}/`));
			return folder && (entry.files ?? CODE_RE).test(file) ? [[entry.test, { kind: 'scans', text: `scans ${folder}, which holds ${file}` } satisfies Reason] as [string, Reason]] : [];
		});
}

/** Why each test runs: the kind and the sentence that ties it to the changed file. */
export type Reason = { kind: 'itself' | 'imports' | 'reads' | 'scans' | 'feature' | 'payload'; text: string };
export type Selection = { tests: Map<string, Reason>; full: string | null };

/**
 * The tests one changed path selects, each with its reason, or `full` when the runner or its config changed (the other reason, `--full "<why>"`, is
 * in select.ts). A file that no test imports or reads and no feature claims selects nothing: tests are written for flows, not for every file.
 * A changed test file runs itself (an e2e one too: you are working on it); documentation selects only the tests that read it; code selects the
 * unit tests that import it (directly or through other files) and the tests that read it; the tests of its feature group run only when nothing else does.
 */
export function selectFor(root: string, file: string): Selection {
	const tests = new Map<string, Reason>();
	const add = (test: string, reason: Reason) => void (tests.has(test) || tests.set(test, reason));
	if (isFullRunFile(file)) return { tests, full: `the test runner or its config changed: ${file}` };
	const place = classifyTest(file);
	if (place) {
		add(file, { kind: 'itself', text: `a changed ${place.kind} test runs itself` });
		for (const rule of REPO_RULE_TESTS) if (existsSync(path.join(root, rule))) add(rule, { kind: 'scans', text: `a test file changed (${file}): repo-rule test, it checks where every test file lives` });
		return { tests, full: null };
	}
	if (isDocOnly(file)) {
		for (const reader of DOC_READERS) if (reader.reads(file)) add(reader.test, { kind: 'reads', text: `reads the doc ${file}` });
		return { tests, full: null };
	}
	// A scanning test reads the folder, not the file: no import reaches it, so it is added whatever else the file selects.
	for (const [test, reason] of scannersOf(root, file)) add(test, reason);
	if (PAYLOAD_SOURCES.includes(file)) {
		for (const test of PAYLOAD_E2E_TESTS) if (existsSync(path.join(root, test))) add(test, { kind: 'payload', text: `asserts the shape of the server payload that ${file} builds (the payload e2e list in test/runner/deps.ts)` });
	}
	for (const test of unitTestsReaching(root, file)) {
		const steps = importDistance(root, test, file);
		add(test, { kind: 'imports', text: steps === 1 ? `imports ${file}` : `imports ${file} through ${steps} steps` });
	}
	if (!file.endsWith('.ts')) for (const test of unitTestsReading(root, file)) add(test, { kind: 'reads', text: `reads ${file}` });
	if (tests.size && [...tests.values()].some((reason) => reason.kind !== 'scans')) return { tests, full: null };
	const owners = featuresOwning(file);
	// The group is narrowed to the changed file's own workspace (apps/web/ui/docs/X.svelte: the docs tests under apps/web/test/), never its whole feature.
	const workspace = /^(?:apps|packages)\/[a-z0-9-]+\//.exec(file)?.[0];
	for (const test of unitTestsOf(root, owners).filter((candidate) => !workspace || candidate.startsWith(`${workspace}test/`))) add(test, { kind: 'feature', text: `feature group of ${file} (${owners.join(', ')}), same workspace: no unit test imports it` });
	if (tests.size && [...tests.values()].some((reason) => reason.kind !== 'scans')) return { tests, full: null };
	if (file.startsWith(WEB_ASSETS)) {
		for (const test of unitTestsOf(root).filter((candidate) => candidate.startsWith('apps/web/test/'))) add(test, { kind: 'feature', text: `no test reads ${file}: the apps/web tests` });
		return { tests, full: null };
	}
	return { tests, full: null };
}
