<script lang="ts">
	// One block of a markdown doc, drawn as text only. Its markup is one element. A table or list can be given a place on each row for a
	// comment button (`rowTools`, inside the row's last cell or list item) and for what shows under the row (`rowExtras`, when `hasRowExtras`
	// says so): DocBody puts the row comments there.
	import type { Snippet } from 'svelte';
	import type { MarkdownBlock } from '../lib/markdown.ts';
	import DiffView from '../chat/DiffView.svelte';
	import { rendererFor } from '../addons/registry.ts';
	import DocImage from './DocImage.svelte';
	import Inline from './Inline.svelte';
	import MathPart from './MathPart.svelte';
	import SummaryBlock from './SummaryBlock.svelte';
	import { diffFenceHunks, headingTag, isDiffFence, showsImage } from './doc-blocks.ts';
	import { isSummaryFence, type SummaryFence } from '@agent-planner/core/domain/summary-blocks.ts';
	import type { AssetSource } from './doc-blocks.ts';

	// `diagram`: DocBody found this block to be a ```mermaid fence it may draw (doc-blocks.ts, `diagramBlocks`); it is drawn by the chat-visuals add-on's frame,
	// and with that add-on off (no renderer) it stays the plain code block below.
	const Visual = $derived(rendererFor('chat-visual'));
	let { block, assets = null, diagram = false, rowTools, rowExtras, hasRowExtras = () => false }: { block: MarkdownBlock; assets?: AssetSource | null; diagram?: boolean; rowTools?: Snippet<[number]>; rowExtras?: Snippet<[number]>; hasRowExtras?: (row: number) => boolean } = $props();
</script>

{#if block.type === 'image'}
	{#if showsImage(block, assets)}
		<DocImage {block} {assets} />
	{:else}
		<p><Inline parts={block.inline} /></p>
	{/if}
{:else if block.type === 'heading'}
	<svelte:element this={headingTag(block.level)} id={block.anchor ? `anchor-${block.anchor}` : undefined}><Inline parts={block.inline} /></svelte:element>
{:else if block.type === 'table'}
	<div class="doc-table-wrap">
		<table class="doc-table">
			<thead>
				<tr>{#each block.head as cell}<th><Inline parts={cell} /></th>{/each}</tr>
			</thead>
			<tbody>
				{#each block.rows as row, r}
					<tr>
						{#each row as cell, c}
							<td><Inline parts={cell} />{#if c === row.length - 1 && rowTools}<span class="row-tools">{@render rowTools(r)}</span>{/if}</td>
						{/each}
					</tr>
					{#if rowExtras && hasRowExtras(r)}
						<tr class="row-comments"><td colspan={row.length || 1}>{@render rowExtras(r)}</td></tr>
					{/if}
				{/each}
			</tbody>
		</table>
	</div>
{:else if block.type === 'list'}
	<svelte:element this={block.ordered ? 'ol' : 'ul'}>
		{#each block.items as item, r}
			<li><Inline parts={item} />{#if rowTools}<span class="row-tools">{@render rowTools(r)}</span>{/if}{#if rowExtras && hasRowExtras(r)}<div class="row-comments">{@render rowExtras(r)}</div>{/if}</li>
		{/each}
	</svelte:element>
{:else if block.type === 'code' && isDiffFence(block.lang)}
	<DiffView hunks={diffFenceHunks(block.text)} />
{:else if block.type === 'code' && isSummaryFence(block.lang)}
	<SummaryBlock fence={block.lang.trim().toLowerCase() as SummaryFence} text={block.text} />
{:else if block.type === 'code' && diagram && Visual}
	<Visual part={{ kind: 'visual-fence', fence: 'mermaid', text: block.text }} />
{:else if block.type === 'code'}
	<pre class="doc-code"><code>{block.text}</code></pre>
{:else if block.type === 'math'}
	<MathPart source={block.source} display={true} />
{:else if block.type === 'quote'}
	<blockquote><Inline parts={block.inline} /></blockquote>
{:else}
	<p><Inline parts={block.inline} /></p>
{/if}

<style>
	/* The comment button of a table row or list item (it showed only on touch screens before): small, and shown on hover or focus of the row.
	   Global rules, so no scoping class lands on the markdown elements. */
	:global(.doc-body .row-tools .comment-open) {
		font-size: 0.72rem;
		padding: 0.1rem 0.4rem;
	}
	:global(.doc-body tr:hover .row-tools),
	:global(.doc-body tr:focus-within .row-tools),
	:global(.doc-body li:hover > .row-tools),
	:global(.doc-body li:focus-within > .row-tools) {
		opacity: 1;
	}
</style>
