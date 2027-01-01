<script lang="ts">
	import type { GlobalDocSummary, PlanSummary } from '../lib/types.ts';
	import { globalDocCardView } from './plan-list.ts';

	let { doc, plans }: { doc: GlobalDocSummary; plans: readonly PlanSummary[] } = $props();
	const card = $derived(globalDocCardView(doc, plans));
</script>

{#snippet content()}
	<div class="plan-card-head">
		<span class="plan-card-title">{card.title}</span>
		<span class="doc-tag mono">{card.kind}</span>
		<span class="doc-tag mono">{card.format}</span>
		<span class="doc-meta">{card.related}</span>
	</div>
	<div class="plan-card-meta"><span class="mono">{card.date}</span></div>
{/snippet}

{#if card.href}
	<a class="plan-card" href={card.href}>{@render content()}</a>
{:else}
	<div class="plan-card">{@render content()}</div>
{/if}
