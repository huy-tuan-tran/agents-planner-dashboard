// The monorepo's import rules, so packages/core can later be split into one package per layer without untangling anything:
//   - inside packages/core/src, a module imports only its own layer or the ones below it: types <- storage <- domain <- integrations
//   - packages/core never imports an app, and reaches its own modules by relative path (never through its own package name)
//   - an app imports shared code only as @agent-planner/core/..., and never reaches into another app's folder
//   - only test files (an app's test/ folder) import @agent-planner/test-support; packages/core/src imports no @agent-planner/ package at all
//   - code outside an addons/ folder reaches an add-on only through the page's registry files, and an add-on never reaches into another
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LAYERS = ['types', 'storage', 'domain', 'integrations'];
const SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;

function sourceFiles(dir: string): string[] {
	return readdirSync(path.join(repoRoot, dir), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && /\.(ts|svelte)$/.test(entry.name) && !entry.parentPath.includes('node_modules') && !entry.parentPath.includes(`${path.sep}dist`))
		.map((entry) => path.relative(repoRoot, path.join(entry.parentPath, entry.name)));
}

function importsOf(file: string): string[] {
	return [...readFileSync(path.join(repoRoot, file), 'utf8').matchAll(SPECIFIER_RE)].flatMap((match) => match[1] ?? []);
}

const layerOf = (file: string) => LAYERS.indexOf(file.split(path.sep)[3] ?? '');

test('every packages/core module sits in a known layer', () => {
	for (const file of sourceFiles('packages/core/src')) assert.notEqual(layerOf(file), -1, `${file} is not under one of ${LAYERS.join(', ')}`);
});

test('packages/core imports only its own layer or a lower one, and never an app', () => {
	for (const file of sourceFiles('packages/core/src')) {
		for (const specifier of importsOf(file)) {
			assert.ok(!specifier.startsWith('@agent-planner/'), `${file} imports ${specifier}: core reaches its own modules by relative path and never an app`);
			if (!specifier.startsWith('.')) continue;
			const target = path.relative(repoRoot, path.join(path.dirname(path.join(repoRoot, file)), specifier));
			assert.ok(target.startsWith(path.join('packages', 'core', 'src')), `${file} imports ${specifier}, outside packages/core/src`);
			assert.ok(layerOf(target) <= layerOf(file), `${file} (${LAYERS[layerOf(file)]}) imports ${specifier} (${LAYERS[layerOf(target)]}), a higher layer`);
		}
	}
});

test('an app reaches shared code only through @agent-planner/core and never another app, and only its tests import @agent-planner/test-support', () => {
	for (const app of readdirSync(path.join(repoRoot, 'apps'))) {
		const appDir = path.join('apps', app);
		for (const file of sourceFiles(appDir)) {
			for (const specifier of importsOf(file)) {
				if (specifier.startsWith('@agent-planner/test-support/')) assert.ok(file.startsWith(path.join(appDir, 'test') + path.sep), `${file} imports ${specifier}: only test files may use the shared test code`);
				if (!specifier.startsWith('.')) continue;
				const target = path.relative(repoRoot, path.join(path.dirname(path.join(repoRoot, file)), specifier));
				assert.ok(target.startsWith(appDir + path.sep), `${file} imports ${specifier}, outside ${appDir}: use @agent-planner/core/... for shared code`);
			}
		}
	}
});

// The page's add-on registry and each app's gateway (specs/addons/README.md): everything else asks them, so turning an add-on off leaves
// nothing pointing at its folder.
const ADDON_REGISTRY_FILES = [
	path.join('apps', 'web', 'ui', 'addons', 'registry.ts'),
	path.join('apps', 'web', 'ui', 'addons', 'installed.ts'),
	path.join('apps', 'server', 'src', 'addons', 'installed.ts'),
	path.join('apps', 'cli', 'src', 'addons', 'installed.ts'),
	path.join('apps', 'hooks', 'src', 'addons', 'installed.ts'),
];

/** `outside` for a file in no addons/ folder, `gateway` for one directly in one, else the add-on folder it sits in. */
function addonPlaceOf(file: string): string {
	const parts = file.split(path.sep);
	const at = parts.indexOf('addons');
	if (at === -1) return 'outside';
	return at >= parts.length - 2 ? 'gateway' : parts.slice(0, at + 2).join(path.sep);
}

test('code outside an addons/ folder imports an add-on only through the registry files, and no add-on imports another', () => {
	let addonImports = 0;
	for (const dir of ['packages/core/src', ...readdirSync(path.join(repoRoot, 'apps')).map((app) => path.join('apps', app))]) {
		for (const file of sourceFiles(dir)) {
			// An app's tests (apps/<app>/test/<feature>/) test an add-on's own modules: the rule is about the product code.
			if (file.split(path.sep)[2] === 'test') continue;
			const from = addonPlaceOf(file);
			for (const specifier of importsOf(file)) {
				if (!specifier.startsWith('.')) continue;
				const target = path.relative(repoRoot, path.join(path.dirname(path.join(repoRoot, file)), specifier));
				const to = addonPlaceOf(target);
				if (to === 'outside') continue;
				addonImports += 1;
				if (from === 'outside') assert.ok(ADDON_REGISTRY_FILES.includes(target), `${file} imports ${specifier}: outside addons/, reach an add-on through ${ADDON_REGISTRY_FILES.join(' or ')}`);
				else if (from !== 'gateway' && to !== 'gateway') assert.equal(to, from, `${file} imports ${specifier}: an add-on never reaches into another's folder, only through the registry`);
			}
		}
	}
	assert.ok(addonImports > 0, 'no import reaches an addons/ folder: the rule checks nothing');
});
