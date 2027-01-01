<script lang="ts">
	// The banner shown on every page of a project while its autopilot is on, and after it ended by itself (24 h out, or its plan done): the time left
	// (amber in the last hour) or "expired at 06:56", the take count in its top row, then "What it took" in a full-width row of its own, one line per
	// take (kind tag, card title, option or sha, when, a link to the card), the newest few until Show all. `onTurnOff` adds the Turn off button and
	// `onExtend` the Extend button (the project page); the plan page shows it read only. Every field is rendered as text.
	import { onMount } from 'svelte';
	import type { AutopilotView } from '../../lib/types.ts';
	import { autopilotClock, runAutopilotClock } from './autopilot-state.svelte.ts';
	import { TAKES_FOLDED, autopilotBannerText, autopilotLifetimeView, takeRows } from './autopilot-view.ts';

	let { view, onTurnOff = null, onExtend = null, busy = false }: { view: AutopilotView | null | undefined; onTurnOff?: (() => void) | null; onExtend?: (() => void) | null; busy?: boolean } = $props();
	onMount(runAutopilotClock);
	const lifetime = $derived(autopilotLifetimeView(view, autopilotClock.now));
	const running = $derived(lifetime.state === 'on' || lifetime.state === 'last-hour');
	const banner = $derived(autopilotBannerText(view, autopilotClock.now));
	const rows = $derived(takeRows(view));
	let showAll = $state(false);
	const shown = $derived(showAll ? rows : rows.slice(0, TAKES_FOLDED));
</script>

{#if banner}
	<div class="attention-banner autopilot-banner" id="autopilot-banner" role="status" data-autopilot={lifetime.state === 'last-hour' ? 'last-hour' : running ? 'on' : 'ended'} data-autopilot-state={lifetime.state}>
		<div class="autopilot-banner-head">
			<span class="attention-text">{banner}</span>
			{#if running && onExtend && lifetime.canExtend}<button type="button" class="attention-open" id="autopilot-extend" disabled={busy} title="Start the 24 hours again from now" onclick={onExtend}>Extend 24 h</button>{/if}
			{#if running && onTurnOff}<button type="button" class="attention-open" disabled={busy} onclick={onTurnOff}>Turn off</button>{/if}
		</div>
		{#if rows.length}
			<details class="autopilot-takes">
				<summary>What it took ({rows.length})</summary>
				<ul>
					{#each shown as row (row.key)}
						<li class="autopilot-take">
							<span class="autopilot-take-kind">{row.kind}</span>
							<span class="autopilot-take-title">{row.title}</span>
							{#if row.option}<span class="autopilot-take-option">option "{row.option}"</span>{/if}
							{#if row.sha}<code class="autopilot-take-sha">{row.sha}</code>{/if}
							{#if row.reopened}<span class="autopilot-take-reopened">reopened by you</span>{/if}
							<span class="autopilot-take-meta"><time>{row.time}</time> · <a href={row.href}>Open card</a></span>
						</li>
					{/each}
				</ul>
				{#if rows.length > TAKES_FOLDED}
					<button type="button" class="autopilot-takes-more" onclick={() => (showAll = !showAll)}>{showAll ? 'Show the newest only' : `Show all ${rows.length}`}</button>
				{/if}
			</details>
		{/if}
	</div>
{/if}
