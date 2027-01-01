<script lang="ts">
	// One search hit: the matching passage with where it sits (heading and context) and the item it belongs to.
	import type { LibrarySearchHit } from './library-types.ts';
	import { KIND_LABELS, dayOf, itemHref, sourceLabel } from './library-view.ts';
	import LibraryLink from './LibraryLink.svelte';

	let { hit }: { hit: LibrarySearchHit } = $props();
</script>

<article class="library-card" data-kind={hit.kind}>
	<div class="plan-card-head">
		<span class="library-rank mono">{hit.rank}.</span>
		<span class="library-kind">{KIND_LABELS[hit.kind]}</span>
		{#if hit.fromWeb}<span class="draft-chip" data-source="web">{sourceLabel(hit.fromWeb)}</span>{/if}
		<a class="plan-card-title library-title" href={itemHref(hit.item)}>{hit.title}</a>
		{#if hit.supersededBy}<span class="draft-chip">Superseded by {hit.supersededBy}</span>{/if}
	</div>
	{#if hit.headingPath}<p class="library-where">{hit.headingPath}</p>{/if}
	<p class="library-context">{hit.context}</p>
	<p class="library-passage">{hit.text}</p>
	<LibraryLink url={hit.url} />
	<div class="plan-card-meta">
		<span>{dayOf(hit.edited)}</span>
		{#each hit.tags as tag (tag)}<span class="library-tag">{tag}</span>{/each}
		<span class="mono">score {hit.score.toFixed(4)}</span>
	</div>
</article>
