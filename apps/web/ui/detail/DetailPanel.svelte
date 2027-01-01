<script lang="ts">
	// The detail page: one review item or doc by its deep link (#review/<id>, #docs/<name>). Back to list, previous / next, the title, tags and
	// meta line, the trace chip, links to the items it follows, "Mark complete" for an open item, then the whole body (markdown with comments, or
	// an HTML page in its locked frame). It reads the route (S.detail) and the latest snapshot, so it draws itself again when either changes.
	import { S, STATUS_LABEL, currentPlan, currentProject, listedDocs, pageId } from '../lib/state.svelte.ts';
	import { ASK_READ_ONLY_HINT, canMoveToBrainstorm, isAsk, ticketPageBase, ticketProjectLink, ticketTaskContext, ticketTaskLinks } from '../review/review-view.ts';
	import ChangesView from '../code-diff/ChangesView.svelte';
	import DocBody from '../docs/DocBody.svelte';
	import HtmlDoc from '../docs/HtmlDoc.svelte';
	import { live } from '../lib/live.svelte.ts';
	import { stateAfterSwipe, type PanelState } from './detail-layout.ts';
	import { hrefFor } from '../tabs/tab-route.ts';
	import TraceChip from '../traces/TraceChip.svelte';
	import CloseControl from './CloseControl.svelte';
	import TicketDecision from './TicketDecision.svelte';
	import { AutopilotTrailSection, autopilotOn, improvementOn, trailTaskOf } from '../addons/installed.ts';
	import ItemTags from '../review/ItemTags.svelte';
	import AutopilotStopLine from '../review/AutopilotStopLine.svelte';
	import HandoffProgress from '../handoff/HandoffProgress.svelte';
	import AskDeleteControls from '../review/AskDeleteControls.svelte';
	import TransformAskButton from '../review/TransformAskButton.svelte';
	import { OMITTED_NOTE, detailModel, metaLine, notFoundText } from './detail-model.ts';
	import { detailActions } from './detail-actions.ts';
	import { itemKind } from '../review/item-kinds.ts';
	import CardFooter from '../review/CardFooter.svelte';
	import BrainstormMove from './BrainstormMove.svelte';
	import CommentButton from '../comments/CommentButton.svelte';
	import { isItemLevel, wholeDocButton } from '../docs/doc-blocks.ts';
	import { archivedById, ensureArchivedItem } from '../review/archive-state.svelte.ts';

	const route = $derived(S.detail);
	const ticketBase = $derived(ticketPageBase(Boolean(currentProject), S.latestPlans, currentPlan));
	const projectLink = $derived(ticketProjectLink(ticketBase, S.latestProjects));
	const payload = $derived(live.payload);
	// A review item linked to code has a second view of it, its Changes; opening another item shows the item itself again.
	// A link to an archived card older than the loaded pages: the card is fetched by its id (GET /api/archive?id=).
	$effect(() => {
		if (route?.type === 'review' && payload && !(payload.pending ?? []).some((entry) => entry.id === route.id)) void ensureArchivedItem(pageId, route.id);
	});
	const model = $derived(route && payload ? detailModel(route, { pending: [...(payload.pending ?? []), ...Object.values(archivedById)], docs: listedDocs(payload), family: [S.planId, ...S.latestPlans.filter((plan) => plan.parent === S.planId).map((plan) => plan.id)] }, S.planId) : null);
	const titleText = $derived(model?.title ?? 'Detail');
	// The floating panel (style.css): open, minimized to its title bar, or expanded. Another item replaces the content and opens a minimized panel;
	// closing gives the focus back to where it was before the detail opened.
	let panelState = $state<PanelState>('open');
	const toggleMinimized = (): void => {
		panelState = panelState === 'min' ? 'open' : 'min';
	};
	const toggleExpanded = (): void => {
		panelState = panelState === 'max' ? 'open' : 'max';
	};
	// The phone drawer's grabber: a tap folds or opens it, a drag down or up moves it a step (detail-layout.ts). Hidden from 701px.
	let dragFrom: number | null = null;
	const grabberDown = (event: PointerEvent): void => {
		dragFrom = event.clientY;
		try {
			(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		} catch {
			// A pointer that is already gone cannot be captured; the drag still ends on the grabber.
		}
	};
	const grabberUp = (event: PointerEvent): void => {
		if (dragFrom === null) return;
		const dy = event.clientY - dragFrom;
		dragFrom = null;
		if (Math.abs(dy) < 4) toggleMinimized();
		else panelState = stateAfterSwipe(panelState, dy);
	};
	let shownId: string | undefined;
	$effect(() => {
		const id = route?.id;
		if (id !== shownId && panelState === 'min') panelState = 'open';
		shownId = id;
	});
	$effect(() => {
		if (!route) return;
		const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		return () => {
			if (!S.detail) {
				panelState = 'open';
				if (before?.isConnected) before.focus({ preventScroll: true });
			}
		};
	});
	let showChanges = $state(false);
	$effect(() => {
		void route?.id;
		showChanges = false;
	});
</script>

<div class="tabpanel" role="tabpanel" id="panel-detail" data-panel="detail" data-state={panelState} aria-label="Detail" hidden>
	<button type="button" class="detail-grabber" aria-label={panelState === 'min' ? 'Open the detail' : 'Minimize the detail'} onpointerdown={grabberDown} onpointerup={grabberUp} onpointercancel={() => (dragFrom = null)} onkeydown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleMinimized(); } }}><span></span></button>
	<div class="detail-titlebar">
		<button type="button" class="detail-title-btn" onclick={toggleMinimized} aria-expanded={panelState !== 'min'} title={panelState === 'min' ? 'Open the detail' : 'Minimize the detail'}>{titleText}</button>
		<button type="button" class="detail-ctl" onclick={toggleMinimized} aria-label={panelState === 'min' ? 'Restore' : 'Minimize'} title={panelState === 'min' ? 'Restore' : 'Minimize'}>{panelState === 'min' ? '▴' : '–'}</button>
		<button type="button" class="detail-ctl detail-expand" onclick={toggleExpanded} aria-label={panelState === 'max' ? 'Shrink' : 'Expand'} title={panelState === 'max' ? 'Shrink' : 'Expand'}>{panelState === 'max' ? '⤡' : '⤢'}</button>
		<!-- svelte-ignore a11y_invalid_attribute: "#" is the empty hash, which closes the detail page (route.svelte.ts) -->
		<a class="detail-ctl" href="#" aria-label="Close detail" title="Close (Esc)">×</a>
	</div>
	<section id="detail-section">
		<div id="detail-body">
			{#if route && payload}
				<div class="detail-bar">
					<!-- svelte-ignore a11y_invalid_attribute: "#" is the empty hash, which closes the detail page (route.svelte.ts) -->
					<a class="detail-back comment-cancel" href="#">← Back to list</a>
					{#if model}
						<span class="detail-nav-group">
							{#if model.prev}
								<a class="detail-nav detail-prev" href={hrefFor(model.type, model.prev)}>‹ Previous</a>
							{:else}
								<span class="detail-nav detail-prev is-off">‹ Previous</span>
							{/if}
							{#if model.next}
								<a class="detail-nav detail-next" href={hrefFor(model.type, model.next)}>Next ›</a>
							{:else}
								<span class="detail-nav detail-next is-off">Next ›</span>
							{/if}
						</span>
					{/if}
				</div>
				{#if model}
					<!-- A plan page's payload carries that plan's tasks, not the project's, so only the project page has rows to show. -->
					{@const ticketTasks = model.improves ? ticketTaskContext(model.improves, currentProject ? (payload.tasks ?? []) : [], ticketBase) : []}
					<h3 class="detail-title">{model.title}</h3>
					{#if model.autopilotWait}<AutopilotStopLine item={model.autopilotWait} />{/if}
					<div class="detail-meta">
						{#if model.itemTags}<ItemTags tags={model.itemTags} />{:else}<span class="pill" data-status="running">{model.label}</span>{/if}
						{#each model.tags.filter(Boolean) as tag}
							<span class="doc-tag mono">{tag}</span>
						{/each}
						{#each ticketTaskLinks(model.improves ?? [], ticketBase) as link (link.id)}
							{#if link.href !== null}<a class="doc-tag mono" href={link.href} title="Open this task on the project's Tasks tab">improves {link.id}</a>{:else}<span class="doc-tag mono">improves {link.id}</span>{/if}
						{/each}
						{#if model.improves && projectLink}<a class="doc-tag" href={projectLink.href}>{projectLink.text}</a>{/if}
						<span class="doc-meta mono">{metaLine(model)}</span>
						{#if model.trace}<TraceChip trace={model.trace} />{/if}
					</div>
					{#if model.links?.length}
						<div class="detail-links">
							{#each model.links as link (link.id)}
								<a class="detail-link" href={hrefFor('review', link.id)}>{link.label}: {link.title}</a>
							{/each}
						</div>
					{/if}
					{@const item = model.type === 'review' ? (payload.pending ?? []).find((entry) => entry.id === model.id) ?? archivedById[model.id] : undefined}
					{@const liveAsk = item && isAsk(item) && item.status !== 'done' ? item : undefined}
					<!-- The one action bar of every kind: Comment on the left, then on the right Delete, the secondary buttons and the one primary (detail-actions.ts).
					     Each control is mounted for the whole visit: Complete and Approve make the item not closable or decidable, and the control must keep the line that says so. -->
					{@const plan = detailActions({ kind: !item ? 'review' : liveAsk ? 'ask' : itemKind(item).actionKind, closable: Boolean(model.closable), decidable: Boolean(model.decidable) && improvementOn(), completing: Boolean(model.completeSessionRequested), canMoveToBrainstorm: Boolean(item && canMoveToBrainstorm(item)), askLive: Boolean(liveAsk), askStatus: liveAsk?.askStatus, transformRequested: Boolean(liveAsk?.askTransformRequested), askPending: liveAsk?.status === 'pending' })}
					{@const wholeComments = (payload.comments ?? []).filter((comment) => comment.doc === model.target && isItemLevel(comment))}
					{@const commentButton = wholeDocButton(model.target)}
					<CardFooter bar>
						{#snippet link()}{#if !model.options.readOnly && !model.omitted && !(model.hasChanges && showChanges)}<CommentButton target={model.target} quote="" key={commentButton.key} count={wholeComments.length} label={commentButton.label} />{/if}{/snippet}
						{#if liveAsk}<AskDeleteControls page={pageId} item={liveAsk} {plan} />{/if}
						{#if model.type === 'review' && item && canMoveToBrainstorm(item)}{#key model.id}<BrainstormMove id={model.id} {plan} />{/key}{/if}
						{#if model.type === 'review'}
							{#key model.id}<CloseControl id={model.id} closable={model.closable} summary={model.summary} completeSessionRequested={model.completeSessionRequested} {plan} />{/key}
						{/if}
						{#if model.improves}
							{#key model.id}<TicketDecision id={model.id} taskIds={model.improves} decidable={Boolean(model.decidable) && improvementOn()} {plan} />{/key}
						{/if}
						{#if liveAsk}<TransformAskButton page={pageId} id={liveAsk.id} requested={liveAsk.askTransformRequested} askStatus={liveAsk.askStatus} {plan} />{/if}
					</CardFooter>
					{#if item?.kind === 'handoff'}{#key item.id}<HandoffProgress {item} />{/key}{/if}
					{#if model.improves}
						{#if ticketTasks.length}
							<div class="ticket-context" aria-label="The improvement tasks this ticket asks about">
								{#each ticketTasks as task (task.id)}
									<div class="ticket-task">
										{#if task.href !== null}<a class="mono" href={task.href} title="Open this task on the project's Tasks tab">{task.id}</a>{:else}<span class="mono">{task.id}</span>{/if}
										{#if task.known}
											<strong>{task.title || task.id}</strong>
											<span class="pill" data-status={task.status}>{task.statusText || STATUS_LABEL[task.status] || task.status}</span>
											{#if task.rule}<span class="doc-tag mono">rule {task.rule}</span>{/if}
											{#if task.cause}<div class="doc-meta">Cause: {task.cause}</div>{/if}
											{#if task.source}<div class="doc-meta">Source: {task.source}</div>{/if}
										{/if}
									</div>
								{/each}
							</div>
						{/if}
					{/if}
					{#if model.type === 'review'}
						<!-- The trail of the task the item is about: everything that touched it, oldest first (addons/autopilot/trail-view.ts). -->
						{@const trailOf = trailTaskOf((payload.pending ?? []).find((entry) => entry.id === model.id)?.task ?? '', pageId)}
						{#if trailOf && autopilotOn()}{#key `${trailOf.page}:${trailOf.task}`}<AutopilotTrailSection page={trailOf.page} task={trailOf.task} />{/key}{/if}
					{/if}
					{#if liveAsk}
						<div class="ask-detail" data-ask-detail>
							<p class="doc-meta" data-ask-hint>{ASK_READ_ONLY_HINT}</p>
						</div>
					{/if}
					{#if model.hasChanges}
						<div class="detail-views" role="group" aria-label="Item views">
							<button type="button" class="filter-btn" aria-pressed={!showChanges} onclick={() => (showChanges = false)}>Item</button>
							<button type="button" class="filter-btn" aria-pressed={showChanges} onclick={() => (showChanges = true)}>Changes</button>
						</div>
					{/if}
					{#if model.hasChanges && showChanges}
						{#key model.id}<ChangesView page={pageId} item={model.id} label="Changes of this item" />{/key}
					{:else}
					{#key model.id}
						{#if model.omitted}
							<p class="doc-meta">{OMITTED_NOTE}</p>
						{:else if model.format === 'html'}
							<HtmlDoc doc={{ name: model.target, content: model.content }} comments={payload.comments ?? []} assets={model.assets} options={{ ...model.options, commentInBar: true }} />
						{:else}
							<DocBody doc={{ name: model.target, content: model.content }} comments={payload.comments ?? []} assets={model.assets} options={{ ...model.options, commentInBar: true }} />
						{/if}
					{/key}
					{/if}
				{:else}
					<div class="empty-state">{notFoundText(route)}</div>
				{/if}
			{/if}
		</div>
	</section>
</div>
<!-- The phone drawer's dimmed page: a tap on it closes the detail (the empty hash, route.svelte.ts). Shown by style.css on a phone while the drawer is not minimized. -->
<!-- svelte-ignore a11y_invalid_attribute -->
<a class="detail-scrim" href="#" aria-label="Close detail" tabindex="-1"></a>

<style>
</style>
