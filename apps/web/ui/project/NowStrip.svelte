<script lang="ts">
	// The Now strip, first in the project page's left column (above the Sessions sidebar): what runs now (now-strip-view.ts decides it; what waits on you shows once, in Pending review). It reads the
	// project snapshot the Sessions sidebar and the tabs read (live.project), so it asks the server for nothing; only its clock ticks, every 30 s,
	// to keep "12m ago" true between snapshots. Every row is a link: a task to its card on the board, a peer to its window.
	import { onMount } from 'svelte';
	import { live } from '../lib/live.svelte.ts';
	import { nowStrip } from './now-strip-view.ts';

	const CLOCK_EVERY_MS = 30_000;
	let now = $state(Date.now());
	onMount(() => {
		const clock = setInterval(() => (now = Date.now()), CLOCK_EVERY_MS);
		return () => clearInterval(clock);
	});
	$effect(() => {
		if (live.project) now = Date.now();
	});

	const strip = $derived(live.project ? nowStrip({ project: live.project.project, map: live.project.map, tasks: live.project.tasks, peers: live.project.peers, pending: live.project.pending, planInboxes: live.project.planInboxes, now }) : null);
</script>

{#if strip}
	<section class="now-strip" aria-label="What runs now">
		<div class="now-part">
			<h2 class="now-head">{strip.runningText}</h2>
			{#if strip.running.length}
				<ul class="now-list">
					{#each strip.running as row (row.key)}
						{@const meta = `${row.where} · ${row.who}${row.progress ? ` · ${row.progress}` : ''}${row.ago ? ` · ${row.ago}` : ''}`}
						<li class="now-row">
							<a class="now-title" href={row.href} title={row.title}>{row.title}</a>
							<span class="now-meta" title={meta}>{meta}</span>
							{#if row.step}<span class="now-step" title={row.step}>{row.step}</span>{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</section>
{/if}
