<script lang="ts">
	// A summary card's data block (a `summary-*` fence, parsed and checked by core's summary-blocks.ts), drawn by its own component. A block that
	// parses to nothing shows its raw lines as a plain code block, so a card never hides text.
	import { parseChanges, parseChips, parseProgress, parseStats, parseTimeline } from '@agent-planner/core/domain/summary-blocks.ts';
	import type { SummaryFence } from '@agent-planner/core/domain/summary-blocks.ts';
	import SummaryChanges from './SummaryChanges.svelte';
	import SummaryChips from './SummaryChips.svelte';
	import SummaryProgress from './SummaryProgress.svelte';
	import SummaryStats from './SummaryStats.svelte';
	import SummaryTimeline from './SummaryTimeline.svelte';

	let { fence, text }: { fence: SummaryFence; text: string } = $props();
	const timeline = $derived(fence === 'summary-timeline' ? parseTimeline(text) : []);
	const stats = $derived(fence === 'summary-stats' ? parseStats(text) : []);
	const progress = $derived(fence === 'summary-progress' ? parseProgress(text) : []);
	const changes = $derived(fence === 'summary-changes' ? parseChanges(text) : []);
	const chips = $derived(fence === 'summary-chips' ? parseChips(text) : []);
	const parsed = $derived(timeline.length + stats.length + progress.length + changes.length + chips.length > 0);
</script>

{#if !parsed}
	<pre class="doc-code"><code>{text}</code></pre>
{:else if fence === 'summary-timeline'}
	<SummaryTimeline events={timeline} />
{:else if fence === 'summary-stats'}
	<SummaryStats {stats} />
{:else if fence === 'summary-progress'}
	<SummaryProgress entries={progress} />
{:else if fence === 'summary-changes'}
	<SummaryChanges entries={changes} />
{:else}
	<SummaryChips {chips} />
{/if}
