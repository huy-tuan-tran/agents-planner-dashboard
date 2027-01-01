<script lang="ts">
	// Stat tiles: a big value and its label each (text only).
	import type { Stat } from '@agent-planner/core/domain/summary-blocks.ts';

	let { stats }: { stats: readonly Stat[] } = $props();
</script>

<ul class="summary-stats">
	{#each stats as stat}
		<li><span class="summary-stat-value">{stat.value}</span><span class="summary-stat-label">{stat.label}</span></li>
	{/each}
</ul>

<style>
	.summary-stats { display: flex; flex-wrap: wrap; gap: 0.5rem; list-style: none; margin: 0.5rem 0; padding: 0; }
	.summary-stats li { display: flex; flex-direction: column; min-width: 6.5rem; padding: 0.5rem 0.75rem; background: var(--bg-raised); border: 1px solid var(--border); border-radius: 8px; }
	.summary-stat-value { font-size: 1.5rem; font-weight: 600; line-height: 1.2; color: var(--fg); }
	.summary-stat-label { font-size: 0.75rem; color: var(--fg-muted); overflow-wrap: anywhere; }
</style>
