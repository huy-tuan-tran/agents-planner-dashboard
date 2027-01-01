<script lang="ts">
	// One image of the chat: a pasted image or a tool result's image (its bytes as a data: URL), or an image file a reply names with a
	// `::visual` line. It is a button that enlarges it in the lightbox. Its address comes only from chatImageSrc, which checks it; with none
	// (no bytes in this reply, or a file that is not there) the image is named instead. An image whose bytes are here gets its width and
	// height from its header; a file image, whose size is unknown until it loads, gets a fixed box instead, so the reply never jumps.
	import { openLightbox } from '../docs/lightbox-state.svelte.ts';
	import { chatImageSize, chatImageSrc, type ChatImageSource } from './chat-content.ts';

	let { source, name, caption = '' }: { source: ChatImageSource; name: string; caption?: string } = $props();
	const src = $derived(chatImageSrc(source));
	const size = $derived(chatImageSize(source));
	let missing = $state(false);

	// Not an `onerror` attribute: Svelte writes that one into the markup as an inline handler, which the page's CSP refuses.
	function whenMissing(img: HTMLImageElement): () => void {
		const mark = () => (missing = true);
		img.addEventListener('error', mark);
		if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) mark();
		return () => img.removeEventListener('error', mark);
	}
</script>

{#if src && !missing}
	<figure class="doc-figure chat-picture">
		<button class="chat-image-open" type="button" aria-label="Enlarge {caption || name}" onclick={() => openLightbox(src, caption || name)}>
			<img alt={caption || name} src={src} width={size?.width} height={size?.height} class:boxed={!size} loading={source.kind === 'file' ? 'lazy' : undefined} {@attach whenMissing} />
		</button>
		{#if caption}<figcaption>{caption}</figcaption>{/if}
	</figure>
{:else}
	<div class="chat-picture-note">{missing ? `(image not found: ${name})` : name}</div>
{/if}

<style>
	.chat-picture { margin: 0.4rem 0; }
	/* Not the docs' .doc-image-open: its `width: auto` on the image would void the width attribute. */
	.chat-image-open { display: block; width: 100%; box-sizing: border-box; padding: 0; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-sunken); cursor: zoom-in; overflow: hidden; text-align: left; }
	.chat-image-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
	.chat-image-open img { display: block; max-width: 100%; height: auto; max-height: 16rem; object-fit: contain; }
	/* scale-down: the box never enlarges a small image. */
	.chat-image-open img.boxed { width: 100%; height: 16rem; max-height: none; object-fit: scale-down; object-position: left center; }
	.chat-picture-note { margin-top: 0.25rem; font-size: 0.72rem; color: var(--fg-faint); }
</style>
