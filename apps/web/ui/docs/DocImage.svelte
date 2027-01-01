<script lang="ts">
	// An image of a doc or review item: a button that enlarges it, with its caption; or a note when the file is not there.
	import { pageId } from '../lib/state.svelte.ts';
	import { assetUrl } from './doc-blocks.ts';
	import type { AssetSource, ImageBlock } from './doc-blocks.ts';
	import { openLightbox } from './lightbox-state.svelte.ts';

	let { block, assets }: { block: ImageBlock; assets: AssetSource } = $props();
	let missing = $state(false);
	const src = $derived(assetUrl(assets, block.file, pageId));
	const name = $derived(block.alt || block.file);

	// Not an `onerror` attribute: Svelte writes that one into the markup as an inline handler, which the page's CSP refuses.
	function whenMissing(img: HTMLImageElement): () => void {
		const mark = () => (missing = true);
		img.addEventListener('error', mark);
		if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) mark();
		return () => img.removeEventListener('error', mark);
	}
</script>

<figure class="doc-figure">
	{#if missing}
		<p class="doc-image-missing mono">(image not found: {block.file})</p>
	{:else}
		<button class="doc-image-open" type="button" aria-label="Enlarge {name}" onclick={() => openLightbox(src, name)}>
			<img alt={name} loading="lazy" {src} {@attach whenMissing} />
		</button>
		{#if block.alt}<figcaption>{block.alt}</figcaption>{/if}
	{/if}
</figure>
