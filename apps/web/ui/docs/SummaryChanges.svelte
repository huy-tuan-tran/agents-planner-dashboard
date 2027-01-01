<script lang="ts">
	// +/- bars for the code changes: green for added lines, red for removed, the counts in text; a bar's label links to the task's entry below.
	import type { ChangeBar } from '@agent-planner/core/domain/summary-blocks.ts';
	import { followAnchor } from './anchor-link.ts';
	import { changeWidths } from './summary-blocks-view.ts';

	let { entries }: { entries: readonly ChangeBar[] } = $props();
</script>

<ul class="summary-changes">
	{#each entries as entry}
		{@const widths = changeWidths(entry, entries)}
		<li>
			{#if entry.href}<a class="summary-change-label" href={entry.href} onclick={(event) => followAnchor(event, entry.href)}>{entry.label}</a>{:else}<span class="summary-change-label">{entry.label}</span>{/if}
			<span class="summary-change-bar" aria-hidden="true"><span class="summary-change-added" style:width="{widths.added}%"></span><span class="summary-change-removed" style:width="{widths.removed}%"></span></span>
			<span class="summary-change-count"><span class="summary-change-plus">+{entry.added}</span> <span class="summary-change-minus">-{entry.removed}</span></span>
		</li>
	{/each}
</ul>

<style>
	.summary-changes { list-style: none; margin: 0.5rem 0; padding: 0; display: grid; gap: 0.4rem; }
	.summary-changes li { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(4rem, 1fr) auto; align-items: center; gap: 0.75rem; font-size: 0.85rem; }
	.summary-change-label { overflow-wrap: anywhere; }
	.summary-change-bar { display: flex; height: 8px; background: var(--bg-sunken); border-radius: 999px; overflow: hidden; }
	.summary-change-added { background: var(--status-done-fg); }
	.summary-change-removed { background: var(--status-blocked-fg); }
	.summary-change-count { font-family: var(--mono); font-size: 0.75rem; white-space: nowrap; }
	.summary-change-plus { color: var(--status-done-fg); }
	.summary-change-minus { color: var(--status-blocked-fg); }
</style>
