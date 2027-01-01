<script lang="ts">
	// The right sidebar of a plan page and a project page: Review (what the page passes in) above Live activity, with the handle that resizes
	// it. Beside the main column from 1360px; below that it is stacked under the main column and the handle hides.
	import type { Snippet } from 'svelte';
	import ActivitySection from '../activity/ActivitySection.svelte';
	import { readStored, writeStored } from '../lib/storage.ts';
	import { LEGACY_SIDEBAR_WIDTH_KEY, SIDEBAR_WIDTH_DEFAULT_PX, SIDEBAR_WIDTH_KEY, SIDEBAR_WIDTH_MIN_PX, clampSidebarWidth, draggedSidebarWidth, migratedSidebarWidth, sidebarWidthMax, steppedSidebarWidth, storedSidebarWidth } from './sidebar-width.ts';

	let { children, onWidth }: { children: Snippet; onWidth: (width: number) => void } = $props();

	const remembered = migratedSidebarWidth(readStored(SIDEBAR_WIDTH_KEY), readStored(LEGACY_SIDEBAR_WIDTH_KEY));
	if (remembered !== null) writeStored(SIDEBAR_WIDTH_KEY, remembered);

	// From 260px up to min(720px, 45vw): the remembered choice, clamped to the window it is shown in.
	let viewportWidth = $state(window.innerWidth);
	let chosenWidth = $state(storedSidebarWidth(remembered, window.innerWidth));
	let drag = $state<{ pointerX: number; width: number } | null>(null);
	const width = $derived(clampSidebarWidth(chosenWidth, viewportWidth));

	// The page's layout grid sizes the sidebar's column, and selects no text while a drag is under way.
	$effect(() => onWidth(width));
	$effect(() => {
		document.body.classList.toggle('is-resizing', drag !== null);
	});

	function chooseWidth(next: number): void {
		chosenWidth = next;
		writeStored(SIDEBAR_WIDTH_KEY, String(next));
	}

	function startDrag(event: PointerEvent & { currentTarget: HTMLElement }): void {
		event.currentTarget.setPointerCapture(event.pointerId);
		drag = { pointerX: event.clientX, width };
	}

	function moveDrag(event: PointerEvent): void {
		if (drag) chosenWidth = draggedSidebarWidth(drag.width, drag.pointerX, event.clientX, viewportWidth);
	}

	function endDrag(): void {
		if (!drag) return;
		drag = null;
		chooseWidth(width);
	}

	function onHandleKeydown(event: KeyboardEvent): void {
		const next = steppedSidebarWidth(width, event.key, viewportWidth);
		if (next === null) return;
		event.preventDefault();
		chooseWidth(next);
	}
</script>

<svelte:window bind:innerWidth={viewportWidth} />
<aside class="sidebar sidebar-right" aria-label="Review and live activity">
	<!-- A focusable separator with a value is the WAI-ARIA window splitter, which Svelte's checks do not know as interactive. -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
	<div
		class="sidebar-resize"
		id="sidebar-resize"
		role="separator"
		aria-orientation="vertical"
		aria-label="Resize the sidebar"
		aria-valuemin={SIDEBAR_WIDTH_MIN_PX}
		aria-valuemax={sidebarWidthMax(viewportWidth)}
		aria-valuenow={width}
		tabindex="0"
		title="Drag to resize the sidebar (double-click resets)"
		onpointerdown={startDrag}
		onpointermove={moveDrag}
		onpointerup={endDrag}
		onpointercancel={endDrag}
		ondblclick={() => chooseWidth(SIDEBAR_WIDTH_DEFAULT_PX)}
		onkeydown={onHandleKeydown}
	></div>
	{@render children()}
	<ActivitySection />
</aside>
