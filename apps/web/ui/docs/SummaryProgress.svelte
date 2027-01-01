<script lang="ts">
	// One progress bar per plan: its name, the filled share and "done of total" (text only; the bar is a meter).
	import type { Progress } from '@agent-planner/core/domain/summary-blocks.ts';
	import { progressPercent } from './summary-blocks-view.ts';

	let { entries }: { entries: readonly Progress[] } = $props();
</script>

<ul class="summary-progress">
	{#each entries as entry}
		<li>
			<div class="summary-progress-head"><span class="summary-progress-name">{entry.label}</span><span class="summary-progress-count">{entry.done} of {entry.total} done</span></div>
			<div class="summary-progress-track" role="meter" aria-label={entry.label} aria-valuemin="0" aria-valuemax={entry.total} aria-valuenow={entry.done}><div class="summary-progress-fill" style:width="{progressPercent(entry)}%"></div></div>
		</li>
	{/each}
</ul>

<style>
	.summary-progress { list-style: none; margin: 0.5rem 0; padding: 0; display: grid; gap: 0.6rem; }
	.summary-progress-head { display: flex; justify-content: space-between; gap: 0.75rem; font-size: 0.85rem; }
	.summary-progress-name { overflow-wrap: anywhere; }
	.summary-progress-count { flex: none; color: var(--fg-muted); font-size: 0.78rem; }
	.summary-progress-track { height: 8px; margin-top: 0.25rem; background: var(--bg-sunken); border-radius: 999px; overflow: hidden; }
	.summary-progress-fill { height: 100%; background: var(--status-done-fg); border-radius: 999px; }
</style>
