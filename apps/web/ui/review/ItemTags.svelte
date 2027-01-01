<script lang="ts">
	// The one place an item's tags are drawn (review/item-tags.ts has the words and tones): the kind pill, then the lane and state tags.
	import type { ItemTag } from './item-tags.ts';

	let { tags }: { tags: readonly ItemTag[] } = $props();
</script>

{#each tags as tag}
	{#if tag.role === 'kind'}
		<span class="pill" data-status={tag.status} data-kind={tag.text.toLowerCase()} data-tag="kind">{tag.text}</span>
	{:else}
		<span class="answer-tag is-{tag.tone}" data-tag={tag.role} {...tag.data ?? {}} title={tag.title}>{tag.text}</span>
	{/if}
{/each}

<style>
	:global(.answer-tag) { font-size: 0.7rem; font-weight: 600; padding: 0.1rem 0.5rem; border-radius: 999px; max-width: 100%; }
	:global(.answer-tag.is-answered) { background: var(--status-done-bg); color: var(--status-done-fg); }
	:global(.answer-tag.is-discarded) { background: var(--bg-raised); color: var(--fg-muted); border: 1px solid var(--border); }
	:global(.answer-tag.is-unanswered) { background: var(--status-waiting-bg); color: var(--status-waiting-fg); }
</style>
