<script lang="ts">
	// Status chips: a task and its state in the dashboard's own status colours (text only).
	import type { Chip } from '@agent-planner/core/domain/summary-blocks.ts';
	import { CHIP_LABELS, chipClass } from './summary-blocks-view.ts';

	let { chips }: { chips: readonly Chip[] } = $props();
</script>

<ul class="summary-chips">
	{#each chips as chip}
		<li><span class="summary-chip {chipClass(chip.status)}">{CHIP_LABELS[chip.status]}</span><span class="summary-chip-label">{chip.label}</span></li>
	{/each}
</ul>

<style>
	.summary-chips { list-style: none; margin: 0.5rem 0; padding: 0; display: grid; gap: 0.35rem; }
	.summary-chips li { display: flex; align-items: baseline; gap: 0.6rem; font-size: 0.85rem; }
	.summary-chip { flex: none; min-width: 6.5rem; text-align: center; padding: 0.05rem 0.5rem; border-radius: 999px; font-size: 0.72rem; font-weight: 600; }
	.summary-chip-label { overflow-wrap: anywhere; }
	.chip-done { background: var(--status-done-bg); color: var(--status-done-fg); }
	.chip-running { background: var(--status-running-bg); color: var(--status-running-fg); }
	.chip-waiting { background: var(--status-waiting-bg); color: var(--status-waiting-fg); }
	.chip-pending { background: var(--status-pending-bg); color: var(--status-pending-fg); }
	.chip-blocked { background: var(--status-blocked-bg); color: var(--status-blocked-fg); }
</style>
