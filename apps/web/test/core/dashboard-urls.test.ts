// Every URL the page builds names its dashboard (ui/lib/base.ts): on the machine server a page lives under /d/<name>/ and a root-absolute
// /api/..., /events, /plan/..., /project/..., /library or /chat-visual/... would reach the machine server itself or another dashboard. So each
// such string in ui/ is the argument of url(), and so are the home links ('/', href="/"). Comments are prose and not checked.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'bun:test';
import { dashboardBaseOf, dashboardNameOf, pagePathOf, perDashboardKey, url } from '../../ui/lib/base.ts';

const uiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ui');
const sources = readdirSync(uiDir, { recursive: true, encoding: 'utf8' }).filter((name) => /\.(ts|svelte)$/.test(name) && name !== path.join('lib', 'base.ts'));
const ROUTE_STRING_RE = /(url\()?(['"`])\/(api\/|events|plan\/|project\/|library|chat-visual\/|ws\b)/g;
/** A home link: '/' where a link or a navigation takes it (a bare '/' elsewhere is a path separator). */
const HOME_LINK_RE = /(?:href=|href:\s*|assign\(|replace\()(['"])\/\1/g;
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');

test('no route URL in ui/ outside url()', () => {
	assert.ok(sources.length > 50, 'the walk found the modules');
	const found: string[] = [];
	for (const name of sources) {
		const code = withoutComments(readFileSync(path.join(uiDir, name), 'utf8'));
		for (const match of code.matchAll(ROUTE_STRING_RE)) if (!match[1]) found.push(`ui/${name}: ${code.slice(match.index, match.index + 40)}`);
		for (const match of code.matchAll(HOME_LINK_RE)) found.push(`ui/${name}: ${match[0]}`);
	}
	assert.deepEqual(found, [], 'wrap the URL in url() from ui/lib/base.ts');
});

test('the guard sees the shapes it looks for', () => {
	const flagged = (code: string) => [...code.matchAll(ROUTE_STRING_RE)].filter((match) => !match[1]).length + [...code.matchAll(HOME_LINK_RE)].length;
	assert.equal(flagged("fetch('/api/plans')"), 1);
	assert.equal(flagged('href: `/plan/${id}`'), 1);
	assert.equal(flagged('<a href="/">home</a>'), 1);
	assert.equal(flagged("fetch(url('/api/plans')); href: url(`/plan/${id}`); location.assign(url('/'))"), 0);
	assert.equal(flagged("'/style.css'; '/app.js'; path.split('/')"), 0, 'shared files and plain slashes are not routes');
});

test("the page's dashboard comes from its path", () => {
	assert.equal(dashboardBaseOf('/d/shop/plan/alpha'), '/d/shop');
	assert.equal(dashboardNameOf('/d/shop.v2/library'), 'shop.v2');
	assert.equal(pagePathOf('/d/shop/plan/alpha'), '/plan/alpha');
	assert.equal(pagePathOf('/d/shop'), '/');
	assert.equal(pagePathOf('/plan/alpha'), '/plan/alpha', 'single mode: no prefix');
	assert.equal(dashboardBaseOf('/d/Shop/x'), '', 'not a dashboard name');
	assert.equal(dashboardBaseOf('/dx/shop'), '');
	assert.equal(url('/api/plans'), '/api/plans', 'no location in a unit test: single mode');
	assert.equal(perDashboardKey('dashboard.tab'), 'dashboard.tab');
});
