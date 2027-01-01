<script lang="ts">
	// The Timeline as a vertical track: a line down the left, a dot per event, its time and a short label (a link to its card when it has one), oldest at the
	// top, a day break between days, the latest ten with "show N earlier". Every label is drawn as text.
	import type { TimelineEvent } from '@agent-planner/core/domain/summary-blocks.ts';
	import { followAnchor } from './anchor-link.ts';
	import { earlierLabel, timelineView } from './summary-blocks-view.ts';

	let { events }: { events: readonly TimelineEvent[] } = $props();
	let all = $state(false);
	const view = $derived(timelineView(events, all));
</script>

<div class="summary-timeline">
	{#if view.earlier > 0}
		<button type="button" class="summary-timeline-earlier comment-cancel" onclick={() => (all = true)}>{earlierLabel(view.earlier)}</button>
	{/if}
	<ul>
		{#each view.rows as row}
			{#if row.type === 'day'}
				<li class="summary-timeline-day"><span>{row.day}</span></li>
			{:else}
				<li class="summary-timeline-event kind-{row.event.kind}">
					<span class="summary-timeline-dot" aria-hidden="true"></span>
					<time class="summary-timeline-time">{row.time}</time>
					<span class="summary-timeline-kind">{row.event.kind}</span>
					{#if row.event.href}<a href={row.event.href} onclick={(event) => followAnchor(event, row.event.href)}>{row.event.label}</a>{:else}<span>{row.event.label}</span>{/if}
				</li>
			{/if}
		{/each}
	</ul>
</div>

<style>
	.summary-timeline { margin: 0.5rem 0; }
	.summary-timeline-earlier { margin: 0 0 0.4rem 1.5rem; }
	ul { list-style: none; margin: 0; padding: 0 0 0 0.45rem; border-left: 2px solid var(--fg-faint); }
	li { position: relative; margin: 0; padding: 0.2rem 0 0.2rem 1.1rem; font-size: 0.85rem; display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: baseline; background: none; border: 0; }
	.summary-timeline-dot { position: absolute; left: -0.45rem; top: 0.6rem; width: 10px; height: 10px; border-radius: 50%; background: var(--fg-faint); border: 2px solid var(--bg); box-sizing: content-box; transform: translateX(-1px); }
	.kind-decision .summary-timeline-dot { background: var(--accent); }
	.kind-choice .summary-timeline-dot { background: var(--status-summary-fg); }
	.kind-merge .summary-timeline-dot { background: var(--status-done-fg); }
	.kind-wait .summary-timeline-dot { background: var(--status-waiting-fg); }
	.summary-timeline-time { flex: none; font-family: var(--mono); font-size: 0.75rem; color: var(--fg-muted); }
	.summary-timeline-kind { flex: none; font-size: 0.7rem; text-transform: none; letter-spacing: 0; color: var(--fg-faint); }
	.summary-timeline-event > :last-child { flex: 1 1 14rem; min-width: 0; overflow-wrap: anywhere; }
	.summary-timeline-day { padding: 0.5rem 0 0.1rem 1.1rem; font-size: 0.72rem; font-weight: 600; letter-spacing: 0.04em; color: var(--fg-muted); border-top: 1px dashed var(--border); margin-top: 0.3rem; }
	.summary-timeline-day:first-child { border-top: 0; margin-top: 0; }
</style>
