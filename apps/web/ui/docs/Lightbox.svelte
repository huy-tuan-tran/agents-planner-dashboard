<script lang="ts">
	// The lightbox every enlargeable image opens (openLightbox in lightbox-state.svelte.ts): the image, its caption, "Actual size" (one click
	// between fit to window and the image's own size) and Close. A chat visual's Expand (openLightboxFrame) shows it full size in the frame
	// component it was drawn in, which the chat-visuals add-on hands out through the registry. Esc or a click outside closes it, and the focus
	// goes back to where it was.
	import { rendererFor } from '../addons/installed.ts';
	import { lightbox } from './lightbox-state.svelte.ts';

	let dialog = $state<HTMLDialogElement | null>(null);
	const ExpandedVisual = rendererFor('chat-visual-frame');

	$effect(() => {
		if (lightbox.open && dialog && !dialog.open) dialog.showModal();
	});

	function onClose(): void {
		lightbox.open = false;
		const opener = lightbox.opener;
		lightbox.opener = null;
		if (opener instanceof HTMLElement || opener instanceof SVGElement) opener.focus();
	}
</script>

<!-- A click on the backdrop (the dialog itself) closes it; the Close button and Esc do the same for the keyboard. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class={['lightbox', lightbox.actual && 'is-actual', lightbox.frame && 'is-frame']} id="image-lightbox" aria-label={lightbox.frame ? 'Enlarged visual' : 'Enlarged image'} onclose={onClose} onclick={(event) => event.target === dialog && dialog?.close()}>
	<figure>
		{#if lightbox.open && lightbox.frame && ExpandedVisual}
			<ExpandedVisual frame={lightbox.frame} title={lightbox.caption} />
		{:else if !lightbox.frame}
			<img alt={lightbox.caption} src={lightbox.src || undefined} />
		{/if}
		<figcaption class="mono">{lightbox.caption ? `${lightbox.caption} (Esc or click outside to close)` : ''}</figcaption>
	</figure>
	{#if !lightbox.frame}
		<button type="button" class="comment-cancel" id="image-lightbox-actual" aria-pressed={lightbox.actual} onclick={() => (lightbox.actual = !lightbox.actual)}>{lightbox.actual ? 'Fit to window' : 'Actual size'}</button>
	{/if}
	<button type="button" class="comment-cancel" id="image-lightbox-close" onclick={() => dialog?.close()}>Close</button>
</dialog>

<style>
	/* A visual has no size of its own to fit: it takes most of the window. */
	.lightbox.is-frame { width: min(96vw, 1400px); }
</style>
