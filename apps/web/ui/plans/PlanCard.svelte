<script lang="ts">
	import type { PlanSummary } from '../lib/types.ts';
	import { planCardView } from './plan-list.ts';
	import { waitingMark } from '../chat/engine-view.ts';
	import { peerCountText } from '../lib/peer-refs.ts';

	let { plan }: { plan: PlanSummary } = $props();
	const card = $derived(planCardView(plan));
	// A chat session waiting on a prompt marks its root plan's card (a sub plan's session is its root plan's).
	const waiting = $derived(plan.parent ? '' : waitingMark(plan.main));
	// Its unfinished peer sessions, marked when one waits on a prompt.
	const peers = $derived(peerCountText(plan.peers));
</script>

<a class="plan-card" href={card.href}>
	<div class="plan-card-head">
		<span class="plan-card-title">{card.title}</span>
		{#if card.statusChip}<span class="draft-chip" class:is-done={card.statusChip === 'Done'}>{card.statusChip}</span>{/if}
		{#if card.subPlanOf}<span class="subplan-chip">{card.subPlanOf}</span>{/if}
		{#if waiting}<span class="waiting-mark">{waiting}</span>{/if}
		{#if card.needsYou}<span class="other-plan">{card.needsYou}</span>{/if}
	</div>
	<div class="progress-row">
		<div class="progress-track"><div class="progress-fill" style:width="{card.percentDone}%"></div></div>
		<span class="progress-label">{card.progress}</span>
	</div>
	<div class="plan-card-meta">
		{#if card.session}<span class="main-chip" data-state={card.session.state}>{card.session.label}</span>{/if}
		{#if peers}<span class:waiting-mark={Boolean(plan.peers?.waiting)}>{peers}</span>{/if}
		{#if card.draftTasks}<span>{card.draftTasks}</span>{/if}
		{#if card.planId}<span class="mono">{card.planId}</span>{/if}
	</div>
</a>
