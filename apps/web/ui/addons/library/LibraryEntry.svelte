<script lang="ts">
	// One item in the library list: kind, title (opening the item), status, tags, summary, date, and its link when it has one.
	import type { LibraryListEntry } from './library-types.ts';
	import { KIND_LABELS, dayOf, itemHref, sourceLabel, statusLabel } from './library-view.ts';
	import LibraryLink from './LibraryLink.svelte';

	let { entry }: { entry: LibraryListEntry } = $props();
	const status = $derived(statusLabel(entry.status));
</script>

<article class="library-card" data-kind={entry.kind}>
	<div class="plan-card-head">
		<span class="library-kind">{KIND_LABELS[entry.kind]}</span>
		{#if entry.fromWeb}<span class="draft-chip" data-source="web">{sourceLabel(entry.fromWeb)}</span>{/if}
		<a class="plan-card-title library-title" href={itemHref(entry.id)}>{entry.title}</a>
		{#if status}<span class="draft-chip" data-status={entry.status}>{status}</span>{/if}
		{#if entry.supersededBy}<span class="draft-chip">Superseded by {entry.supersededBy}</span>{/if}
	</div>
	{#if entry.summary}<p class="library-summary">{entry.summary}</p>{/if}
	<LibraryLink url={entry.url} />
	<div class="plan-card-meta">
		<span>{dayOf(entry.edited)}</span>
		{#each entry.tags as tag (tag)}<span class="library-tag">{tag}</span>{/each}
		<span class="mono">{entry.id}</span>
	</div>
</article>
