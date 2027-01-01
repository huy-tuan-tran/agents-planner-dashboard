<script lang="ts">
	// The Traces tab: one expandable tree per workflow. ARIA tree: arrows move, Right/Left open/close, Enter toggles.
	import { onMount } from 'svelte';
	import type { TraceNode } from '@agent-planner/core/types/trace.ts';
	import { live } from '../lib/live.svelte.ts';
	import ItemTags from '../review/ItemTags.svelte';
	import { kindTag } from '../review/item-tags.ts';
	import { actorLabel, buildTraceTree, eventKey, eventKindTag, folderKey, folderSummary, treeItemKeys } from './trace-tree.ts';
	import { collapseAll, expandAll, openTrace, toggleTrace, traceView } from './traces-state.svelte.ts';

	const traces = $derived(live.payload?.traces ?? []);
	const filter = $derived(traceView.filter.trim().toLowerCase());
	const tree = $derived(buildTraceTree(traces, filter));
	// A filter opens the whole branch it keeps.
	const isOpen = (trace: string) => filter !== '' || traceView.open.has(trace);
	const itemKeys = $derived(treeItemKeys(tree, isOpen));
	const tabbableKey = $derived(traceView.focusKey !== null && itemKeys.includes(traceView.focusKey) ? traceView.focusKey : (itemKeys[0] ?? null));
	let treeElement = $state<HTMLUListElement | null>(null);

	// First visit: open the newest top-level trace so there is something to see.
	$effect.pre(() => {
		if (traceView.seeded) return;
		const newestRoot = traces.find((entry) => !entry.depth);
		if (!newestRoot) return;
		traceView.open.add(newestRoot.trace);
		traceView.seeded = true;
	});

	onMount(() => {
		const onOpenTrace = (event: Event) => {
			if (event instanceof CustomEvent && typeof event.detail === 'string') openTrace(event.detail);
		};
		window.addEventListener('dashboard:open-trace', onOpenTrace);
		return () => window.removeEventListener('dashboard:open-trace', onOpenTrace);
	});

	function focusItem(next: HTMLElement | null | undefined): void {
		if (!next) return;
		traceView.focusKey = next.dataset.key ?? null;
		next.focus();
	}

	function onTreeKeydown(event: KeyboardEvent): void {
		const item = event.target instanceof Element ? event.target.closest<HTMLElement>('[role=treeitem]') : null;
		if (!item || !treeElement) return;
		const items = [...treeElement.querySelectorAll<HTMLElement>('[role=treeitem]')];
		const index = items.indexOf(item);
		const folder = item.hasAttribute('aria-expanded');
		const open = item.getAttribute('aria-expanded') === 'true';
		const key = item.dataset.key ?? '';
		// An event row (`e:...`) is never a folder, so only a folder's trace (`t:<trace>`) is ever toggled.
		const trace = key.startsWith('t:') ? key.slice(2) : '';
		switch (event.key) {
			case 'ArrowDown':
				focusItem(items[index + 1]);
				break;
			case 'ArrowUp':
				focusItem(items[index - 1]);
				break;
			case 'Home':
				focusItem(items[0]);
				break;
			case 'End':
				focusItem(items.at(-1));
				break;
			case 'ArrowRight':
				if (folder && !open) toggleTrace(trace, true);
				else if (folder) focusItem(items[index + 1]);
				break;
			case 'ArrowLeft':
				if (folder && open) toggleTrace(trace, false);
				else focusItem(item.parentElement?.closest<HTMLElement>('[role=treeitem]'));
				break;
			case 'Enter':
			case ' ':
				if (folder) toggleTrace(trace);
				break;
			default:
				return;
		}
		event.preventDefault();
	}

	function onTreeFocusin(event: FocusEvent): void {
		const key = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-key]')?.dataset.key : undefined;
		if (key) traceView.focusKey = key;
	}
</script>

{#snippet folder(entry: TraceNode, level: number)}
	{@const followUps = tree.followUpsOf(entry.trace)}
	{@const open = isOpen(entry.trace)}
	{@const key = folderKey(entry.trace)}
	<!-- The tree has no selection (items open, they are not picked), and ARIA 1.2 no longer requires aria-selected on a treeitem. -->
	<!-- svelte-ignore a11y_role_has_required_aria_props -->
	<li class="tree-item" class:has-missing-parent={entry.parentMissing} role="treeitem" aria-expanded={open} aria-level={level} data-key={key} tabindex={key === tabbableKey ? 0 : -1}>
		<!-- The keyboard works on the tree items (onTreeKeydown on the tree); a click on the row is the mouse way to toggle. -->
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<div class="tree-row tree-folder" onclick={() => toggleTrace(entry.trace)}>
			<span class="tree-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
			<span class="trace-id mono">{entry.trace}</span>
			<span class="trace-meta">{folderSummary(entry, followUps.length)}</span>
		</div>
		{#if open}
			<ul class="tree-group" role="group">
				{#each entry.events as event, index (index)}
					{@const leafKey = eventKey(entry.trace, index)}
					<!-- svelte-ignore a11y_role_has_required_aria_props -->
					<li class="tree-item" role="treeitem" data-key={leafKey} tabindex={leafKey === tabbableKey ? 0 : -1}>
						<div class="tree-row tree-leaf is-{event.actor}">
							<span class="tree-chevron"></span>
							<span class="trace-time mono">{new Date(event.at).toLocaleTimeString()}</span>
							<span class="trace-actor">{actorLabel(event)}</span>
							<span class="trace-action mono">{event.action}</span>
							{#if eventKindTag(event)}<ItemTags tags={[kindTag({ kind: 'summary' })]} />{/if}
							<span class="trace-target mono">{event.target ?? ''}</span>
							{#if event.detail}<span class="trace-detail">{event.detail}</span>{/if}
						</div>
					</li>
				{/each}
				{#each followUps as kid (kid.trace)}
					{@render folder(kid, level + 1)}
				{/each}
			</ul>
		{/if}
	</li>
{/snippet}

<div class="tabpanel" role="tabpanel" id="panel-traces" data-panel="traces" aria-labelledby="tab-traces" hidden>
	<section id="traces-section">
		<div class="section-head">
			<h2>Workflow traces</h2>
			<span class="count-chip" id="traces-count">{traces.length}</span>
		</div>
		<p class="trace-help">One trace links a whole workflow: pending item added, your move to pickup, the agent's work, done, plan updates. Every command carries a session id and a trace id.</p>
		<label class="trace-filter-label" for="trace-filter">Filter by trace id, session id, action or target</label>
		<input type="search" id="trace-filter" class="trace-filter" autocomplete="off" bind:value={traceView.filter} />
		<div id="traces-body">
			{#if traces.length === 0}
				<div class="empty-state">No traces yet. They appear when an agent runs pending.ts add / plan.ts set / close.ts resolve, or when you comment or move an item.</div>
			{:else if tree.roots.length === 0}
				<div class="empty-state">No trace matches the filter.</div>
			{:else}
				<div class="tree-controls">
					<button class="filter-btn" type="button" onclick={() => expandAll(traces.map((entry) => entry.trace))}>Expand all</button>
					<button class="filter-btn" type="button" onclick={collapseAll}>Collapse all</button>
					<span class="trace-meta">Arrow keys move, Right/Left open or close, Enter toggles.</span>
				</div>
				<ul class="tree" id="traces-tree" role="tree" aria-label="Workflow traces" bind:this={treeElement} onkeydown={onTreeKeydown} onfocusin={onTreeFocusin}>
					{#each tree.roots as root (root.trace)}
						{@render folder(root, 1)}
					{/each}
				</ul>
			{/if}
		</div>
	</section>
</div>
