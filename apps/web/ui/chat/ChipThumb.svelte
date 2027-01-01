<script lang="ts">
	// The thumbnail in an image chip of the composer: the pasted file read as a data: URL in the page. Its address comes only from previewSrc, which
	// accepts a base64 data: URL of a png, jpeg, webp or gif and nothing else.
	import { previewSrc } from './paste-view.ts';

	let { preview }: { preview: string } = $props();
	const src = $derived(previewSrc(preview));
</script>

{#if src}<img class="chat-image-thumb" alt="" src={src} />{/if}
