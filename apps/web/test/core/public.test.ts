// The front-end files themselves: public/ holds only the page shells, the not-built notice, the stylesheet and the build, and nothing in ui/
// may write markup into the page (no innerHTML in a module, no {@html} in a component). The HTML doc sandbox is checked in
// apps/web/test/docs/html-sandbox.test.ts, the deep links in apps/web/test/review-items/detail-routes.test.ts, and that the server serves
// the built app in e2e/core/public.test.ts.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const publicDir = path.join(webDir, 'public');
const uiDir = path.join(webDir, 'ui');

const read = (dir: string, names: string[]) => names.map((name): [string, string] => [path.join(path.basename(dir), name), readFileSync(path.join(dir, name), 'utf8')]);
const uiSources = () => read(uiDir, readdirSync(uiDir, { recursive: true, encoding: 'utf8' }).filter((name) => /\.(ts|svelte)$/.test(name)));

test('public/ holds only the shells, the not-built notice, the stylesheet and the build: every page module is under ui/', () => {
	assert.deepEqual(readdirSync(publicDir).filter((name) => name !== 'dist').sort(), ['not-built.html', 'plan.html', 'plans.html', 'style.css']);
});

test('no front-end file writes markup into the page', () => {
	assert.ok(uiSources().length > 0, 'the walk found the modules');
	for (const [name, text] of uiSources()) {
		assert.doesNotMatch(text, /\.innerHTML\s*=(?!=)/, `${name}: innerHTML is never assigned`);
		assert.doesNotMatch(text, /insertAdjacentHTML|document\.write\(|\.outerHTML\s*=(?!=)/, `${name}: no other way to write markup either`);
	}
});

test('no component renders a string as markup: untrusted text goes only through {...} text interpolation', () => {
	const components = uiSources().filter(([name]) => name.endsWith('.svelte'));
	assert.ok(components.length > 0, 'the walk found the components');
	for (const [name, text] of components) assert.doesNotMatch(text, /\{@html\b/, `${name}: {@html} is never used`);
});
