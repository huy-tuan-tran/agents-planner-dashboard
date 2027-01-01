// The add-on switch (packages/core/src/domain/addons.ts) and the page's registry (apps/web/ui/addons/registry.ts): every add-on is on until
// the user picks how the switch works, a renderer or tab of an add-on that is off is not handed out, and with math off markdown keeps the
// TeX source as text.
import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { ADDONS, ADDON_IDS, isAddonOn, overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { addonTabs, clearRegistryForTests, registerRenderer, registerTab, rendererFor } from '../../ui/addons/registry.ts';
import type { MathRendererProps } from '../../ui/addons/registry.ts';
import { parseInline, parseMarkdown } from '../../ui/lib/markdown.ts';

const fakeMath = (() => {}) as unknown as Component<MathRendererProps>;
const fakeTab = (() => {}) as unknown as Component;

afterEach(() => {
	for (const id of ADDON_IDS) overrideAddonForTests(id, null);
	clearRegistryForTests();
});

test('the add-on list is the W8 proposal\'s, each with a title and at least one plug point, and every add-on is on by default', () => {
	assert.deepEqual(ADDONS.map((addon) => addon.id), [...ADDON_IDS]);
	assert.deepEqual([...ADDON_IDS].sort(), ['autopilot', 'chat-engine', 'chat-visuals', 'harness-eval', 'improvement', 'library', 'map', 'math', 'network-view', 'peers']);
	for (const addon of ADDONS) {
		assert.ok(addon.title.length > 0, addon.id);
		assert.ok(addon.plugs.length > 0, addon.id);
		assert.equal(isAddonOn(addon.id), true, addon.id);
	}
});

test('the test override turns one add-on off and back, and leaves the others on', () => {
	overrideAddonForTests('math', false);
	assert.equal(isAddonOn('math'), false);
	assert.equal(isAddonOn('library'), true);
	overrideAddonForTests('math', null);
	assert.equal(isAddonOn('math'), true);
});

test('a registered renderer is handed out while its add-on is on, and not while it is off', () => {
	assert.equal(rendererFor('math'), null, 'nothing registered');
	registerRenderer('math', 'math', fakeMath);
	assert.equal(rendererFor('math'), fakeMath);
	overrideAddonForTests('math', false);
	assert.equal(rendererFor('math'), null);
});

test('a renderer kind has one owner, and a tab id is registered once', () => {
	registerRenderer('math', 'math', fakeMath);
	assert.throws(() => registerRenderer('math', 'chat-visuals', fakeMath), /already registered by math/);
	registerTab('library', { id: 'library', title: 'Library', component: fakeTab });
	assert.throws(() => registerTab('peers', { id: 'library', title: 'Library', component: fakeTab }), /already registered/);
});

test('the tabs of add-ons that are off are left out, in registration order otherwise', () => {
	registerTab('library', { id: 'library', title: 'Library', component: fakeTab });
	registerTab('peers', { id: 'chats', title: 'Chats', component: fakeTab });
	assert.deepEqual(addonTabs().map((tab) => tab.id), ['library', 'chats']);
	overrideAddonForTests('library', false);
	assert.deepEqual(addonTabs().map((tab) => tab.id), ['chats']);
});

test('with math on, markdown finds formulas; with math off, it keeps their TeX source as text', () => {
	const text = 'Area $\\pi r^2$ and \\(x\\).';
	assert.deepEqual(parseInline(text).filter((part) => part.type === 'math').map((part) => part.value), ['\\pi r^2', 'x']);
	const doc = 'Intro\n\n$$\na^2 + b^2\n$$\n\n```math\nE = mc^2\n```';
	assert.deepEqual(parseMarkdown(doc).map((block) => block.type), ['paragraph', 'math', 'math']);

	overrideAddonForTests('math', false);
	assert.deepEqual(parseInline(text), [{ type: 'text', value: text }]);
	const blocks = parseMarkdown(doc);
	assert.deepEqual(blocks.map((block) => block.type), ['paragraph', 'paragraph', 'code']);
	assert.deepEqual(blocks[1]?.type === 'paragraph' ? blocks[1].inline : null, [{ type: 'text', value: '$$ a^2 + b^2 $$' }]);
	assert.equal(blocks[2]?.type === 'code' ? blocks[2].text : null, 'E = mc^2');
});
