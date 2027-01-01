// The Map add-on switched off on the page: the project page's tabs leave out Map (specs/addons/map.md).
import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { addonTabs, clearRegistryForTests, registerTab } from '../../ui/addons/registry.ts';
import { PROJECT_TABS, projectTabs } from '../../ui/tabs/tab-route.ts';

const fakeTab = (() => {}) as unknown as Component;

afterEach(() => {
	overrideAddonForTests('map', null);
	clearRegistryForTests();
});

test('a project page has the Map tab after Plans while the map add-on is on, and none while it is off', () => {
	registerTab('map', { id: 'map', title: 'Map', component: fakeTab });
	registerTab('peers', { id: 'chats', title: 'Sub chats', component: fakeTab });
	assert.deepEqual(projectTabs(addonTabs().map((tab) => tab.id)), [...PROJECT_TABS]);
	overrideAddonForTests('map', false);
	assert.deepEqual(projectTabs(addonTabs().map((tab) => tab.id)), ['main', 'plans', 'tasks', 'docs', 'traces', 'chats']);
});
