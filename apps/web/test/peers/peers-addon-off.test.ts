// The peers add-on off (specs/addons/peers.md): the Sub chats tab is left out of both pages' tab bars; with the add-on on the tab is where it was.
// The tab's registration (addons/peers/register.ts) is the same one the Map's is, handed out by the registry only while its add-on is on.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { addonTabs, clearRegistryForTests, registerTab } from '../../ui/addons/registry.ts';
import { PROJECT_TABS, TABS, planTabs, projectTabs } from '../../ui/tabs/tab-route.ts';

const fakeTab = (() => {}) as unknown as Component;
const onTabs = () => addonTabs().map((tab) => tab.id);

beforeEach(() => {
	registerTab('map', { id: 'map', title: 'Map', component: fakeTab });
	registerTab('peers', { id: 'chats', title: 'Sub chats', component: fakeTab });
});
afterEach(() => {
	overrideAddonForTests('peers', null);
	clearRegistryForTests();
});

test('the Sub chats tab is on a plan page and a project page while the peers add-on is on', () => {
	assert.deepEqual(planTabs(onTabs()), [...TABS]);
	assert.deepEqual(projectTabs(onTabs()), [...PROJECT_TABS]);
});

test('with the peers add-on off the Sub chats tab is on neither page, and the other tabs are as they were', () => {
	overrideAddonForTests('peers', false);
	assert.deepEqual(planTabs(onTabs()), TABS.filter((tab) => tab !== 'chats'));
	assert.deepEqual(projectTabs(onTabs()), PROJECT_TABS.filter((tab) => tab !== 'chats'));
});
