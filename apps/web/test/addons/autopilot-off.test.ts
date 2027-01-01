// The autopilot add-on's page parts (specs/addons/autopilot.md): its switch and banner are sections of the project page's and a plan page's header,
// handed out by the registry only while the add-on is on, so with it off the page draws no autopilot toggle, banner or trail.
import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import type { Component } from 'svelte';
import { overrideAddonForTests } from '@agent-planner/core/domain/addons.ts';
import { addonSections, clearRegistryForTests, registerSection } from '../../ui/addons/registry.ts';

const bar = (() => {}) as unknown as Component;
const banner = (() => {}) as unknown as Component;

afterEach(() => {
	overrideAddonForTests('autopilot', null);
	clearRegistryForTests();
});

test('the project header and plan header sections of autopilot are handed out only while it is on', () => {
	registerSection('autopilot', 'project-header', bar);
	registerSection('autopilot', 'plan-header', banner);
	assert.deepEqual([addonSections('project-header'), addonSections('plan-header')], [[bar], [banner]]);
	overrideAddonForTests('autopilot', false);
	assert.deepEqual([addonSections('project-header'), addonSections('plan-header')], [[], []]);
});
