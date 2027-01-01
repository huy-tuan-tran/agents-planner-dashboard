<script lang="ts">
	// The tab bar: Main session | Overview | Docs | Plan document | Traces | Sub chats on a plan page, Main session | Plans | Docs | Traces |
	// Sub chats on a project page, with Tasks (the project's own tasks) after Plans (Review is the right sidebar). ARIA tabs: one tab takes Tab (roving tabindex), arrows wrap around, Home and
	// End jump; choosing a tab leaves an open detail page. The Docs and Plan document badges count open comments, the Sub chats badge the peers.
	import type { TabName } from '../lib/types.ts';
	import { live } from '../lib/live.svelte.ts';
	import { chooseTab, pageTabs, tabRoute } from './route.svelte.ts';
	import { tabAfterKey, tabCounts } from './tab-route.ts';

	const LABELS: Record<TabName, { label: string; counted: boolean }> = {
		main: { label: 'Sessions', counted: false },
		overview: { label: 'Overview', counted: false },
		plans: { label: 'Plans', counted: false },
		map: { label: 'Map', counted: false },
		tasks: { label: 'Tasks', counted: false },
		docs: { label: 'Docs', counted: true },
		plan: { label: 'Plan document', counted: true },
		traces: { label: 'Traces', counted: false },
		chats: { label: 'Sub chats', counted: true },
	};
	// A plan page's tabs, or a project page's (route.svelte.ts picks them by the page).
	const tabs = pageTabs.map((name) => ({ name, ...LABELS[name] }));
	// No badge text before the first snapshot, as the static markup had.
	const counts = $derived(live.payload ? tabCounts(live.payload) : null);
	const peerCount = $derived((live.project?.peers ?? live.payload?.peers ?? []).length);
	function countOf(name: TabName): number {
		if (!counts) return 0;
		if (name === 'chats') return peerCount;
		return name === 'docs' || name === 'plan' ? counts[name] : 0;
	}

	// On a phone the tabs scroll sideways in one row (style.css): keep the selected tab in view, by moving the row only, never the page.
	let row = $state<HTMLDivElement | null>(null);
	$effect(() => {
		const selected = row?.querySelector<HTMLElement>(`#tab-${tabRoute.activeTab}`);
		if (!row || !selected) return;
		if (selected.offsetLeft < row.scrollLeft || selected.offsetLeft + selected.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = selected.offsetLeft - 12;
	});

	function onKeydown(event: KeyboardEvent, name: TabName): void {
		const next = tabAfterKey(event.key, name, pageTabs);
		if (!next) return;
		event.preventDefault();
		chooseTab(next, { focus: true });
	}
</script>

<div class="tabs" role="tablist" bind:this={row} aria-label="Dashboard views">
	{#each tabs as tab (tab.name)}
		{@const selected = tabRoute.activeTab === tab.name}
		<button
			type="button"
			class="tab"
			role="tab"
			id="tab-{tab.name}"
			data-tab={tab.name}
			aria-controls="panel-{tab.name}"
			aria-selected={selected}
			tabindex={selected ? 0 : -1}
			onclick={() => chooseTab(tab.name)}
			onkeydown={(event) => onKeydown(event, tab.name)}
			>{tab.label}{#if tab.counted}{' '}<span class="tab-count" id="tab-count-{tab.name}" hidden={countOf(tab.name) === 0}>{counts ? countOf(tab.name) : ''}</span>{/if}</button
		>
	{/each}
</div>
