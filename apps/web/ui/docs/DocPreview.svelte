<script lang="ts">
	// The longer preview a Docs tab row opens: the first blocks of the doc, or a note for an HTML page (shown only in the detail view).
	import { parseMarkdown } from '../lib/markdown.ts';
	import MarkdownBlock from './MarkdownBlock.svelte';
	import type { AssetSource } from './doc-blocks.ts';
	import { HTML_ROW_NOTE } from './docs-list.ts';

	const PREVIEW_BLOCKS = 24;

	let { content, format, assets, href }: { content: string; format: string | undefined; assets: AssetSource; href: string } = $props();
	const blocks = $derived(parseMarkdown(content ?? ''));
</script>

{#if format === 'html'}
	<p class="doc-row-note">{HTML_ROW_NOTE}</p>
{:else}
	<div class="doc-row-preview doc-body">
		{#each blocks.slice(0, PREVIEW_BLOCKS) as block}
			<MarkdownBlock {block} {assets} />
		{/each}
		{#if blocks.length > PREVIEW_BLOCKS}
			<p class="doc-row-note">{blocks.length - PREVIEW_BLOCKS} more blocks. <a {href}>Open detail</a> for the rest.</p>
		{/if}
	</div>
{/if}
