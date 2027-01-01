<script lang="ts">
	// The project page's Map tab, in two views of the same data: a git-graph style timeline (the project as the trunk with its own tasks on it,
	// each plan a colored branch from its start to its done time, each task a leaf at its exact time) and the lanes (a swimlane per plan, each task a chip colored by
	// status). Every text is drawn as text; the leaves and chips are links, so a plan's task opens its plan page and a project task opens its
	// dialog on the Tasks tab.
	import { tick } from 'svelte';
	import { live } from '../../lib/live.svelte.ts';
	import { PHASE_ORDER } from '../../lib/state.svelte.ts';
	import { readStored, writeStored } from '../../lib/storage.ts';
	import { LEGEND, MARKS, mapLanes } from './map-view.ts';
	import { MAP_VIEW_KEY, type MapView, type TimelineBudMore, type TimelineLeaf, ZOOM_LEVELS, anchoredScrollLeft, clampZoom, formatZoom, initialMapView, slotAtX, timelineModel, zoomIn, zoomOut } from './timeline-view.ts';
	import { perDashboardKey } from '../../lib/base.ts';

	const lanes = $derived(mapLanes(live.project?.map ?? [], live.project?.tasks ?? [], PHASE_ORDER));

	// The remembered choice, else decided once the page has a width: the tab is hidden (width 0) until it is shown, so the default follows the
	// width it has when it first shows, never the width the page was loaded with.
	const stored = readStored(perDashboardKey(MAP_VIEW_KEY));
	let chosen = $state<MapView | null>(stored === 'tree' || stored === 'lanes' ? stored : null);
	let bodyWidth = $state(0);
	const view = $derived<MapView>(chosen ?? 'tree');

	$effect(() => {
		if (chosen === null && bodyWidth > 0) chosen = initialMapView(null, bodyWidth);
	});

	function choose(next: MapView): void {
		chosen = next;
		writeStored(perDashboardKey(MAP_VIEW_KEY), next);
	}

	// The zoom is per page view, not stored: it survives the switch to the lanes and back and every new snapshot, and starts at Fit on a reload.
	let zoom = $state(1);
	let frame = $state<HTMLDivElement | null>(null);
	let scrollX = $state(0);
	// The plan under the pointer or holding the keyboard focus: its branch is highlighted and the others fade, so one plan reads at a glance.
	// Only its label or its own branch (the line, its curves and its nodes) set it, never the empty rest of its row.
	let hot = $state<string | null>(null);
	const hoverStart = (key: string): void => {
		hot = key;
	};
	const hoverEnd = (key: string): void => {
		if (hot === key) hot = null;
	};
	// Drag to pan: a mouse or pen press on the chart (not on a link) and a sideways move scroll the frame; touch keeps the browser's own scrolling.
	let drag = $state<{ pointer: number; startX: number; startScroll: number } | null>(null);

	function startDrag(event: PointerEvent): void {
		if (!frame || event.button !== 0 || event.pointerType === 'touch') return;
		if (event.target instanceof Element && event.target.closest('a')) return;
		drag = { pointer: event.pointerId, startX: event.clientX, startScroll: frame.scrollLeft };
		// Capture keeps the drag going when the pointer leaves the frame; a pointer that cannot be captured still drags inside it.
		try {
			frame.setPointerCapture(event.pointerId);
		} catch {
			/* not capturable: the drag works without it */
		}
	}

	function moveDrag(event: PointerEvent): void {
		if (!frame || !drag || event.pointerId !== drag.pointer) return;
		frame.scrollLeft = drag.startScroll - (event.clientX - drag.startX);
	}

	function endDrag(event: PointerEvent): void {
		if (!drag || event.pointerId !== drag.pointer) return;
		drag = null;
		try {
			frame?.releasePointerCapture(event.pointerId);
		} catch {
			/* it was never captured */
		}
	}

	const model = $derived(
		timelineModel({
			plans: live.project?.map ?? [],
			projectTasks: live.project?.tasks ?? [],
			...(live.project?.mapOwn ? { own: live.project.mapOwn } : {}),
			projectTitle: live.project?.project.title ?? '',
			now: Date.parse(live.project?.serverTime ?? '') || Date.now(),
			width: bodyWidth,
			zoom,
		}),
	);

	// Zooms to a level keeping the slot at `offset` (px from the frame's left edge, the middle of the chart area by default) where it is.
	async function setZoom(next: number, offset?: number): Promise<void> {
		const target = clampZoom(next);
		const el = frame;
		if (!el || target === zoom) return;
		const at = offset ?? model.labelWidth + (el.clientWidth - model.labelWidth) / 2;
		const slot = slotAtX(model.scale, el.scrollLeft + at);
		zoom = target;
		await tick();
		el.scrollLeft = anchoredScrollLeft(model.scale, slot, at, model.width, el.clientWidth);
		scrollX = el.scrollLeft;
	}

	// A ctrl or cmd wheel (a trackpad pinch arrives as one) steps the zoom around the pointer. The listener is not passive because only this wheel
	// is cancelled: a plain wheel keeps scrolling the page and the frame. Small pinch deltas add up to one step.
	const WHEEL_STEP = 40;
	$effect(() => {
		const el = frame;
		if (!el) return;
		let pending = 0;
		const onWheel = (event: WheelEvent): void => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			pending += event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
			if (Math.abs(pending) < WHEEL_STEP) return;
			const next = pending < 0 ? zoomIn(zoom) : zoomOut(zoom);
			pending = 0;
			void setZoom(next, Math.max(model.labelWidth, event.clientX - el.getBoundingClientRect().left));
		};
		el.addEventListener('wheel', onWheel, { passive: false });
		return () => el.removeEventListener('wheel', onWheel);
	});

	function onFrameKey(event: KeyboardEvent): void {
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (event.key === '+' || event.key === '=') void setZoom(zoomIn(zoom));
		else if (event.key === '-' || event.key === '_') void setZoom(zoomOut(zoom));
		else if (event.key === '0') void setZoom(1);
		else return;
		event.preventDefault();
	}
</script>

{#snippet nodes(leaves: TimelineLeaf[], budMore: TimelineBudMore | null)}
	{#each leaves as leaf (leaf.key)}
		<a class="tl-leaf" data-look={leaf.look} data-bud={leaf.bud ? '' : undefined} data-current={leaf.current ? '' : undefined} href={leaf.href} aria-label={leaf.label}>
			<title>{leaf.label}</title>
			<circle class="tl-dot" cx={leaf.x} cy={leaf.y} r={leaf.r} />
			{#if leaf.mark && !leaf.bud}<text class="tl-leaf-mark" x={leaf.x + leaf.r + 1} y={leaf.y - leaf.r + 3} aria-hidden="true">{MARKS[leaf.mark].text}</text>{/if}
		</a>
	{/each}
	{#if budMore}
		<a class="tl-bud-more" href={budMore.href} aria-label={budMore.label}>
			<title>{budMore.label}</title>
			<text class="tl-more" x={budMore.x} y={budMore.y + 4} text-anchor="end">{budMore.text}</text>
		</a>
	{/if}
{/snippet}

<div class="tabpanel" role="tabpanel" id="panel-map" data-panel="map" aria-labelledby="tab-map" hidden>
	<section id="project-map-section">
		<div class="section-head">
			<h2>Map</h2>
			<span class="count-chip" id="project-map-count">{lanes.length}</span>
			{#if view === 'tree'}
				<div class="map-zoom" role="group" aria-label="Zoom the timeline">
					<button type="button" aria-label="Zoom out" disabled={zoom <= (ZOOM_LEVELS[0] ?? 1)} onclick={() => void setZoom(zoomOut(zoom))}>−</button>
					<span class="map-zoom-level" aria-live="polite">{formatZoom(zoom)}</span>
					<button type="button" aria-label="Zoom in" disabled={zoom >= (ZOOM_LEVELS.at(-1) ?? 1)} onclick={() => void setZoom(zoomIn(zoom))}>+</button>
					<button type="button" aria-label="Fit the whole time span" disabled={zoom === 1} onclick={() => void setZoom(1)}>Fit</button>
				</div>
			{/if}
			<div class="map-view-toggle" role="group" aria-label="Map view">
				<button type="button" aria-pressed={view === 'tree'} onclick={() => choose('tree')}>Tree</button>
				<button type="button" aria-pressed={view === 'lanes'} onclick={() => choose('lanes')}>Lanes</button>
			</div>
		</div>
		<ul class="map-legend" aria-label="Colors">
			{#each LEGEND as entry (entry.look)}
				<li><span class="map-swatch" data-look={entry.look}></span>{entry.label}</li>
			{/each}
			<li><span class="map-mark">{MARKS.verify.text}</span>{MARKS.verify.label}</li>
			<li><span class="map-mark">{MARKS.improvement.text}</span>{MARKS.improvement.label}</li>
		</ul>
		{#if live.project && lanes.length === 0}
			<div class="empty-state">Nothing to map yet: this project has no plans and no tasks.</div>
		{/if}
		<div class="map-body" bind:clientWidth={bodyWidth}>
		{#if view === 'tree'}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
				<div class="tl-frame" class:is-dragging={drag !== null} role="region" aria-label="Project timeline" tabindex="0" bind:this={frame} onscroll={() => (scrollX = frame?.scrollLeft ?? 0)} onkeydown={onFrameKey} onpointerdown={startDrag} onpointermove={moveDrag} onpointerup={endDrag} onpointercancel={endDrag}>
					{#if !model.empty}
						<svg class="tl" class:has-hot={hot !== null} width={model.width} height={model.height} viewBox="0 0 {model.width} {model.height}" role="group" aria-label="Plans as branches of the project over time">
							<defs>
								<!-- The label column stays at the frame's left edge while the chart scrolls under it; everything on the axis is cut at its right edge. -->
								<clipPath id="tl-clip"><rect x={scrollX + model.labelWidth} y="0" width={model.width} height={model.height} /></clipPath>
							</defs>
							<g clip-path="url(#tl-clip)">
								{#each model.ticks as tick (`${tick.x}:${tick.label}`)}
									<line class="tl-grid" class:is-cut={tick.cut} x1={tick.x} x2={tick.x} y1={model.axisHeight - 10} y2={model.height} />
									{#if tick.label}<text class="tl-tick" x={tick.x + 3} y="12">{tick.label}</text>{/if}
								{/each}
								<line class="tl-today" x1={model.today.x} x2={model.today.x} y1={model.axisHeight - 10} y2={model.height} />
								<text class="tl-today-label" x={model.today.x + 4} y="28">{model.today.label}</text>
								<line class="tl-trunk" x1={model.trunk.x1} x2={model.trunk.x2} y1={model.trunk.y} y2={model.trunk.y} />
								{#each model.branches as branch (branch.key)}
									<!-- svelte-ignore a11y_no_static_element_interactions -->
									<g class="tl-branch" class:is-quiet={branch.quiet} class:is-hot={hot === branch.key} data-hue={branch.hue} onpointerenter={() => hoverStart(branch.key)} onpointerleave={() => hoverEnd(branch.key)}>
										<path class="tl-hit" d={branch.linePath} />
										<path class="tl-curve" d={branch.forkPath} />
										{#if branch.mergePath}<path class="tl-curve" d={branch.mergePath} />{/if}
										<path class="tl-branch-line" d={branch.linePath} />
										<circle class="tl-start" cx={branch.start.x} cy={branch.start.y} r="3.5" />
										{#if branch.merge}
											<circle class="tl-merge" cx={branch.merge.x} cy={branch.merge.y} r="5" />
											<path class="tl-check" d={branch.merge.check} />
										{/if}
										{#if branch.tip}<circle class="tl-tip" cx={branch.tip.x} cy={branch.tip.y} r="3.5" />{/if}
									</g>
								{/each}
							</g>
							<g transform="translate({scrollX} 0)">
								<line class="tl-label-edge" x1={model.labelWidth} x2={model.labelWidth} y1="0" y2={model.height} />
							</g>
							{#each model.branches as branch (branch.key)}
								<g class="tl-branch" class:is-quiet={branch.quiet} class:is-hot={hot === branch.key} data-hue={branch.hue}>
									<rect class="tl-row-band" x="0" y={branch.start.y - 16} width={model.width} height="32" />
									<!-- svelte-ignore a11y_no_static_element_interactions -->
									<g transform="translate({scrollX} 0)" onpointerenter={() => hoverStart(branch.key)} onpointerleave={() => hoverEnd(branch.key)} onfocusin={() => hoverStart(branch.key)} onfocusout={() => hoverEnd(branch.key)}>
										<rect class="tl-label-hit" x={(branch.markX ?? branch.labelX) - 4} y={branch.start.y - 12} width={branch.progressX + 4 - ((branch.markX ?? branch.labelX) - 4)} height="24" />
										{#if branch.markX !== null}<text class="tl-tree-mark" x={branch.markX} y={branch.labelY} aria-hidden="true">└</text>{/if}
										<a href={branch.href} aria-label={branch.ariaLabel}>
											<title>{branch.title}</title>
											<text class="tl-branch-label is-link" x={branch.labelX} y={branch.labelY}>{branch.labelTitle}</text>
										</a>
										<text class="tl-progress" x={branch.progressX} y={branch.labelY} text-anchor="end">{branch.progress}</text>
										{#if branch.more}<text class="tl-more" x={branch.labelX} y={branch.moreY}>{branch.more}</text>{/if}
									</g>
									<!-- svelte-ignore a11y_no_static_element_interactions -->
									<g clip-path="url(#tl-clip)" onpointerenter={() => hoverStart(branch.key)} onpointerleave={() => hoverEnd(branch.key)} onfocusin={() => hoverStart(branch.key)} onfocusout={() => hoverEnd(branch.key)}>
										{@render nodes(branch.leaves, branch.budMore)}
									</g>
								</g>
							{/each}
							<g class="tl-trunk-nodes" clip-path="url(#tl-clip)">
								{@render nodes(model.trunk.leaves, model.trunk.budMore)}
							</g>
						</svg>
					{/if}
				</div>
		{:else}
			<div class="map-lanes">
				{#each lanes as lane (lane.key)}
					<section class="map-lane" class:is-quiet={lane.quiet} data-kind={lane.kind} aria-label={lane.title}>
						<header class="map-lane-head">
							{#if lane.href}<a class="map-lane-title" href={lane.href}>{lane.title}</a>{:else}<span class="map-lane-title">{lane.title}</span>{/if}
							{#if lane.subOf}<span class="map-lane-sub">sub plan of {lane.subOf}</span>{/if}
							{#if lane.statusText}<span class="count-chip">{lane.statusText}</span>{/if}
							<span class="map-lane-progress">{lane.progress} done</span>
						</header>
						{#each lane.phases as phase (phase.name)}
							<div class="map-phase">
								{#if phase.name}<span class="map-phase-name">{phase.name}</span>{/if}
								<div class="map-chips">
									{#each phase.chips as chip (chip.id)}
										<a class="map-chip" data-look={chip.look} href={chip.href} title={chip.label} aria-label={chip.label}
											>{chip.text}{#if chip.mark}<span class="map-mark" aria-hidden="true">{MARKS[chip.mark].text}</span>{/if}</a
										>
									{/each}
								</div>
							</div>
						{/each}
						{#if lane.more}<p class="map-more">{lane.more}</p>{/if}
						{#if lane.phases.length === 0}<p class="map-more">No tasks.</p>{/if}
					</section>
				{/each}
			</div>
		{/if}
		</div>
	</section>
</div>
