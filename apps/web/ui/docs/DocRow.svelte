<script lang="ts">
	// One row of the Docs tab: title, tags, open-comment badge, dates and counts, the summary, the longer preview when it is open, and its actions.
	import type { Comment } from '@agent-planner/core/types/comments.ts';
	import { docKey, pageId } from '../lib/state.svelte.ts';
	import type { ListedDoc } from '../lib/types.ts';
	import { hrefFor } from '../tabs/tab-route.ts';
	import DocPreview from './DocPreview.svelte';
	import { docRowView } from './docs-list.ts';
	import { docView } from './doc-state.svelte.ts';

	let { doc, comments }: { doc: ListedDoc; comments: readonly Comment[] } = $props();
	const row = $derived(docRowView(doc, docKey(doc), comments, pageId, Date.now()));
	const href = $derived(hrefFor('docs', row.id));
	const open = $derived(docView.previewOpen.has(row.key));

	function toggle(): void {
		if (docView.previewOpen.has(row.key)) docView.previewOpen.delete(row.key);
		else docView.previewOpen.add(row.key);
	}
</script>

<li class="doc-row">
	<div class="doc-row-head">
		<a class="doc-row-title" {href}>{row.title}</a>
		{#each row.tags as tag}<span class="doc-tag mono">{tag}</span>{/each}
		{#if row.openComments}<span class="tab-badge" title="open comments">{row.openComments}</span>{/if}
	</div>
	<div class="doc-row-meta mono">{row.meta}</div>
	<p class="doc-row-summary">{row.summary}</p>
	{#if open && !doc.bodyOmitted}
		<DocPreview content={doc.content} format={doc.format} assets={row.assets} {href} />
	{/if}
	<div class="doc-row-actions">
		<button class="comment-cancel doc-row-more" type="button" aria-expanded={open} onclick={toggle}>{open ? 'Show less' : 'Show more'}</button>
		<a class="comment-open" {href}>Open detail</a>
	</div>
</li>
