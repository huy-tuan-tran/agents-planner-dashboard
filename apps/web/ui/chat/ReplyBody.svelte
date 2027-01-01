<script lang="ts">
	// The body of a reply: its markdown drawn as text (MarkdownBlock with no images, fenced code highlighted by CodeBlock), and its visuals in
	// place (chat-content.ts), drawn by the chat-visuals add-on through the registry: an image file a `::visual` line names (enlargeable), an
	// HTML visual file or a mermaid, svg or `html preview` fence in its frame. At most MAX_VISUALS_PER_REPLY visuals; the rest are a note. With
	// the add-on off, replyParts finds no visual, so the whole reply is markdown.
	import MarkdownBlock from '../docs/MarkdownBlock.svelte';
	import { parseMarkdown } from '../lib/markdown.ts';
	import { live } from '../lib/live.svelte.ts';
	import { linkBlock } from './chat-links.ts';
	import { rendererFor } from '../addons/installed.ts';
	import CodeBlock from './CodeBlock.svelte';
	import { replyParts, visualsSkippedText } from './chat-content.ts';

	let { text }: { text: string } = $props();
	const parts = $derived(replyParts(text));
	const Visual = rendererFor('chat-visual');
	// A sha opens the Changes view, an item id on this page opens the item (chat-links.ts).
	// Through a string, which compares by value: a snapshot with the same ids leaves the set, so a push does not draw every reply again.
	const idList = $derived((live.payload?.pending ?? []).map((item) => item.id).join('\n'));
	const itemIds = $derived(new Set(idList.split('\n').filter(Boolean)));
	// Parsed once per text; only the links depend on the ids.
	const parsed = $derived(parts.map((part) => (part.kind === 'markdown' ? parseMarkdown(part.text) : [])));
	const linked = $derived(parsed.map((blocks) => blocks.map((block) => linkBlock(block, itemIds))));
</script>

<div class="doc-body chat-md">
	{#each parts as part, index (index)}
		{#if part.kind === 'markdown'}
			{#each linked[index] ?? [] as block, blockIndex (blockIndex)}
				{#if block.type === 'code'}<CodeBlock text={block.text} lang={block.lang} />{:else}<MarkdownBlock {block} assets={null} />{/if}
			{/each}
		{:else if part.kind === 'visual-file' || part.kind === 'visual-fence'}
			{#if Visual}<Visual {part} />{/if}
		{:else}
			<p class="chat-visual-note">{visualsSkippedText(part.count)}</p>
		{/if}
	{/each}
</div>

<style>
	.chat-md { font-size: 0.9rem; overflow-wrap: anywhere; }
	.chat-md > :global(:first-child) { margin-top: 0; }
	.chat-md :global(:last-child) { margin-bottom: 0; }
	/* The docs draw numbered lists as option cards; in a reply they are plain lists. */
	.chat-md :global(ol) { display: block; padding-left: 1.25rem; list-style: decimal; }
	.chat-md :global(ol > li) { padding: 0; background: none; border: 0; }
	.chat-md :global(ol > li::before) { content: none; }
	.chat-visual-note { font-size: 0.75rem; color: var(--fg-faint); }
</style>
