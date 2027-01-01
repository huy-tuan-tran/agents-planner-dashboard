<script lang="ts">
	// The Comment button of an item: "Comment" or "Comment (2)", opening the item's composer. `key` ties it to its composer (and is what the
	// focus goes back to when the composer closes). With `onopen` the button does that instead, and `popup` says it opens a dialog.
	import { S } from '../lib/state.svelte.ts';
	import { commentButtonAriaLabel, commentButtonLabel } from './comment-logic.ts';
	import { openComposer } from './comment-state.svelte.ts';

	let { target, quote, key, count, label = '', popup = false, onopen }: { target: string; quote: string; key: string; count: number; label?: string; popup?: boolean; onopen?: () => void } = $props();
	let button = $state<HTMLButtonElement | null>(null);
	const text = $derived(commentButtonLabel(count, label));

	// Closing the composer asks for the focus to come back here.
	$effect(() => {
		const wanted = S.focusAfterRender;
		if (wanted?.type !== 'button' || wanted.key !== key || !button) return;
		button.focus();
		S.focusAfterRender = null;
	});
</script>

<button bind:this={button} class="comment-open" type="button" data-comment-key={key} aria-label={commentButtonAriaLabel(text, quote, target)} aria-haspopup={popup ? 'dialog' : undefined} onclick={onopen ?? (() => openComposer(key))}>{text}</button>
