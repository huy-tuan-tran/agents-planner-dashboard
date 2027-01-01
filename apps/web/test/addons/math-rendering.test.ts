// How a formula reaches the page (apps/web/ui/addons/math/MathTree.svelte): as elements of its own, never as markup, with only the attributes the walker
// allows bound by name. Source checks, like chat-rendering.test.ts: a component cannot be mounted in a unit test.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import { fileURLToPath } from 'node:url';

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui');
const read = (name: string) => readFileSync(path.join(uiDir, name), 'utf8');
const markup = (source: string) => source.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');

const mathTree = markup(read('addons/math/MathTree.svelte'));
const element = /<svelte:element\b([\s\S]*?)>\{#each/.exec(mathTree)?.[1] ?? '';
const bound = [...element.matchAll(/^\s*([a-z:]+)=\{([^}]*)\}\s*$/gm)].map((match) => ({ name: match[1] ?? '', value: match[2] ?? '' }));

// MathAttributes of math-tree.ts, minus `display` (the root's CSS decides it).
const BOUND_NAMES = ['displaystyle', 'scriptlevel', 'mathvariant', 'mathcolor', 'mathbackground', 'mathsize', 'width', 'height', 'depth', 'lspace', 'rspace', 'voffset', 'minsize', 'maxsize', 'linethickness', 'rowspacing', 'columnspacing', 'columnalign', 'columnlines', 'rowlines', 'notation', 'linebreak', 'stretchy', 'fence', 'separator', 'accent', 'accentunder', 'largeop', 'symmetric', 'movablelimits'];

test('MathTree.svelte makes MathML elements: the namespace is an expression, and the tag comes from the checked tree', () => {
	assert.ok(element.length > 0, 'the walk found the element');
	assert.match(element, /this=\{node\.tag\}/);
	assert.match(element, /xmlns=\{MATHML_NS\}/);
	assert.match(read('addons/math/math-tree.ts'), /export const MATHML_NS = 'http:\/\/www\.w3\.org\/1998\/Math\/MathML'/);
});

test('MathTree.svelte binds only the allowed attributes, each by name from node.attributes, and no spread or markup', () => {
	assert.doesNotMatch(mathTree, /\{@html\b/);
	assert.doesNotMatch(mathTree, /\{\.\.\./, 'no attribute spread');
	const named = bound.filter((entry) => entry.name !== 'this' && entry.name !== 'xmlns');
	assert.deepEqual(named.map((entry) => entry.name), BOUND_NAMES);
	for (const entry of named) assert.equal(entry.value, `node.attributes.${entry.name}`, `${entry.name} comes from the checked attributes`);
	for (const forbidden of ['style', 'href', 'xlink:href', 'src', 'srcdoc', 'class', 'is', 'onclick']) assert.ok(!bound.some((entry) => entry.name === forbidden), `${forbidden} is never bound`);
	assert.doesNotMatch(mathTree, /\bstyle:|\bclass:|\buse:|\bbind:|\bon[a-z]+=/);
});

test('every attribute MathTree.svelte binds has a check in the walker, and the walker lists no other', () => {
	const walker = read('addons/math/math-tree.ts');
	const checks = /const ATTRIBUTE_CHECKS[\s\S]*?\n\};/.exec(walker)?.[0] ?? '';
	const checked = [...checks.matchAll(/^\t([a-z]+):/gm)].map((match) => match[1]);
	assert.deepEqual([...checked].sort(), [...BOUND_NAMES].sort());
});

test('the formula components draw no markup string and ask for no network', () => {
	for (const name of ['addons/math/MathTree.svelte', 'addons/math/MathText.svelte', 'addons/math/math-tree.ts', 'addons/math/math-render.ts']) {
		const source = read(name);
		assert.doesNotMatch(source, /\{@html\b|innerHTML|outerHTML|insertAdjacentHTML|DOMParser|createContextualFragment|fetch\(/, name);
	}
});

test('KaTeX is a static import, so it is built into app.js, and only math-render.ts imports it', () => {
	const importers: string[] = [];
	for (const name of readdirSync(uiDir, { recursive: true, encoding: 'utf8' }).filter((file) => /\.(ts|svelte)$/.test(file))) {
		const source = read(name);
		assert.doesNotMatch(source, /\bimport\s*\(/, `${name}: the page is one built file, no dynamic import`);
		if (/from 'katex'/.test(source)) importers.push(name);
	}
	assert.deepEqual(importers, ['addons/math/math-render.ts']);
});

test('an inline formula is contained in its column, as display math is', () => {
	const style = /<style>([\s\S]*)<\/style>/.exec(read('addons/math/MathText.svelte'))?.[1] ?? '';
	const inline = /\.math-text:not\(\.math-display\)\s*\{([^}]*)\}/.exec(style)?.[1] ?? '';
	assert.match(inline, /display:\s*inline-block/);
	assert.match(inline, /max-width:\s*100%/);
	assert.match(inline, /overflow-x:\s*auto/);
	assert.match(style, /\.math-display\s*\{[^}]*overflow-x:\s*auto/);
});
