// The page follows its dashboard's add-on switch (specs/addons/README.md, "The switch"): GET /api/addons is read into the page, the registry hands out
// nothing of an add-on that is off and everything again when it is on, and a read that changed nothing (or failed) says so.
import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { ADDON_IDS, overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { loadAddonSwitch, pageAddonOn } from '../../ui/lib/addon-switch.ts';
import { clearRegistryForTests, registerRenderer, rendererFor } from '../../ui/addons/registry.ts';
import { parseInline } from '../../ui/lib/markdown.ts';

const realFetch = globalThis.fetch;
const serve = (body: unknown, ok = true) => {
	globalThis.fetch = (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
};
const states = (off: string[]) => ({ addons: ADDON_IDS.map((name) => ({ name, title: name, on: !off.includes(name) })) });
const fakeMath = (() => {}) as unknown as Component<{ source: string; display: boolean }>;

afterEach(() => {
	globalThis.fetch = realFetch;
	for (const id of ADDON_IDS) overrideAddonForTests(id, null);
	clearRegistryForTests();
});

test('math switched off on the server hides its renderer and the page reports a change; switched on again it is back', async () => {
	registerRenderer('math', 'math', fakeMath);
	serve(states([]));
	assert.equal(await loadAddonSwitch(), false, 'the same as the defaults: no change');
	assert.equal(rendererFor('math'), fakeMath);

	serve(states(['math']));
	assert.equal(await loadAddonSwitch(), true);
	assert.equal(pageAddonOn('math'), false);
	assert.equal(pageAddonOn('library'), true);
	assert.equal(rendererFor('math'), null);
	assert.ok(!parseInline('$x^2$').some((part) => part.type === 'math'), 'markdown keeps the TeX source as text');

	assert.equal(await loadAddonSwitch(), false, 'the same again: no change');
	serve(states([]));
	assert.equal(await loadAddonSwitch(), true);
	assert.equal(rendererFor('math'), fakeMath);
});

test('a failed or odd read changes nothing, and the test override still wins', async () => {
	serve(states(['library']));
	await loadAddonSwitch();
	assert.equal(pageAddonOn('library'), false);
	serve({}, false);
	assert.equal(await loadAddonSwitch(), false);
	serve({ addons: 'no' });
	assert.equal(await loadAddonSwitch(), false);
	globalThis.fetch = (async () => {
		throw new Error('offline');
	}) as unknown as typeof fetch;
	assert.equal(await loadAddonSwitch(), false);
	assert.equal(pageAddonOn('library'), false, 'what was read is kept');
	overrideAddonForTests('library', true);
	assert.equal(pageAddonOn('library'), true);
	serve(states([]));
	overrideAddonForTests('library', null);
	await loadAddonSwitch();
});
