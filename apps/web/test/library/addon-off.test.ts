// The library as an add-on (specs/addons/library.md, "The add-on and its off state"): its page and its section of the plans page are handed
// out by the page's registry only while the add-on is on, and the page reaches them only through the registry. The components are Svelte,
// which these tests do not load, so the registry gets stand-ins and the library's register.ts, app.ts and PlansPage.svelte are read as source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { addonPageAt, addonSections, clearRegistryForTests, registerPage, registerSection } from '../../ui/addons/registry.ts';

const ui = path.join(import.meta.dir, '..', '..', 'ui');
const read = (...parts: string[]): string => readFileSync(path.join(ui, ...parts), 'utf8');
const fakePage = (() => {}) as unknown as Component;
const fakeSection = (() => {}) as unknown as Component;

afterEach(() => {
	overrideAddonForTests('library', null);
	clearRegistryForTests();
});

test('with the library on, /library draws its page and the plans page its section', () => {
	registerPage('library', { segment: 'library', component: fakePage });
	registerSection('library', 'plans', fakeSection);
	assert.equal(addonPageAt('/library'), fakePage);
	assert.equal(addonPageAt('/'), null);
	assert.equal(addonPageAt('/library/x'), null);
	assert.deepEqual(addonSections('plans'), [fakeSection]);
	assert.throws(() => registerPage('peers', { segment: 'library', component: fakePage }), /already registered/);
});

test('with the library off, no page and no section are handed out, and the page asks only the registry for them', () => {
	registerPage('library', { segment: 'library', component: fakePage });
	registerSection('library', 'plans', fakeSection);
	overrideAddonForTests('library', false);
	assert.equal(addonPageAt('/library'), null);
	assert.deepEqual(addonSections('plans'), []);

	const register = read('addons', 'library', 'register.ts');
	assert.match(register, /registerPage\('library', \{ segment: 'library', component: LibraryPage \}\)/);
	assert.match(register, /registerSection\('library', 'plans', LibrarySection\)/);
	assert.match(read('addons', 'installed.ts'), /import '\.\/library\/register\.ts';/);
	const app = read('app.ts');
	assert.match(app, /addonPageAt\(pagePathOf\(location\.pathname\)\)/);
	assert.doesNotMatch(app, /Library/);
	const plans = read('pages', 'PlansPage.svelte');
	assert.match(plans, /addonSections\('plans'\)/);
	assert.doesNotMatch(plans, /LibrarySection/);
});
