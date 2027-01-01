<script lang="ts">
	// The plan page: the Sessions sidebar above the task board on the left; the header, the tabs (Main session first) and the danger zone in the middle; Review and Live
	// activity in the right sidebar.
	import { onMount } from 'svelte';
	import UpdateBanner from '../header/UpdateBanner.svelte';
	import PlanHeader from '../header/PlanHeader.svelte';
	import TaskBoard from '../task-board/TaskBoard.svelte';
	import TaskDialog from '../task-board/TaskDialog.svelte';
	import TabBar from '../tabs/TabBar.svelte';
	import OverviewTab from '../overview/OverviewTab.svelte';
	import ReviewSection from '../review/ReviewSection.svelte';
	import DetailPanel from '../detail/DetailPanel.svelte';
	import DocsTab from '../docs/DocsTab.svelte';
	import Lightbox from '../docs/Lightbox.svelte';
	import CommitDialog from '../detail/CommitDialog.svelte';
	import PlanDocTab from '../plan-doc/PlanDocTab.svelte';
	import TracesSection from '../traces/TracesSection.svelte';
	import DangerZone from '../danger/DangerZone.svelte';
	import ChatSection from '../chat/ChatSection.svelte';
	import RightSidebar from './RightSidebar.svelte';
	import SessionNav from '../sessions/SessionNav.svelte';
	import StorageCard from '../storage/StorageCard.svelte';
	import { startConnection } from '../lib/connection.ts';
	import { startTabs } from '../tabs/route.svelte.ts';
	import { addonTabs } from '../addons/installed.ts';

	// The add-ons' tabs that are on (Sub chats); each draws its own tabpanel.
	const extraTabs = addonTabs();

	// Once the markup is in the page: the remembered tab and the route (they show and hide the panels), then the snapshots.
	onMount(() => {
		startTabs();
		startConnection();
	});

	let sidebarWidth = $state<number | null>(null);
</script>

<UpdateBanner />
<div class="layout" style:--sidebar-width={sidebarWidth === null ? undefined : `${sidebarWidth}px`}>
<DetailPanel />
<div class="left-col"><SessionNav /><TaskBoard /><StorageCard /></div>
<main>
	<PlanHeader />
	<TabBar />
	<ChatSection />
	<OverviewTab />
	<DocsTab />
	<PlanDocTab />
	<TracesSection />
	{#each extraTabs as tab (tab.id)}
		{@const Panel = tab.component}
		<Panel />
	{/each}
	<DangerZone />
</main>
	<RightSidebar onWidth={(width) => (sidebarWidth = width)}><ReviewSection /></RightSidebar>
</div>
<TaskDialog />
<Lightbox />
<CommitDialog />
