// The Map registers as a project page tab, after Plans (tab-route.ts projectTabs): the project's plans and tasks in time, drawn by
// ProjectMapTab.svelte. With the add-on off the tab bar has no Map and #map opens nothing.
import { registerTab } from '../registry.ts';
import ProjectMapTab from './ProjectMapTab.svelte';

registerTab('map', { id: 'map', title: 'Map', component: ProjectMapTab });
