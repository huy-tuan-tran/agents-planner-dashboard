<script lang="ts">
	// One item in full: its fields and its body, drawn by the doc renderer as text only (a link inside the body stays text; the item's URL
	// is the one link). Related and superseding items open in the same page.
	import { parseMarkdown } from '../../lib/markdown.ts';
	import MarkdownBlock from '../../docs/MarkdownBlock.svelte';
	import type { LibraryItemDetail } from './library-types.ts';
	import { KIND_LABELS, dayOf, itemHref, sourceLabel, statusLabel } from './library-view.ts';
	import LibraryLink from './LibraryLink.svelte';
	import { planHref } from '../../lib/links.ts';

	let { item }: { item: LibraryItemDetail } = $props();
	const blocks = $derived(parseMarkdown(item.body));
	const status = $derived(statusLabel(item.status));
</script>

<article class="library-item">
	<div class="plan-card-head">
		<span class="library-kind">{KIND_LABELS[item.kind]}</span>
		{#if item.fromWeb}<span class="draft-chip" data-source="web">{sourceLabel(item.fromWeb)}</span>{/if}
		<h2 class="library-item-title">{item.title}</h2>
		{#if status}<span class="draft-chip" data-status={item.status}>{status}</span>{/if}
	</div>
	{#if item.supersededBy}
		<p class="library-superseded">Superseded by <a href={itemHref(item.supersededBy)}>{item.supersededBy}</a>{#if dayOf(item.supersededAt)} on {dayOf(item.supersededAt)}{/if}</p>
	{/if}
	{#if item.summary}<p class="library-summary">{item.summary}</p>{/if}
	<LibraryLink url={item.url} />
	<dl class="library-fields">
		<dt>Id</dt>
		<dd class="mono">{item.id}</dd>
		<dt>Created</dt>
		<dd>{dayOf(item.created)}</dd>
		{#if item.edited !== item.created}
			<dt>Edited</dt>
			<dd>{dayOf(item.edited)}</dd>
		{/if}
		{#if item.tags.length}
			<dt>Tags</dt>
			<dd>{#each item.tags as tag (tag)}<span class="library-tag">{tag}</span>{/each}</dd>
		{/if}
		{#if item.plans.length}
			<dt>Plans</dt>
			<dd>{#each item.plans as plan (plan)}<a class="library-tag" href={planHref(plan)}>{plan}</a>{/each}</dd>
		{/if}
		{#if item.related.length}
			<dt>Related</dt>
			<dd>{#each item.related as related (related)}<a class="library-tag" href={itemHref(related)}>{related}</a>{/each}</dd>
		{/if}
	</dl>
	<div class="doc-body library-body">
		{#each blocks as block, index (index)}
			<MarkdownBlock {block} />
		{/each}
	</div>
</article>
