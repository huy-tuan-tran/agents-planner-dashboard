<script lang="ts">
	// Live activity: the plan's file changes and events, newest first, and the desktop alerts toggle; folds to its header line.
	import { onMount } from 'svelte';
	import { live } from '../lib/live.svelte.ts';
	import { activityRows, alertButtonView, clockTime, feedStatus } from './activity-feed.ts';
	import { activityFeed, ingestSnapshot, markFlashed, startActivity, toggleAlerts, toggleFold, toggleGroup } from './activity-state.svelte.ts';

	const rows = $derived(activityRows(activityFeed.entries));
	const status = $derived(feedStatus(activityFeed.entries.at(-1)?.at, activityFeed.now));
	const alertButton = $derived(alertButtonView(activityFeed.permission, activityFeed.alertsOn));

	$effect(() => {
		ingestSnapshot(live.payload?.activity ?? []);
	});

	onMount(startActivity);
</script>

<section id="activity-section" class:is-collapsed={activityFeed.collapsed}>
	<div class="section-head">
		<button type="button" class="collapse-btn" id="activity-collapse" aria-expanded={!activityFeed.collapsed} aria-controls="activity-list" aria-label={activityFeed.collapsed ? 'Expand live activity' : 'Collapse live activity'} onclick={toggleFold}></button>
		<h2>Live activity</h2>
		<span class="activity-state"><span class="live-dot" id="activity-dot" data-state={status.active ? 'active' : 'idle'}></span><span class="count-chip" id="activity-chip">{status.label}</span></span>
		<button type="button" class="filter-btn" id="alerts-toggle" aria-pressed={alertButton.pressed} disabled={alertButton.disabled} onclick={toggleAlerts}>{alertButton.label}</button>
	</div>
	<ul class="activity-list" id="activity-list" aria-live="off">
		{#each rows as row (row.key)}
			<li class="activity-row" class:is-new={!activityFeed.flashed.has(row.lastId)} data-kind={row.dataKind} onanimationend={() => markFlashed(row.lastId)}>
				<span class="activity-time mono">{clockTime(row.lastAt)}</span>
				{#if row.shape === 'note'}
					<span class="pill activity-pill kind-{row.kind}">{row.kind}</span>
					<span class="activity-text">{row.text}</span>
				{:else if row.shape === 'file'}
					<span class="pill activity-pill kind-{row.kind}">{row.kind}</span>
					{#if row.repo}<span class="activity-repo mono" title="repo {row.repo}">{row.repo}</span>{/if}
					<span class="activity-path mono">{row.path}</span>
				{:else}
					<span class="pill activity-pill kind-changed">changed</span>
					{#if row.repo}<span class="activity-repo mono" title="repo {row.repo}">{row.repo}</span>{/if}
					<button class="activity-toggle" type="button" aria-expanded={activityFeed.openGroups.has(row.key)} onclick={() => toggleGroup(row.key)}>{row.label}</button>
					{#if activityFeed.openGroups.has(row.key)}
						<ul class="activity-files">
							{#each row.lines as line, index (index)}
								<li class="mono">{line}</li>
							{/each}
						</ul>
					{/if}
				{/if}
			</li>
		{:else}
			<li class="empty-state">No file changes seen yet. Edits in the repo appear here within a fraction of a second.</li>
		{/each}
	</ul>
</section>
