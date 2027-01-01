// The chat engine's Brainstorm session control is a section of the Brainstorm heading (slot `brainstorm-head`): handed out while the add-on is on, left out while it is off.
import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { addonSections, clearRegistryForTests, registerSection } from '../../ui/addons/registry.ts';

const fake = (() => {}) as unknown as Component;

afterEach(() => {
	overrideAddonForTests('chat-engine', null);
	clearRegistryForTests();
});

test('a Brainstorm-heading section of the chat engine shows while it is on and is left out while it is off, and the plans slot is separate', () => {
	registerSection('chat-engine', 'brainstorm-head', fake);
	registerSection('library', 'plans', fake);
	assert.equal(addonSections('brainstorm-head').length, 1);
	assert.equal(addonSections('plans').length, 1);
	overrideAddonForTests('chat-engine', false);
	assert.equal(addonSections('brainstorm-head').length, 0);
	assert.equal(addonSections('plans').length, 1);
});
