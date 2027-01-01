<script lang="ts">
	// The inline parts of a block: text, `code`, **strong** and math, each drawn as text or as a checked formula tree (never as markup).
	// A part with an href is a link into this dashboard (the markdown reader and the chat's link step only set one that matched a strict pattern);
	// an in-card anchor (`#code-...`) scrolls to its heading instead of navigating.
	import type { InlinePart } from '../lib/markdown.ts';
	import { followAnchor } from './anchor-link.ts';
	import MathPart from './MathPart.svelte';

	let { parts }: { parts: readonly InlinePart[] } = $props();
</script>

{#each parts as part}{#if part.type === 'math'}<MathPart source={part.value} display={part.display ?? false} />{:else if part.href}<a href={part.href} onclick={(event) => followAnchor(event, part.href)}>{#if part.type === 'code'}<code>{part.value}</code>{:else}{part.value}{/if}</a>{:else if part.type === 'code'}<code>{part.value}</code>{:else if part.type === 'strong'}<strong>{part.value}</strong>{:else}{part.value}{/if}{/each}
