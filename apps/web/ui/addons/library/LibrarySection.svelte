<script lang="ts">
	// The Library section of the plans page: how many items the context library holds, the newest few, and the way to /library. Read once
	// when the page opens (the library changes only through an agent's context.ts).
	import { onMount } from 'svelte';
	import { library, loadLibraryList } from './library-state.svelte.ts';
	import { KIND_LABELS, itemHref, latestEntries } from './library-view.ts';
	import { url } from '../../lib/base.ts';

	const list = $derived(library.list);
	const latest = $derived(list?.library ? latestEntries(list.items) : []);

	onMount(() => void loadLibraryList());
</script>

<section id="library-section">
	<div class="section-head">
		<h2>Library</h2>
		{#if list?.library}<span class="count-chip" id="library-count">{list.items.length}</span>{/if}
	</div>
	{#if list && !list.library}
		<div class="empty-state">{list.notice}</div>
	{:else if list?.library && latest.length === 0}
		<div class="empty-state">The library is empty: agents add notes, links and documents with context.ts.</div>
	{:else if latest.length}
		<ul class="library-latest">
			{#each latest as entry (entry.id)}
				<li><span class="library-kind">{KIND_LABELS[entry.kind]}</span> <a href={itemHref(entry.id)}>{entry.title}</a></li>
			{/each}
		</ul>
	{:else if library.listError}
		<div class="empty-state">The library could not be read ({library.listError}).</div>
	{/if}
	<a class="back-link" href={url('/library')}>Open the library</a>
</section>
