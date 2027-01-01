<script lang="ts">
	// The project page (/project/<id>): its header with the project's main session, the tabs Main session (the project main session's chat),
	// Plans, Tasks (the tasks on the project itself), Docs (the project's, then each plan's), Traces and Sub chats (its plan sessions and task peers), and the right sidebar with Review
	// (the project's own items, then what waits in each plan) above Live activity. The plan page's sections are shared: the connection gives
	// them the project's snapshot in the plan page's shape. The Sessions sidebar on the left lists the active sessions, one click to each;
	// the Now strip above it, first in the left column, says what runs now and what waits on the user.
	import { onMount } from 'svelte';
	import UpdateBanner from '../header/UpdateBanner.svelte';
	import TabBar from '../tabs/TabBar.svelte';
	import ReviewSection from '../review/ReviewSection.svelte';
	import DetailPanel from '../detail/DetailPanel.svelte';
	import DocsTab from '../docs/DocsTab.svelte';
	import Lightbox from '../docs/Lightbox.svelte';
	import CommitDialog from '../detail/CommitDialog.svelte';
	import TracesSection from '../traces/TracesSection.svelte';
	import ChatSection from '../chat/ChatSection.svelte';
	import ProjectHeader from '../project/ProjectHeader.svelte';
	import NowStrip from '../project/NowStrip.svelte';
	import ProjectPlansTab from '../project/ProjectPlansTab.svelte';
	import TaskBoard from '../task-board/TaskBoard.svelte';
	import TaskDialog from '../task-board/TaskDialog.svelte';
	import RightSidebar from './RightSidebar.svelte';
	import PhoneSummary from '../project/PhoneSummary.svelte';
	import SessionNav from '../sessions/SessionNav.svelte';
	import StorageCard from '../storage/StorageCard.svelte';
	import { startConnection } from '../lib/connection.ts';
	import { startTabs } from '../tabs/route.svelte.ts';
	import { addonSections, addonTabs } from '../addons/installed.ts';

	// The add-ons' tabs that are on (the Map, Sub chats); each draws its own tabpanel.
	const extraTabs = addonTabs();
	// The add-ons' sections under the tab bar that are on (none today).
	const projectSections = addonSections('project');

	onMount(() => {
		startTabs();
		startConnection();
	});

	// A phone's one summary line opens the three left rows below it (style.css, max-width 700px).
	let phoneOpen = $state(false);
	let sidebarWidth = $state<number | null>(null);
</script>

<UpdateBanner />
<div class="layout project-layout" style:--sidebar-width={sidebarWidth === null ? undefined : `${sidebarWidth}px`}>
	<DetailPanel />
	<div class="left-col" id="left-col" data-phone-open={phoneOpen ? '' : undefined}><PhoneSummary bind:open={phoneOpen} /><NowStrip /><SessionNav /><StorageCard /></div>
	<main>
		<ProjectHeader />
		<TabBar />
		{#each projectSections as Section, index (index)}
			<Section />
		{/each}
		<ChatSection />
		<ProjectPlansTab />
		{#each extraTabs as tab (tab.id)}
			{@const Panel = tab.component}
			<Panel />
		{/each}
		<TaskBoard tab />
		<DocsTab />
		<TracesSection />
	</main>
	<RightSidebar onWidth={(width) => (sidebarWidth = width)}><ReviewSection /></RightSidebar>
</div>
<Lightbox />
<CommitDialog />
<TaskDialog />
